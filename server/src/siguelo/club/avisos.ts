import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { MIN, aMinutos, partes } from '../horario.js';
import { registrar } from '../registro.js';
import { cambiarEtapa } from '../motor.js';
import { etapasDelEmbudo } from '../negocios.js';
import { configClub } from './club.js';
import { comprobantesNuevos, type ComprobanteNuevo } from './consultas.js';
import { generarPdf, mensajeWhatsapp } from './comprobantePdf.js';

// Lo que registras directo en tu sistema del club (inscripciones, renovaciones, pagos de
// mensualidad o saldo, y compras): cada minuto, mientras atiende el club (atiendeElClub), el CRM
// pregunta por los comprobantes nuevos y al papá o mamá le manda, desde el número de su sucursal, el
// mensaje del club y el comprobante en PDF (al inscribirse por primera vez, también el
// link del grupo). Lo registrado fuera de ese horario sale cuando el club vuelve a atender.
// Solo lo registrado desde que se activó (sección 58), nunca lo anterior. Cada
// comprobante se manda una sola vez (siguelo_club_enviados), también si vino de una
// reserva del CRM. Necesita el permiso «Consultas del CRM de WhatsApp» del vendedor.

const CADA_MS = MIN;

// Cuándo atiende el club (y entonces cuándo se revisa cada minuto). Días: 0 domingo … 6 sábado.
type Horario = Record<number, [string, string][]>;
const EN_VACACIONES: Horario = { 1: [['08:00', '19:00']], 2: [['08:00', '19:00']], 3: [['08:00', '19:00']], 4: [['08:00', '19:00']], 5: [['08:00', '19:00']], 6: [['08:00', '19:00']] };
const EN_CLASES: Horario = { 1: [['14:00', '19:00']], 3: [['14:00', '19:00']], 5: [['14:00', '19:00']], 6: [['09:00', '12:00']] };
// Vacaciones (fechas de la zona del negocio, incluidas). Fuera de estas fechas va el horario de clases.
export const VACACIONES: { desde: string; hasta: string }[] = [{ desde: '2026-11-01', hasta: '2027-01-31' }];

export function atiendeElClub(ts: number, zona: string): boolean {
  const p = partes(ts, zona);
  const vacaciones = VACACIONES.some((v) => p.fecha >= v.desde && p.fecha <= v.hasta);
  const dia = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  return ((vacaciones ? EN_VACACIONES : EN_CLASES)[dia] ?? []).some(([d, h]) => p.minutos >= aMinutos(d) && p.minutos < aMinutos(h));
}
const MARGEN_MS = 15 * MIN; // lo que sube tarde (sin Internet) igual se ve
const ultima = new Map<string, number>();
const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() || 0 : 0);
const digitos = (t: string | null | undefined) => String(t || '').replace(/\D/g, '');

// 70000001 → 59170000001 (el teléfono de WhatsApp de Bolivia).
export function telefonoDeCelular(celular: string | null | undefined): string {
  const n = digitos(celular);
  return n.length === 8 ? `591${n}` : n;
}

export async function subirPdf(empresaId: string, numero: string, datos: Buffer): Promise<string | null> {
  // Nombre imposible de adivinar: el PDF tiene datos de la familia.
  const ruta = `comprobantes/${empresaId}/${randomUUID()}/Comprobante-${numero.replace(/[^A-Za-z0-9-]/g, '')}.pdf`;
  const { error } = await db.storage.from('media').upload(ruta, datos, { contentType: 'application/pdf' });
  if (error) {
    console.error('Club: no se pudo subir el PDF del comprobante:', error.message);
    return null;
  }
  return db.storage.from('media').getPublicUrl(ruta).data.publicUrl;
}

// Aparta el comprobante para mandarlo. false = ya se mandó (o lo está mandando otro).
// Sin la sección 58 del SQL no hay dónde anotarlo: deja pasar (como antes).
export async function apartarComprobante(empresaId: string, c: { id: string; numero: string }, telefono: string, origen: 'registro' | 'reserva'): Promise<boolean> {
  const { error } = await db.from('siguelo_club_enviados').insert({ empresa_id: empresaId, comprobante_id: c.id, numero: c.numero, telefono, origen });
  if (!error) return true;
  if (/duplicate|unique|23505/i.test(error.message)) return false;
  return origen === 'reserva';
}

const normal = (t: string | null | undefined) =>
  String(t || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// El negocio de una sucursal del club. Primero el que la tiene elegida (Negocios → "Sucursal en tu sistema del
// club"). Si ninguno, por el nombre: "Quillacollo Vacaciones" es del negocio de la sucursal "Quillacollo" (en
// vacaciones el club usa otra sucursal y sus comprobantes y saldos no salían). Solo si hay uno solo así.
export async function lineaDeSucursal(empresaId: string, sucursalId: string, nombreSucursal?: string | null): Promise<{ lineaId: string; negocio: { id: string; embudo_id: string | null } } | null> {
  let { data: negocios } = await db.from('siguelo_negocios').select('id, embudo_id').eq('empresa_id', empresaId).eq('club_sucursal_id', sucursalId);
  const nombre = normal(nombreSucursal);
  if (!negocios?.length && nombre) {
    const { data: todos } = await db.from('siguelo_negocios').select('id, embudo_id, sucursal, club_sucursal_id').eq('empresa_id', empresaId);
    const parecidos = (todos || []).filter((n) => {
      const suyo = normal(n.sucursal);
      return !!n.club_sucursal_id && !!suyo && (nombre === suyo || nombre.startsWith(`${suyo} `));
    });
    negocios = parecidos.length === 1 ? parecidos.map((n) => ({ id: n.id, embudo_id: n.embudo_id })) : [];
  }
  for (const negocio of negocios || []) {
    const { data: lineas } = await db.from('siguelo_lineas').select('linea_id').eq('negocio_id', negocio.id);
    const ids = (lineas || []).map((l) => l.linea_id);
    if (!ids.length) continue;
    const { data: activas } = await db.from('lineas_whatsapp').select('id, estado').in('id', ids);
    const linea = (activas || []).find((l) => l.estado === 'activo') ?? activas?.[0];
    if (linea) return { lineaId: linea.id, negocio };
  }
  return null;
}

// ¿La inscripción vino de una reserva del CRM que todavía se está cerrando? Esa la manda el pago.
async function viene(empresaId: string, telefono: string): Promise<boolean> {
  const { data } = await db
    .from('siguelo_pagos')
    .select('estado, club, club_reserva_id, telefono')
    .eq('empresa_id', empresaId)
    .in('estado', ['reservado', 'inscrito'])
    .gte('actualizado_en', new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString())
    .limit(200);
  return (data || []).some(
    (p) => p.club_reserva_id && digitos(p.telefono.split('@')[0]) === telefono && (p.estado === 'reservado' || !p.club?.comprobante_listo),
  );
}

export async function contactoDe(empresaId: string, telefono: string, nombre: string | null): Promise<{ id: string; etapa_id: string | null; nombre: string | null } | null> {
  const { data } = await db.from('contactos').select('id, etapa_id, nombre').eq('empresa_id', empresaId).eq('telefono', telefono).maybeSingle();
  if (data) {
    if (!data.nombre?.trim() && nombre) await db.from('contactos').update({ nombre }).eq('id', data.id);
    return data;
  }
  const { data: nuevo } = await db.from('contactos').insert({ empresa_id: empresaId, telefono, ...(nombre ? { nombre } : {}) }).select('id, etapa_id, nombre').maybeSingle();
  return nuevo ?? null;
}

// Ya es del club (o compró): pasa a la etapa ganada, así no le llegan recordatorios ni
// reactivaciones de venta. Devuelve el texto para el registro (vacío si ya estaba ahí).
export async function pasarAGanada(empresaId: string, contacto: { id: string; etapa_id: string | null } | null, embudoId: string | null): Promise<string> {
  if (!contacto) return '';
  const ganada = (await etapasDelEmbudo(empresaId, embudoId)).find((e) => e.tipo === 'ganada');
  if (!ganada || ganada.id === contacto.etapa_id) return '';
  await cambiarEtapa(empresaId, contacto.id, ganada);
  return ` · pasó a "${ganada.nombre}"`;
}

async function linkDelGrupo(empresaId: string, negocioId: string, c: ComprobanteNuevo): Promise<string | null> {
  const delClub = c.contenido.sucursal?.grupoWhatsapp?.trim();
  if (delClub) return delClub;
  const { data } = await db.from('siguelo_cursos').select('link_grupo, negocio_id, club, activo').eq('empresa_id', empresaId).eq('club', true);
  return (data || []).find((k) => k.activo && k.link_grupo && k.negocio_id === negocioId)?.link_grupo ?? null;
}

async function avisarUna(empresaId: string, c: ComprobanteNuevo): Promise<void> {
  const tutor = c.contenido.tutor;
  const telefono = telefonoDeCelular(tutor?.celular);
  if (telefono.length < 10) return; // sin celular del papá o mamá
  const destino = await lineaDeSucursal(empresaId, c.branch_id, c.contenido.sucursal?.nombre);
  if (!destino) return; // la sucursal no tiene un número de WhatsApp en el CRM
  if (await viene(empresaId, telefono)) return;
  // Una renovación (ya se le mandó un comprobante antes): ya está en el grupo, no se le repite el link.
  const { data: antes } = await db.from('siguelo_club_enviados').select('comprobante_id').eq('empresa_id', empresaId).eq('telefono', telefono).neq('comprobante_id', c.id).limit(1);
  const renovacion = !!antes?.length;
  if (!(await apartarComprobante(empresaId, c, telefono, 'registro'))) return;

  const url = await subirPdf(empresaId, c.numero, await generarPdf(c.contenido));
  if (!url) {
    // Se vuelve a intentar en la próxima vuelta.
    await db.from('siguelo_club_enviados').delete().eq('empresa_id', empresaId).eq('comprobante_id', c.id);
    return;
  }
  const contacto = await contactoDe(empresaId, telefono, tutor?.nombre?.trim() || null);
  // El link del grupo, solo al inscribirse por primera vez (no en pagos, compras ni renovaciones).
  const link = c.tipo !== 'inscripcion' || renovacion ? null : await linkDelGrupo(empresaId, destino.negocio.id, c);
  const mensajes: { tipo: 'texto' | 'pdf'; texto: string; pdf?: string }[] = [
    { tipo: 'texto', texto: mensajeWhatsapp(c.contenido) },
    { tipo: 'pdf', texto: `Comprobante ${c.numero}.pdf`, pdf: url },
    ...(link ? [{ tipo: 'texto' as const, texto: `Y aquí está el grupo de WhatsApp de nuestra sucursal ${c.contenido.sucursal.nombre}, para que estés al tanto de todo 👇\n${link}` }] : []),
  ];
  const lote = randomUUID();
  const ahora = new Date().toISOString();
  const { error } = await db.from('siguelo_ia_salida').insert(
    mensajes.map((m, orden) => ({
      empresa_id: empresaId,
      conversacion_id: null,
      contacto_id: contacto?.id ?? null,
      linea_id: destino.lineaId,
      telefono,
      origen: 'pago' as const,
      referencia: `${c.tipo}_club`,
      tipo: m.tipo,
      contenido: m.texto,
      media_url: m.pdf ?? null,
      mimetype: m.pdf ? 'application/pdf' : null,
      estado: 'pendiente' as const,
      aprobado: true,
      lote,
      orden,
      vence: ahora,
    })),
  );
  if (error) {
    console.error('Club: no se pudo dejar el comprobante para el cliente:', error.message);
    await db.from('siguelo_club_enviados').delete().eq('empresa_id', empresaId).eq('comprobante_id', c.id);
    return;
  }
  const etapa = await pasarAGanada(empresaId, contacto, destino.negocio.embudo_id);
  const nombres = [...new Set((c.contenido.lineas || []).map((l) => l.estudiante))].join(', ');
  await registrar(
    empresaId,
    contacto?.id ?? null,
    'pago',
    `${c.tipo === 'pago' ? 'Pago registrado' : c.tipo === 'venta' ? 'Compra registrada' : 'Inscripción registrada'} en el sistema del club (${c.numero}${nombres ? `, ${nombres}` : ''}): se le mandó el comprobante${link ? ' y el link del grupo' : ''}${etapa}.`,
  );
}

let avisoError = 0;
export async function avisarInscripcionesClub(empresaId: string, zona = 'America/La_Paz'): Promise<void> {
  if (!atiendeElClub(Date.now(), zona)) return;
  if (Date.now() - (ultima.get(empresaId) ?? 0) < CADA_MS) return;
  ultima.set(empresaId, Date.now());
  const cfg = await configClub(empresaId);
  if (!cfg) return;
  const { data: aj, error } = await db.from('siguelo_club_avisos').select('*').eq('empresa_id', empresaId).maybeSingle();
  if (error) return; // falta pegar la sección 58
  if (!aj) {
    // La primera vez: empieza desde ahora (lo registrado antes no se manda).
    await db.from('siguelo_club_avisos').insert({ empresa_id: empresaId, desde: new Date().toISOString() });
    return;
  }
  if (!aj.activo) return;
  const ahora = new Date().toISOString();
  const desde = new Date(Math.max(ms(aj.desde), ms(aj.revisado_en) - MARGEN_MS)).toISOString();
  let lista: ComprobanteNuevo[];
  try {
    const r = await comprobantesNuevos(cfg, desde);
    if (!r) return; // sin el permiso
    lista = r.comprobantes || [];
  } catch (err) {
    if (Date.now() - avisoError > 30 * MIN) console.error('Club: no se pudieron leer los comprobantes nuevos:', (err as Error).message);
    avisoError = Date.now();
    return;
  }
  for (const c of lista) {
    try {
      await avisarUna(empresaId, c);
    } catch (err) {
      console.error(`Club: no se pudo mandar el comprobante ${c.numero}:`, (err as Error).message);
    }
  }
  // Si vinieron 50 (el tope), la próxima vez sigue desde la última que vio.
  const hasta = lista.length >= 50 ? lista[lista.length - 1].registrado_en : ahora;
  await db.from('siguelo_club_avisos').update({ revisado_en: hasta, actualizado_en: ahora }).eq('empresa_id', empresaId);
}
