import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { HORA, MIN, fechaDe, instante } from '../horario.js';
import { registrar } from '../registro.js';
import { cambiarEtapa } from '../motor.js';
import { etapasDelEmbudo, negocioDeLinea, telefonoAvisosDe } from '../negocios.js';
import { aplicarNombre, normalizarTexto, recortarTexto } from '../textos.js';
import { llamar } from '../ia/config.js';
import type { MensajeChat, ParteChat } from '../ia/openai.js';
import { PROMPT_COMPROBANTE, controlar, cursoPorQrEnviado, elegirCurso, formatoMonto, transaccionNormal, validarLectura } from './comprobante.js';
import { configClub, gruposClub, lleno, rpcVendedor, subirFoto, tarifasClub, textoHorario, vendedorYo, type ConfigClub } from '../club/club.js';
import { celularDeChat, comprobantesPorCelular, verificarRecibo, type ReciboClub } from '../club/consultas.js';
import { generarPdf, mensajeWhatsapp } from '../club/comprobantePdf.js';
import { apartarComprobante, subirPdf, telefonoDeCelular } from '../club/avisos.js';
import { armarReserva, faltanClub, mezclarDatosClub } from './reserva.js';
import { configAula, gruposAula, inscribirEnAula, planesAula, textoPlan, type PlanAula } from '../aula/aula.js';
import { DOMINIO_USUARIOS, ventaPorPago } from '../agencia/agencia.js';
import { crearPregunta } from '../ia/dueno.js';
import type { CursoRow, DatosClub, EstadoPago, IaRow, LecturaComprobante, PagoPorLeerRow, PagoRow, TextosCurso } from '../tipos.js';

// Inscripción con pago (Fase 5). Cada foto o PDF que manda un cliente a un
// número con cursos se lee con la IA: si es un comprobante y pasa los
// controles, se confirma solo, se le piden sus datos, se guardan en su ficha
// (campos, comprobante y oportunidad ganada) y se le manda el link del grupo.
// Si algo no cuadra queda "para revisar" y te avisa. Lo que se le manda al
// cliente sale por la bandeja de la IA (salida.ts).

type Config = { ia: IaRow; clave: string; zona: string };
type Campo = { id: string; nombre: string; tipo: string; opciones: string[] };
type Vuelta = { c: Config; cursos: CursoRow[]; campos: Map<string, Campo> | null };

const MAX_BYTES = 10 * 1024 * 1024;
const REINTENTAR_MS = 2 * MIN; // si la IA falló, se vuelve a intentar
const MAX_INTENTOS = 3;
const QUIETO_DATOS_MS = 30_000; // deja que el cliente termine de escribir sus datos
const MAX_RONDAS = 3; // veces que se le piden los datos que faltan
const AVISAR_SIN_DATOS_MS = 24 * HORA;
const NO_REPETIR_REVISAR_MS = 30 * MIN;
const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() || 0 : 0);
const digitos = (t: string | null | undefined) => String(t || '').replace(/\D/g, '');
const ahoraISO = () => new Date().toISOString();

export const TEXTOS_POR_DEFECTO: TextosCurso = {
  confirmado: '¡Listo, {nombre}! Recibimos tu pago de {monto} para {curso}. ✅',
  pedir_datos: 'Para completar tu inscripción, envíame por favor:\n{datos}',
  falta: '¡Gracias! Solo me falta:\n{datos}',
  link: '¡Ya estás inscrito en {curso}! 🎉 Únete al grupo aquí:\n{link}',
  revisar: 'Recibimos tu comprobante 🙌 Lo estamos revisando y en un momento te confirmamos.',
  rechazado: 'No pudimos validar tu comprobante: {motivo}. Si crees que es un error, escríbenos por aquí.',
  reservado: '¡Gracias, {nombre}! Ya tenemos todo para la inscripción en {curso}. En breve te la confirmamos y te mandamos el link del grupo. 🙌',
  aula: '¡Listo! 🎉 {alumno} ya está inscrito en el Aula Infinity Chess ({curso}, del {desde} al {hasta}).\n\nEntra aquí: {enlace}\nUsuario: {usuario}\nContraseña temporal: {clave}\n\nAl entrar te pedirá elegir una contraseña nueva.',
  aula_ya: '¡Listo! 🎉 {alumno} ya está inscrito en el Aula Infinity Chess ({curso}, del {desde} al {hasta}).\n\nEntra aquí con tu usuario de siempre ({usuario}): {enlace}',
};

// ¿Hay un pago en curso en esta conversación? Mientras tanto la IA no le responde
// (sus mensajes son sus datos, o ya se le contestó por el pago).
export async function pagoEnCurso(conversacionId: string): Promise<boolean> {
  const { data, error } = await db
    .from('siguelo_pagos')
    .select('estado, actualizado_en')
    .eq('conversacion_id', conversacionId)
    .in('estado', ['leyendo', 'revisar', 'rechazado', 'datos', 'inscrito'])
    .order('actualizado_en', { ascending: false })
    .limit(1);
  if (error || !data?.length) return false;
  const p = data[0];
  return p.estado === 'leyendo' || p.estado === 'datos' || Date.now() - ms(p.actualizado_en) < 3 * MIN;
}

// ---------- Pequeñas ayudas ----------

const textosDe = (curso: CursoRow | null | undefined): TextosCurso => ({ ...TEXTOS_POR_DEFECTO, ...(curso?.textos || {}) });

// {curso}, {monto}, {datos}, {link}, {motivo} y {nombre} (sin nombre, se quita con su coma).
function rellenar(texto: string, nombre: string | null | undefined, variables: Record<string, string>): string {
  const r = String(texto || '').replace(/\{([\p{L}_]+)\}/gu, (marca, clave: string) => {
    const k = clave.toLowerCase();
    return k === 'nombre' ? marca : (variables[k] ?? '');
  });
  return aplicarNombre(r, nombre).trim();
}

function textoLink(curso: CursoRow, nombre: string | null, variables: Record<string, string>): string {
  if (!curso.link_grupo.trim()) return rellenar('¡Ya estás inscrito en {curso}! 🎉', nombre, variables);
  return rellenar(textosDe(curso).link, nombre, { ...variables, link: curso.link_grupo.trim() });
}

const lista = (campos: Campo[]) => campos.map((f) => `• ${f.nombre}`).join('\n');

// "YYYY-MM-DD HH:mm" en la zona del negocio → milisegundos.
function fechaPago(fecha: string | null, zona: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(fecha || '');
  if (!m) return null;
  const t = instante(`${m[1]}-${m[2]}-${m[3]}`, m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : '12:00', zona);
  return Number.isFinite(t) ? t : null;
}

const formatear = (ts: number, zona: string) =>
  new Intl.DateTimeFormat('es', { timeZone: zona, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts));

// Ruta del archivo dentro del bucket "media" (para guardarlo como documento del contacto).
const rutaDe = (url: string) => decodeURIComponent(url.split('/object/public/media/')[1] || url);

async function descargar(url: string): Promise<{ datos: Buffer; mime: string } | string> {
  try {
    const r = await fetch(url);
    if (!r.ok) return `no se pudo descargar el archivo (${r.status})`;
    const datos = Buffer.from(await r.arrayBuffer());
    if (datos.length > MAX_BYTES) return 'el archivo pesa más de 10 MB';
    return { datos, mime: r.headers.get('content-type') || '' };
  } catch (err) {
    return `no se pudo descargar el archivo (${(err as Error).message})`;
  }
}

// ¿Qué imagen es de verdad? (WhatsApp guarda todo documento como "pdf").
function tipoImagen(datos: Buffer): string {
  const cabeza = datos.subarray(0, 12);
  if (cabeza[0] === 0xff && cabeza[1] === 0xd8) return 'image/jpeg';
  if (cabeza[0] === 0x89 && cabeza.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (cabeza.subarray(0, 4).toString('latin1') === 'RIFF' && cabeza.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return '';
}

// La parte del mensaje para la IA según lo que es el archivo.
function parteDe(datos: Buffer): ParteChat | null {
  const b64 = datos.toString('base64');
  if (datos.subarray(0, 5).toString('latin1') === '%PDF-') return { type: 'file', file: { filename: 'comprobante.pdf', file_data: `data:application/pdf;base64,${b64}` } };
  const mime = tipoImagen(datos);
  return mime ? { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}`, detail: 'high' } } : null;
}

async function actualizar(pago: PagoRow, cambios: Partial<PagoRow>): Promise<void> {
  Object.assign(pago, cambios);
  const { error } = await db.from('siguelo_pagos').update({ ...cambios, actualizado_en: ahoraISO() }).eq('id', pago.id);
  if (error) console.error('Pagos: no se pudo guardar un pago:', error.message);
}

async function contactoDe(id: string | null) {
  if (!id) return null;
  const { data } = await db.from('contactos').select('id, nombre, telefono, etapa_id').eq('id', id).maybeSingle();
  return data;
}

async function asegurarContacto(empresaId: string, telefono: string): Promise<string | null> {
  const { data } = await db.from('contactos').select('id').eq('empresa_id', empresaId).eq('telefono', telefono).maybeSingle();
  if (data) return data.id;
  const { data: nuevo } = await db.from('contactos').insert({ empresa_id: empresaId, telefono }).select('id').maybeSingle();
  return nuevo?.id ?? null;
}

const quien = (nombre: string | null | undefined, telefono: string) => {
  const tel = digitos(telefono.split('@')[0]);
  return `*${nombre?.trim() || `+${tel}`}*${nombre?.trim() && tel ? ` (+${tel})` : ''}`;
};

// Lo que se le manda al cliente sale por la bandeja de la IA, en orden y ya aprobado.
type MensajePago = { tipo: string; texto: string; pdf?: string };
async function mandar(x: Vuelta, pago: PagoRow, mensajes: MensajePago[]): Promise<void> {
  const filas = mensajes.filter((m) => m.texto.trim());
  if (!filas.length || !pago.linea_id) return;
  const lote = randomUUID();
  const { error } = await db.from('siguelo_ia_salida').insert(
    filas.map((m, orden) => ({
      empresa_id: x.c.ia.empresa_id,
      conversacion_id: pago.conversacion_id,
      contacto_id: pago.contacto_id,
      linea_id: pago.linea_id!,
      telefono: pago.telefono,
      origen: 'pago' as const,
      referencia: m.tipo,
      contenido: m.texto,
      tipo: m.pdf ? ('pdf' as const) : ('texto' as const),
      media_url: m.pdf ?? null,
      mimetype: m.pdf ? 'application/pdf' : null,
      estado: 'pendiente' as const,
      aprobado: true,
      lote,
      orden,
      vence: ahoraISO(),
    })),
  );
  if (error) console.error('Pagos: no se pudo dejar el mensaje para el cliente:', error.message);
}

// Aviso a tu WhatsApp personal (los de la IA), si están activos y no apagaste los de pagos.
async function avisar(x: Vuelta, pago: PagoRow, texto: string): Promise<void> {
  const av = x.c.ia.avisos;
  const tel = telefonoAvisosDe(av?.telefono, pago.linea_id ? await negocioDeLinea(pago.linea_id) : null);
  if (!av?.activo || tel.length < 7 || av.tipos?.pago === false || !pago.linea_id) return;
  // Lo que pide tu intervención (para revisar, rechazado, no mandó sus datos) trae un código para
  // contestarle al cliente desde tu WhatsApp ("R12 tu mensaje"); no se aprende (es de un solo cliente).
  const urgente = /^(⚠️|❌|⏳)/.test(texto);
  const negocio = await negocioDeLinea(pago.linea_id);
  const contacto = urgente ? await contactoDe(pago.contacto_id) : null;
  // Si ya te llegó un aviso de pago de este cliente y no lo contestaste, se usa el mismo código (no uno
  // nuevo por cada comprobante) y el "no mandó sus datos" no se repite.
  const { data: abierta } =
    urgente && pago.conversacion_id
      ? await db
          .from('siguelo_ia_preguntas')
          .select('id, codigo, pregunta')
          .eq('conversacion_id', pago.conversacion_id)
          .eq('estado', 'esperando')
          .eq('aprender', false)
          .gte('creado_en', new Date(Date.now() - 24 * HORA).toISOString())
          .order('creado_en', { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null };
  const limpio = texto.replace(/\*/g, '').slice(0, 300);
  if (abierta && texto.startsWith('⏳') && /(^|\n)(Además: )?⏳/.test(abierta.pregunta)) return;
  if (abierta && !abierta.pregunta.includes(limpio)) await db.from('siguelo_ia_preguntas').update({ pregunta: recortarTexto(`${abierta.pregunta}\nAdemás: ${limpio}`, 500) }).eq('id', abierta.id);
  const codigo = abierta
    ? Number(abierta.codigo)
    : urgente && pago.conversacion_id
      ? await crearPregunta(x.c, {
          conversacion_id: pago.conversacion_id,
          contacto_id: pago.contacto_id,
          linea_id: pago.linea_id,
          negocio_id: negocio?.id ?? null,
          telefono: pago.telefono,
          nombre: contacto?.nombre || `+${digitos(pago.telefono.split('@')[0])}`,
          pregunta: limpio,
          aprender: false,
        })
      : null;
  await db.from('siguelo_ia_salida').insert({
    empresa_id: x.c.ia.empresa_id,
    contacto_id: pago.contacto_id,
    linea_id: pago.linea_id,
    telefono: tel,
    origen: 'aviso',
    referencia: 'pago',
    contenido: `• ${texto}${codigo ? `\n   ↪️ Para contestarle desde aquí: *R${codigo} tu mensaje*.` : ''}`,
    vence: new Date(Date.now() + (urgente ? 0 : Math.max(0, av.juntar_min || 0) * MIN)).toISOString(),
  });
}

async function campos(x: Vuelta): Promise<Map<string, Campo>> {
  if (!x.campos) {
    const { data } = await db.from('campos_personalizados').select('id, nombre, tipo, opciones').eq('empresa_id', x.c.ia.empresa_id);
    x.campos = new Map((data || []).map((f) => [f.id, { ...f, opciones: Array.isArray(f.opciones) ? f.opciones : [] }]));
  }
  return x.campos;
}

// Los datos del curso que todavía no tiene: los que mandó en este pago o ya estaban en su ficha no se piden.
async function datosQueFaltan(x: Vuelta, curso: CursoRow, contactoId: string, datos: Record<string, string>): Promise<Campo[]> {
  const todos = await campos(x);
  const ids = (curso.datos || []).filter((id) => id === 'nombre' || todos.has(id));
  const { data: tiene } = await db.from('contacto_campos').select('campo_id, valor').eq('contacto_id', contactoId);
  const enFicha = new Map((tiene || []).map((v) => [v.campo_id, v.valor] as const));
  return ids
    .filter((id) => !datos[id]?.trim() && (id === 'nombre' || !enFicha.get(id)?.trim()))
    .map((id) => (id === 'nombre' ? { id, nombre: 'Nombre completo', tipo: 'texto', opciones: [] } : todos.get(id)!));
}

async function guardarDato(contactoId: string, campo: Campo, valor: string): Promise<void> {
  if (campo.id === 'nombre') await db.from('contactos').update({ nombre: valor }).eq('id', contactoId);
  else await db.from('contacto_campos').upsert({ contacto_id: contactoId, campo_id: campo.id, valor }, { onConflict: 'contacto_id,campo_id' });
}

// La oportunidad del curso queda ganada (la abierta del mismo curso, o una nueva).
async function oportunidadGanada(empresaId: string, contactoId: string, curso: CursoRow, monto: number): Promise<string | null> {
  const ahora = ahoraISO();
  const { data: abiertas } = await db.from('oportunidades').select('id, producto').eq('contacto_id', contactoId).eq('estado', 'abierta');
  const misma = (abiertas || []).find((o) => normalizarTexto(o.producto) === normalizarTexto(curso.nombre));
  const cambios = { producto: curso.nombre, monto, probabilidad: 100, estado: 'ganada' as const, cerrada_en: ahora, actualizado_en: ahora };
  if (misma) {
    await db.from('oportunidades').update(cambios).eq('id', misma.id);
    return misma.id;
  }
  const { data } = await db
    .from('oportunidades')
    .insert({ empresa_id: empresaId, contacto_id: contactoId, ...cambios, nota: 'Pagó por QR: comprobante revisado por SígueloCRM' })
    .select('id')
    .maybeSingle();
  return data?.id ?? null;
}

// Pasa a la etapa del curso, o a la "ganada" del embudo de su negocio.
async function moverDeEtapa(empresaId: string, contacto: { id: string; etapa_id: string | null }, curso: CursoRow, lineaId: string | null): Promise<string> {
  const negocio = lineaId ? await negocioDeLinea(lineaId) : null;
  const etapas = await etapasDelEmbudo(empresaId, negocio?.embudo_id ?? null);
  let destino = curso.etapa_id ? etapas.find((e) => e.id === curso.etapa_id) : etapas.find((e) => e.tipo === 'ganada');
  if (!destino && curso.etapa_id) {
    const { data } = await db.from('etapas_venta').select('id, empresa_id, nombre, tipo, orden, probabilidad').eq('id', curso.etapa_id).maybeSingle();
    destino = data ?? undefined;
  }
  if (!destino || destino.id === contacto.etapa_id) return '';
  await cambiarEtapa(empresaId, contacto.id, destino);
  return destino.nombre;
}

// ---------- Lo que pasa con cada pago ----------

async function confirmar(x: Vuelta, pago: PagoRow, curso: CursoRow, aMano = false): Promise<void> {
  const empresaId = x.c.ia.empresa_id;
  const contacto = await contactoDe(pago.contacto_id);
  if (!contacto) return actualizar(pago, { estado: 'revisar', motivo: 'No se encontró el contacto', accion: null });
  const monto = pago.monto ?? Number(curso.precio);
  const hechos: string[] = [];

  if (pago.media_url) {
    const fecha = new Intl.DateTimeFormat('es', { timeZone: x.c.zona, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(ms(pago.pagado_en) || Date.now()));
    const { error } = await db
      .from('contacto_documentos')
      .insert({ contacto_id: contacto.id, nombre: `Comprobante ${curso.nombre} ${fecha.replace(/\//g, '-')}`, ruta: rutaDe(pago.media_url), url: pago.media_url, subido_por: null });
    if (!error) hechos.push('comprobante en su ficha');
  }
  const oportunidadId = await oportunidadGanada(empresaId, contacto.id, curso, monto);
  if (oportunidadId) hechos.push(`oportunidad ganada de ${formatoMonto(monto, curso.moneda)}`);
  const etapa = await moverDeEtapa(empresaId, contacto, curso, pago.linea_id);
  if (etapa) hechos.push(`pasó a "${etapa}"`);

  if (curso.plan_id) {
    await actualizar(pago, { motivo: null, accion: null, oportunidad_id: oportunidadId, curso_id: curso.id });
    await registrar(empresaId, contacto.id, 'pago', `Pago de ${quien(contacto.nombre, pago.telefono).replace(/\*/g, '')} confirmado${aMano ? ' a mano' : ''} (${formatoMonto(monto, curso.moneda)}): ${hechos.join(' · ') || 'listo'}; se registra la venta del plan.`);
    return completarAgencia(x, { ...pago, oportunidad_id: oportunidadId }, curso, aMano);
  }
  if (curso.club) {
    await actualizar(pago, { motivo: null, accion: null, oportunidad_id: oportunidadId, curso_id: curso.id });
    if (!aMano) await avisar(x, pago, `💰 ${quien(contacto.nombre, pago.telefono)} pagó ${formatoMonto(monto, curso.moneda)}: ✅ comprobante correcto, se le piden los datos para la reserva en tu sistema del club.`);
    await registrar(empresaId, contacto.id, 'pago', `Pago de ${quien(contacto.nombre, pago.telefono).replace(/\*/g, '')} confirmado${aMano ? ' a mano' : ''} (${formatoMonto(monto, curso.moneda)}): ${hechos.join(' · ') || 'listo'}; faltan los datos para la reserva del club.`);
    await mandar(x, pago, [{ tipo: 'confirmado', texto: rellenar(textosDe(curso).confirmado, contacto.nombre, { curso: curso.nombre, monto: formatoMonto(monto, curso.moneda) }) }]);
    return completarClub(x, pago, curso, true);
  }
  if (curso.aula) {
    await actualizar(pago, { motivo: null, accion: null, oportunidad_id: oportunidadId, curso_id: curso.id });
    if (!aMano) await avisar(x, pago, `💰 ${quien(contacto.nombre, pago.telefono)} pagó ${formatoMonto(monto, curso.moneda)}: ✅ comprobante correcto, se inscribe en el Aula virtual.`);
    await registrar(empresaId, contacto.id, 'pago', `Pago de ${quien(contacto.nombre, pago.telefono).replace(/\*/g, '')} confirmado${aMano ? ' a mano' : ''} (${formatoMonto(monto, curso.moneda)}): ${hechos.join(' · ') || 'listo'}; se inscribe en el aula.`);
    await mandar(x, pago, [{ tipo: 'confirmado', texto: rellenar(textosDe(curso).confirmado, contacto.nombre, { curso: curso.nombre, monto: formatoMonto(monto, curso.moneda) }) }]);
    return completarAula(x, pago, curso, true);
  }
  const faltan = await datosQueFaltan(x, curso, contacto.id, pago.datos);
  const variables = { curso: curso.nombre, monto: formatoMonto(monto, curso.moneda) };
  const t = textosDe(curso);
  const estado: EstadoPago = faltan.length ? 'datos' : 'inscrito';
  await mandar(x, pago, [
    { tipo: 'confirmado', texto: rellenar(t.confirmado, contacto.nombre, variables) },
    faltan.length
      ? { tipo: 'pedir_datos', texto: rellenar(t.pedir_datos, contacto.nombre, { ...variables, datos: lista(faltan) }) }
      : { tipo: 'link', texto: textoLink(curso, contacto.nombre, variables) },
  ]);
  await actualizar(pago, { estado, motivo: null, accion: null, oportunidad_id: oportunidadId, curso_id: curso.id });
  if (!aMano) {
    await avisar(x, pago, `💰 ${quien(contacto.nombre, pago.telefono)} pagó ${formatoMonto(monto, curso.moneda)} por "${curso.nombre}": ✅ confirmado solo${faltan.length ? ', falta que mande sus datos' : ' y se le mandó el link'}.`);
  }
  await registrar(empresaId, contacto.id, 'pago', `Pago de ${quien(contacto.nombre, pago.telefono).replace(/\*/g, '')} confirmado${aMano ? ' a mano' : ''} (${curso.nombre}, ${formatoMonto(monto, curso.moneda)}): ${[...hechos, faltan.length ? 'se le piden sus datos' : 'se le mandó el link'].join(' · ')}.`);
}

async function rechazar(x: Vuelta, pago: PagoRow, curso: CursoRow | null, motivo: string, aMano = false): Promise<void> {
  const contacto = await contactoDe(pago.contacto_id);
  await mandar(x, pago, [{ tipo: 'rechazado', texto: rellenar(textosDe(curso ?? x.cursos[0]).rechazado, contacto?.nombre, { motivo, curso: curso?.nombre ?? '' }) }]);
  await actualizar(pago, { estado: 'rechazado', motivo, accion: null });
  if (!aMano) await avisar(x, pago, `❌ Comprobante de ${quien(contacto?.nombre, pago.telefono)} rechazado: ${motivo}.`);
  await registrar(x.c.ia.empresa_id, pago.contacto_id, 'pago', `Comprobante de ${quien(contacto?.nombre, pago.telefono).replace(/\*/g, '')} rechazado${aMano ? ' a mano' : ''}: ${motivo}.`);
}

async function paraRevisar(x: Vuelta, pago: PagoRow, curso: CursoRow | null, motivo: string): Promise<void> {
  const contacto = await contactoDe(pago.contacto_id);
  // Un solo "lo estamos revisando" por conversación cada media hora.
  const { count } = pago.conversacion_id
    ? await db
        .from('siguelo_ia_salida')
        .select('id', { count: 'exact', head: true })
        .eq('conversacion_id', pago.conversacion_id)
        .eq('origen', 'pago')
        .eq('referencia', 'revisar')
        .gte('creado_en', new Date(Date.now() - NO_REPETIR_REVISAR_MS).toISOString())
    : { count: 1 };
  if (!count) await mandar(x, pago, [{ tipo: 'revisar', texto: rellenar(textosDe(curso ?? x.cursos[0]).revisar, contacto?.nombre, { curso: curso?.nombre ?? '' }) }]);
  await actualizar(pago, { estado: 'revisar', motivo, accion: null });
  const monto = pago.monto != null ? ` de ${formatoMonto(pago.monto, curso?.moneda || 'Bs')}` : '';
  await avisar(x, pago, `⚠️ ${quien(contacto?.nombre, pago.telefono)} mandó un comprobante${monto} que tienes que revisar: ${motivo}.`);
  await registrar(x.c.ia.empresa_id, pago.contacto_id, 'pago', `Comprobante de ${quien(contacto?.nombre, pago.telefono).replace(/\*/g, '')} para revisar: ${motivo}.`);
}

async function inscribir(x: Vuelta, pago: PagoRow, curso: CursoRow, aMano = false): Promise<void> {
  const contacto = await contactoDe(pago.contacto_id);
  // En una reserva del club, el nombre del curso y horario que eligió.
  const elegidos = (pago.club?.estudiantes || []).map((e) => e.curso_texto).filter(Boolean);
  const nombreCurso = curso.club && elegidos.length ? [...new Set(elegidos)].join(' y ') : curso.nombre;
  await mandar(x, pago, [{ tipo: 'link', texto: textoLink(curso, contacto?.nombre ?? null, { curso: nombreCurso, monto: formatoMonto(pago.monto, curso.moneda) }) }]);
  await actualizar(pago, { estado: 'inscrito', motivo: null, accion: null });
  if (!aMano) await avisar(x, pago, `🎓 ${quien(contacto?.nombre, pago.telefono)} completó su inscripción en "${curso.nombre}".`);
  await registrar(x.c.ia.empresa_id, pago.contacto_id, 'pago', `${quien(contacto?.nombre, pago.telefono).replace(/\*/g, '')} quedó inscrito en ${curso.nombre}${aMano ? ' (a mano)' : ''}.`);
}

async function fallo(x: Vuelta, pago: PagoRow, motivo: string, rendirse = false): Promise<void> {
  const intentos = pago.intentos + 1;
  if (rendirse || intentos >= MAX_INTENTOS) {
    pago.intentos = intentos;
    return paraRevisar(x, pago, null, `La IA no pudo leer el comprobante: ${motivo}`);
  }
  await actualizar(pago, { intentos });
  await registrar(x.c.ia.empresa_id, pago.contacto_id, 'ia_error', `Pagos: no se pudo leer un comprobante (${motivo}); se reintenta en 2 min.`);
}

// Cuando el precio y la glosa no dicen de qué curso es: el del QR que se le mandó en este chat.
async function cursoDelQr(pago: PagoRow, contactoId: string | null, candidatos: CursoRow[], monto: number | null): Promise<CursoRow | null> {
  if (!pago.conversacion_id || !contactoId || monto == null) return null;
  const [qr, pagados] = await Promise.all([
    db
      .from('siguelo_ia_salida')
      .select('referencia, creado_en')
      .eq('conversacion_id', pago.conversacion_id)
      .eq('origen', 'qr')
      .eq('estado', 'enviado')
      .lte('creado_en', pago.creado_en)
      .order('creado_en', { ascending: false })
      .limit(50),
    db.from('siguelo_pagos').select('curso_id').eq('contacto_id', contactoId).in('estado', ['datos', 'inscrito']).neq('id', pago.id),
  ]);
  if (qr.error || pagados.error) return null;
  const enviados = (qr.data || []).filter((q) => q.referencia).map((q) => ({ curso_id: q.referencia as string, cuando: ms(q.creado_en) }));
  const comprados = new Set((pagados.data || []).map((p) => p.curso_id).filter((x): x is string => !!x));
  return cursoPorQrEnviado(candidatos, monto, enviados, comprados);
}

// Lee el comprobante con la IA y decide. Devuelve false si la IA falló.
async function leerComprobante(x: Vuelta, pago: PagoRow): Promise<boolean> {
  const { c } = x;
  const archivo = pago.media_url ? await descargar(pago.media_url) : 'no tiene archivo';
  if (typeof archivo === 'string') {
    await fallo(x, pago, archivo);
    return true;
  }
  const parte = parteDe(archivo.datos);
  if (!parte) {
    await actualizar(pago, { estado: 'no_es', motivo: 'No es una imagen ni un PDF' });
    return true;
  }
  const negocio = pago.linea_id ? await negocioDeLinea(pago.linea_id) : null;
  const candidatos = x.cursos.filter((k) => k.activo && (!k.negocio_id || k.negocio_id === negocio?.id));
  const referencia = candidatos.map((k) => `- ${k.nombre}: ${formatoMonto(k.precio, k.moneda)}`).join('\n');
  const mensajes: MensajeChat[] = [
    { role: 'system', content: `Eres un auditor experto en detectar comprobantes de pago falsos. Fecha y hora actual: ${formatear(Date.now(), c.zona)}.` },
    { role: 'user', content: [{ type: 'text', text: `${PROMPT_COMPROBANTE}${referencia ? `\n\nPara tu referencia, lo que se cobra:\n${referencia}` : ''}` }, parte] },
  ];
  const r = await llamar(c, mensajes);
  if (!r.ok) {
    await fallo(x, pago, r.mensaje, !!r.cupo);
    return false;
  }
  const l = validarLectura(r.json);
  if (l.es_recibo_club) {
    await reciboDelClub(x, pago, l, candidatos);
    return true;
  }
  if (!l.es_comprobante) {
    await actualizar(pago, { estado: 'no_es', lectura: l, motivo: 'No es un comprobante de pago' });
    return true;
  }
  const contactoId = pago.contacto_id ?? (await asegurarContacto(c.ia.empresa_id, pago.telefono));
  const curso = elegirCurso(candidatos, l) ?? (await cursoDelQr(pago, contactoId, candidatos, l.monto));
  const pagadoEn = fechaPago(l.fecha, c.zona);
  const transaccion = transaccionNormal(l.transaccion);

  // La misma transacción: si es del mismo cliente es que lo volvió a mandar (no se hace nada).
  let repetido = false;
  if (transaccion) {
    const { data: usados } = await db
      .from('siguelo_pagos')
      .select('id, contacto_id')
      .eq('empresa_id', c.ia.empresa_id)
      .eq('transaccion', transaccion)
      .in('estado', ['revisar', 'datos', 'inscrito'])
      .neq('id', pago.id);
    if ((usados || []).some((u) => u.contacto_id === contactoId)) {
      await actualizar(pago, { estado: 'no_es', lectura: l, contacto_id: contactoId, transaccion, motivo: 'Ya había mandado este comprobante' });
      return true;
    }
    repetido = !!usados?.length;
  }
  let yaInscrito = false;
  // Un plan de tu agencia se paga cada mes: volver a pagarlo es renovarlo, no un error.
  if (curso && contactoId && !curso.plan_id) {
    const { count } = await db
      .from('siguelo_pagos')
      .select('id', { count: 'exact', head: true })
      .eq('contacto_id', contactoId)
      .eq('curso_id', curso.id)
      .in('estado', ['datos', 'inscrito'])
      .neq('id', pago.id);
    yaInscrito = !!count;
  }

  const v = controlar(l, curso, { pagadoEn, ahora: Date.now(), repetido, yaInscrito });
  await actualizar(pago, {
    contacto_id: contactoId,
    curso_id: curso?.id ?? null,
    lectura: l,
    controles: v.controles,
    monto: l.monto,
    transaccion,
    pagado_en: pagadoEn ? new Date(pagadoEn).toISOString() : null,
  });
  if (v.resultado === 'ok' && curso) await confirmar(x, pago, curso);
  else if (v.resultado === 'rechazar') await rechazar(x, pago, curso, v.motivo);
  else await paraRevisar(x, pago, curso, v.motivo);
  return true;
}

// Lee los datos que mandó el cliente después de pagar.
async function leerDatos(x: Vuelta, pago: PagoRow): Promise<void> {
  const curso = x.cursos.find((k) => k.id === pago.curso_id);
  if (!curso || !pago.conversacion_id || !pago.contacto_id) return;
  const contacto = await contactoDe(pago.contacto_id);
  if (!contacto) return;
  const desde = pago.datos_leido ?? pago.datos_desde ?? pago.creado_en;
  const { data: nuevos } = await db
    .from('mensajes')
    .select('tipo, contenido, creado_en')
    .eq('conversacion_id', pago.conversacion_id)
    .eq('remitente', 'cliente')
    .gt('creado_en', desde)
    .order('creado_en')
    .limit(20);
  if (!nuevos?.length) {
    if (!pago.avisado && Date.now() - ms(pago.datos_desde ?? pago.creado_en) > AVISAR_SIN_DATOS_MS) {
      await avisar(x, pago, `⏳ ${quien(contacto.nombre, pago.telefono)} pagó "${curso.nombre}" pero todavía no mandó sus datos.`);
      await actualizar(pago, { avisado: true });
    }
    return;
  }
  const ultimo = nuevos[nuevos.length - 1].creado_en;
  if (Date.now() - ms(ultimo) < QUIETO_DATOS_MS) return;

  if (curso.club) return completarClub(x, pago, curso, false, ultimo);
  if (curso.aula) return completarAula(x, pago, curso, false, ultimo);
  const faltan = await datosQueFaltan(x, curso, contacto.id, pago.datos);
  if (!faltan.length) return inscribir(x, pago, curso);
  const textos = nuevos.filter((m) => m.tipo === 'texto' && m.contenido?.trim()).map((m) => m.contenido!.trim());
  if (!textos.length) return actualizar(pago, { datos_leido: ultimo });

  const ids = new Map(faltan.map((f, i) => [`d${i + 1}`, f] as const));
  const detalle = (f: Campo) =>
    f.tipo === 'fecha' ? ' (fecha, en formato AAAA-MM-DD)' : f.tipo === 'numero' ? ' (número)' : f.tipo === 'seleccion' && f.opciones.length ? ` (una de: ${f.opciones.join(', ')})` : '';
  const r = await llamar(x.c, [
    {
      role: 'system',
      content: `Ayudas a inscribir a un cliente que ya pagó. De sus mensajes, extrae SOLO estos datos (id: dato):
${[...ids].map(([k, f]) => `- ${k}: ${f.nombre}${detalle(f)}`).join('\n')}
Responde SOLO con JSON: {"datos": {"d1": "valor" o null, ...}}. No inventes nada: si un dato no está, null. El nombre completo lleva nombre y apellido.`,
    },
    { role: 'user', content: textos.join('\n') },
  ]);
  if (!r.ok) {
    const intentos = pago.intentos + 1;
    if (intentos >= MAX_INTENTOS || r.cupo) await paraRevisar(x, pago, curso, `La IA no pudo leer sus datos: ${r.mensaje}`);
    else await actualizar(pago, { intentos });
    return;
  }
  const crudo = (r.json.datos && typeof r.json.datos === 'object' ? r.json.datos : {}) as Record<string, unknown>;
  const datos = { ...pago.datos };
  for (const [k, f] of ids) {
    const valor = crudo[k] == null ? '' : String(crudo[k]).trim().slice(0, 300);
    if (!valor || /^null$/i.test(valor)) continue;
    datos[f.id] = valor;
    await guardarDato(contacto.id, f, valor);
  }
  const siguen = faltan.filter((f) => !datos[f.id]);
  const rondas = pago.rondas + 1;
  await actualizar(pago, { datos, datos_leido: ultimo, rondas, intentos: 0 });
  if (!siguen.length) return inscribir(x, pago, curso);
  if (rondas >= MAX_RONDAS) return paraRevisar(x, pago, curso, `Faltan sus datos: ${siguen.map((f) => f.nombre).join(', ')}`);
  await mandar(x, pago, [{ tipo: 'falta', texto: rellenar(textosDe(curso).falta, contacto.nombre, { curso: curso.nombre, datos: lista(siguen) }) }]);
}

// Lo que pediste desde la pantalla: confirmar o rechazar.
async function hacerAccion(x: Vuelta, pago: PagoRow): Promise<void> {
  const accion = pago.accion;
  const { data: tomado } = await db.from('siguelo_pagos').update({ accion: null }).eq('id', pago.id).eq('accion', accion!).select('id');
  if (!tomado?.length) return;
  pago.accion = null;
  const curso = x.cursos.find((k) => k.id === pago.curso_id) ?? null;
  if (accion === 'confirmar') {
    // Un recibo de papel del club que quedó para revisar: ya pagó en la sucursal, no se hace otra reserva.
    if (pago.lectura?.es_recibo_club && pago.estado === 'revisar') {
      const numero = numeroRecibo(pago.lectura.numero_recibo) || 'sin número';
      return registrarRecibo(x, pago, curso, { numero, sucursal: null, estudiantes: [], monto: pago.monto ?? pago.lectura.monto ?? 0 }, true);
    }
    if (!curso) return actualizar(pago, { motivo: 'Elige el curso antes de confirmar' });
    if (pago.estado === 'datos' && curso.club) return completarClub(x, pago, curso, false);
    if (curso.aula && (pago.estado === 'datos' || (pago.estado === 'revisar' && pago.oportunidad_id))) return completarAula(x, pago, curso, false);
    // Un plan de tu agencia que quedó para revisar (por ejemplo, no se pudo crear el acceso): se reintenta.
    if (curso.plan_id && pago.estado === 'revisar' && pago.oportunidad_id) return completarAgencia(x, pago, curso, true);
    if (pago.estado === 'datos' || pago.estado === 'reservado') return inscribir(x, pago, curso, true);
    if (pago.estado !== 'inscrito') {
      if (!pago.contacto_id) await actualizar(pago, { contacto_id: await asegurarContacto(x.c.ia.empresa_id, pago.telefono) });
      if (curso.club && pago.oportunidad_id) return completarClub(x, pago, curso, false);
      return confirmar(x, pago, curso, true);
    }
  } else if (accion === 'rechazar' && pago.estado !== 'inscrito' && pago.estado !== 'datos') {
    return rechazar(x, pago, curso, pago.motivo?.trim() || 'no pudimos validar los datos del pago', true);
  }
}

// Una vuelta (cada 10 s): comprobantes nuevos, reintentos, lo que pediste y los datos.
export async function revisarPagos(c: Config): Promise<void> {
  const { data: cursos, error } = await db.from('siguelo_cursos').select('*').eq('empresa_id', c.ia.empresa_id);
  if (error || !cursos?.length) return; // sin la Fase 5 pegada, o sin cursos
  const x: Vuelta = { c, cursos, campos: null };
  const empresaId = c.ia.empresa_id;

  const { data: nuevos } = await db.rpc('siguelo_pagos_por_leer', { p_empresa: empresaId });
  for (const m of (nuevos || []).slice(0, 3) as PagoPorLeerRow[]) {
    const { data: pago } = await db
      .from('siguelo_pagos')
      .insert({
        empresa_id: empresaId,
        contacto_id: m.contacto_id,
        conversacion_id: m.conversacion_id,
        linea_id: m.linea_id,
        telefono: m.telefono,
        mensaje_id: m.mensaje_id,
        media_url: m.media_url,
        estado: 'leyendo',
        datos_desde: m.creado_en,
        creado_en: ahoraISO(),
        actualizado_en: ahoraISO(),
      })
      .select('*')
      .maybeSingle();
    if (pago && !(await leerComprobante(x, pago))) return; // si la IA falla, no insiste con los demás
  }

  const { data: reintentos } = await db
    .from('siguelo_pagos')
    .select('*')
    .eq('empresa_id', empresaId)
    .eq('estado', 'leyendo')
    .lt('actualizado_en', new Date(Date.now() - REINTENTAR_MS).toISOString())
    .order('actualizado_en')
    .limit(3);
  for (const pago of reintentos || []) if (!(await leerComprobante(x, pago))) return;

  const { data: acciones } = await db.from('siguelo_pagos').select('*').eq('empresa_id', empresaId).in('accion', ['confirmar', 'rechazar']).limit(10);
  for (const pago of acciones || []) await hacerAccion(x, pago);

  const { data: conDatos } = await db.from('siguelo_pagos').select('*').eq('empresa_id', empresaId).eq('estado', 'datos').order('actualizado_en').limit(10);
  for (const pago of conDatos || []) await leerDatos(x, pago);

  await revisarReservas(x);
  await buscarComprobantesPendientes(x);
}

// ---------- Reserva en el sistema del club ----------

// Junta los datos de la reserva (de toda la conversación: suelen decir el curso y el horario antes de pagar)
// y, si está todo, deja la reserva. Si falta algo, se lo pide.
async function completarClub(x: Vuelta, pago: PagoRow, curso: CursoRow, primeraVez: boolean, hasta?: string): Promise<void> {
  const contacto = await contactoDe(pago.contacto_id);
  const cfg = await configClub(x.c.ia.empresa_id);
  const negocio = pago.linea_id ? await negocioDeLinea(pago.linea_id) : null;
  if (!contacto || !cfg || !negocio?.club_sucursal_id) {
    return paraRevisar(x, pago, curso, !cfg ? 'Falta conectar tu sistema del club (Inscripciones → Sistema del club)' : 'El negocio de este número no tiene elegida su sucursal del club (Negocios)');
  }
  let grupos: Awaited<ReturnType<typeof gruposClub>>;
  try {
    grupos = (await gruposClub(cfg, negocio.club_sucursal_id)).filter((g) => !lleno(g));
  } catch (err) {
    return paraRevisar(x, pago, curso, `No se pudo leer los horarios del club: ${(err as Error).message}`);
  }
  const ids = new Map<string, (typeof grupos)[number]>(grupos.map((g, i) => [`k${i + 1}`, g]));
  const { data: chat } = pago.conversacion_id
    ? await db.from('mensajes').select('remitente, tipo, contenido, creado_en').eq('conversacion_id', pago.conversacion_id).order('creado_en', { ascending: false }).limit(30)
    : { data: [] };
  const ultimoChat = chat?.[0]?.creado_en;
  const lineas = [...(chat || [])]
    .reverse()
    .filter((m) => m.tipo === 'texto' && m.contenido?.trim())
    .map((m) => `${m.remitente === 'cliente' ? 'Cliente' : 'Nosotros'}: ${m.contenido!.trim()}`);
  const r = await llamar(x.c, [
    {
      role: 'system',
      content: `Ayudas a inscribir a un cliente que ya pagó en un club de cursos para niños. Con lo que dijo en la conversación (antes o después de pagar), arma los datos de la inscripción.
GRUPOS CON CUPO (id: curso · días · horario):
${[...ids].map(([k, g]) => `- ${k}: ${g.curso} · ${textoHorario(g)}`).join('\n') || '(ninguno)'}
Responde SOLO con JSON: {"tutor": "nombre del papá, mamá o tutor" o null, "estudiantes": [{"nombre": "nombre completo del niño o niña" o null, "fecha_nacimiento": "AAAA-MM-DD" o null, "grupo": "id de la lista" o null}]}
No inventes nada: si un dato no está, null. Si solo dice la edad, fecha_nacimiento es null. Si elige un curso u horario que no está en la lista, grupo es null. Si inscribe a varios hermanos, uno por cada uno.`,
    },
    { role: 'user', content: lineas.join('\n') || '(sin mensajes)' },
  ]);
  if (!r.ok) {
    if (r.cupo) return paraRevisar(x, pago, curso, `La IA no pudo leer los datos de la inscripción: ${r.mensaje}`);
    return actualizar(pago, { intentos: pago.intentos + 1, ...(primeraVez ? { estado: 'datos' } : {}) });
  }
  const crudo = r.json as { tutor?: unknown; estudiantes?: unknown };
  const estudiantes = (Array.isArray(crudo.estudiantes) ? crudo.estudiantes : []).slice(0, 6).map((e) => {
    const o = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
    return {
      nombre: o.nombre ? String(o.nombre).slice(0, 120) : null,
      fecha_nacimiento: o.fecha_nacimiento ? String(o.fecha_nacimiento).slice(0, 10) : null,
      grupo: typeof o.grupo === 'string' ? ids.get(o.grupo.trim())?.grupo ?? null : null,
    };
  });
  const datos: DatosClub = mezclarDatosClub(pago.club, { tutor: crudo.tutor ? String(crudo.tutor).slice(0, 120) : null, estudiantes });
  const faltan = faltanClub(datos);
  const rondas = primeraVez ? 0 : pago.rondas + 1;
  const leido = hasta ?? (primeraVez ? ultimoChat : undefined);
  await actualizar(pago, { club: datos, rondas, intentos: 0, estado: 'datos', ...(leido ? { datos_leido: leido } : {}) });
  if (!faltan.length) return crearReserva(x, pago, curso, grupos);
  if (rondas >= MAX_RONDAS) return paraRevisar(x, pago, curso, `Faltan datos para la reserva: ${faltan.join(', ')}`);
  const t = textosDe(curso);
  await mandar(x, pago, [{ tipo: primeraVez ? 'pedir_datos' : 'falta', texto: rellenar(primeraVez ? t.pedir_datos : t.falta, contacto.nombre, { curso: curso.nombre, datos: faltan.map((f) => `• ${f}`).join('\n') }) }]);
}

async function crearReserva(x: Vuelta, pago: PagoRow, curso: CursoRow, grupos: Awaited<ReturnType<typeof gruposClub>>): Promise<void> {
  const contacto = await contactoDe(pago.contacto_id);
  const cfg = await configClub(x.c.ia.empresa_id);
  const negocio = pago.linea_id ? await negocioDeLinea(pago.linea_id) : null;
  if (!cfg || !negocio?.club_sucursal_id || !pago.club) return;
  try {
    const sucursal = negocio.club_sucursal_id;
    const [yo, tarifas] = await Promise.all([vendedorYo(cfg), tarifasClub(cfg, sucursal)]);
    const id = randomUUID();
    let foto: string | null = null;
    if (pago.media_url) {
      const archivo = await descargar(pago.media_url);
      const mime = typeof archivo === 'string' ? '' : tipoImagen(archivo.datos);
      if (typeof archivo !== 'string' && mime) foto = await subirFoto(cfg, `${yo.id}/${id}.${mime.split('/')[1].replace('jpeg', 'jpg')}`, archivo.datos, mime);
    }
    const monto = formatoMonto(pago.monto, curso.moneda);
    const reserva = armarReserva({
      id,
      sucursal,
      datos: pago.club,
      grupos,
      tarifas,
      telefono: pago.telefono,
      pagoQr: Number(pago.monto || 0),
      foto,
      nota: `Desde WhatsApp (SígueloCRM): pagó ${monto} por QR${pago.transaccion ? `, transacción ${pago.transaccion}` : ''}. La IA revisó el comprobante.${foto ? '' : ' El comprobante (PDF) está en el CRM.'}`,
      hoy: fechaDe(Date.now(), x.c.zona),
      claves: randomUUID,
    });
    await rpcVendedor(cfg, 'vendedor_reservar', { p_reserva: reserva });
    const cursos = reserva.datos.estudiantes.map((e) => `${e.cursos[0].curso} (${e.cursos[0].horario})`).join(', ');
    const club = { ...pago.club, estudiantes: pago.club.estudiantes.map((e, i) => ({ ...e, curso_texto: `${reserva.datos.estudiantes[i].cursos[0].curso} (${reserva.datos.estudiantes[i].cursos[0].horario})` })) };
    await actualizar(pago, { estado: 'reservado', club_reserva_id: id, motivo: null, club });
    await mandar(x, pago, [{ tipo: 'reservado', texto: rellenar(textosDe(curso).reservado, contacto?.nombre, { curso: cursos, monto }) }]);
    await avisar(x, pago, `🧾 ${quien(contacto?.nombre, pago.telefono)}: la inscripción de ${reserva.datos.estudiantes.map((e) => e.nombre).join(' y ')} quedó en "Reservas de vendedores" de tu sistema del club. Confírmala con un clic.`);
    await registrar(x.c.ia.empresa_id, pago.contacto_id, 'pago', `Reserva en el club para ${reserva.datos.estudiantes.map((e) => e.nombre).join(', ')} (${cursos}); total sugerido ${formatoMonto(reserva.total_sugerido, curso.moneda)}, pagado por QR ${formatoMonto(reserva.pago_qr, curso.moneda)}.`);
  } catch (err) {
    await paraRevisar(x, pago, curso, `No se pudo dejar la reserva en el club: ${(err as Error).message}`);
  }
}

// ---------- Inscripción en el Aula virtual ----------

// Junta el nombre del alumno y el plan (de toda la conversación: suelen decirlo antes de pagar)
// y, si está todo, lo inscribe en el aula. Si falta algo, se lo pide.
async function completarAula(x: Vuelta, pago: PagoRow, curso: CursoRow, primeraVez: boolean, hasta?: string): Promise<void> {
  const contacto = await contactoDe(pago.contacto_id);
  const cfg = await configAula(x.c.ia.empresa_id);
  if (!contacto || !cfg) return paraRevisar(x, pago, curso, !cfg ? 'Falta conectar tu Aula virtual (Inscripciones → Aula virtual)' : 'No se encontró el contacto');
  if (pago.aula?.inscrito_en) return; // ya quedó inscrito (no se repite)
  let planes: PlanAula[];
  let grupos: Awaited<ReturnType<typeof gruposAula>>;
  try {
    [planes, grupos] = await Promise.all([planesAula(cfg), gruposAula(cfg).catch(() => [])]);
  } catch (err) {
    return paraRevisar(x, pago, curso, `No se pudo leer los planes del aula: ${(err as Error).message}`);
  }
  if (!planes.length) return paraRevisar(x, pago, curso, 'Tu aula no tiene planes activos');
  const ids = new Map<string, PlanAula>(planes.map((p, i) => [`p${i + 1}`, p]));
  const { data: chat } = pago.conversacion_id
    ? await db.from('mensajes').select('remitente, tipo, contenido, creado_en').eq('conversacion_id', pago.conversacion_id).order('creado_en', { ascending: false }).limit(30)
    : { data: [] };
  const lineas = [...(chat || [])]
    .reverse()
    .filter((m) => m.tipo === 'texto' && m.contenido?.trim())
    .map((m) => `${m.remitente === 'cliente' ? 'Cliente' : 'Nosotros'}: ${m.contenido!.trim()}`);
  const r = await llamar(x.c, [
    {
      role: 'system',
      content: `Ayudas a inscribir en un aula virtual de ajedrez a alguien que ya pagó. Con lo que dijo en la conversación (antes o después de pagar), arma los datos de la inscripción.
PLANES (id: plan):
${[...ids].map(([k, p]) => `- ${k}: ${textoPlan(p, grupos)}`).join('\n')}
Pagó: ${formatoMonto(pago.monto, curso.moneda)}.
Responde SOLO con JSON: {"alumno": "nombre completo de quien va a tomar las clases" o null, "plan": "id de la lista" o null}
No inventes nada: si un dato no está, null. Si el que escribe es el papá o la mamá, el alumno es su hijo o hija (no el que escribe). Si no dijo el plan pero lo que pagó es justo el precio de un solo plan, usa ese.`,
    },
    { role: 'user', content: lineas.join('\n') || '(sin mensajes)' },
  ]);
  if (!r.ok) {
    if (r.cupo) return paraRevisar(x, pago, curso, `La IA no pudo leer los datos de la inscripción: ${r.mensaje}`);
    return actualizar(pago, { intentos: pago.intentos + 1, ...(primeraVez ? { estado: 'datos' } : {}) });
  }
  const alumnoLeido = typeof r.json.alumno === 'string' && r.json.alumno.trim() && !/^null$/i.test(r.json.alumno.trim()) ? r.json.alumno.trim().slice(0, 120) : null;
  const planLeido = typeof r.json.plan === 'string' ? ids.get(r.json.plan.trim()) : undefined;
  // Si la IA no lo dijo: el único plan, o el único con ese precio.
  const porPrecio = pago.monto != null ? planes.filter((p) => Math.abs(Number(p.precio) - Number(pago.monto)) < 0.01) : [];
  const plan = planLeido ?? planes.find((p) => p.id === pago.aula?.plan) ?? (planes.length === 1 ? planes[0] : porPrecio.length === 1 ? porPrecio[0] : undefined);
  const alumno = alumnoLeido ?? pago.aula?.alumno ?? null;
  const datos = { ...(pago.aula || {}), alumno, plan: plan?.id ?? null };
  const faltan = [...(alumno ? [] : ['Nombre completo de quien va a tomar las clases']), ...(plan ? [] : [`El plan que quieres:\n${planes.map((p) => `   – ${textoPlan(p, grupos)}`).join('\n')}`])];
  const rondas = primeraVez ? 0 : pago.rondas + 1;
  const ultimo = (chat || [])[0]?.creado_en;
  const leido = hasta ?? (primeraVez ? ultimo : undefined);
  await actualizar(pago, { aula: datos, rondas, intentos: 0, estado: 'datos', ...(leido ? { datos_leido: leido } : {}) });
  if (!faltan.length && plan && alumno) return inscribirAula(x, pago, curso, alumno, plan);
  if (rondas >= MAX_RONDAS) return paraRevisar(x, pago, curso, `Faltan datos para inscribir en el aula: ${faltan.map((f) => f.split(':')[0]).join(', ')}`);
  const t = textosDe(curso);
  await mandar(x, pago, [{ tipo: primeraVez ? 'pedir_datos' : 'falta', texto: rellenar(primeraVez ? t.pedir_datos : t.falta, contacto.nombre, { curso: curso.nombre, datos: faltan.map((f) => `• ${f}`).join('\n') }) }]);
}

const fechaCorta = (f: string) => f.split('-').reverse().join('/');

async function inscribirAula(x: Vuelta, pago: PagoRow, curso: CursoRow, alumno: string, plan: PlanAula): Promise<void> {
  const cfg = await configAula(x.c.ia.empresa_id);
  const contacto = await contactoDe(pago.contacto_id);
  if (!cfg) return;
  const monto = Number(pago.monto || 0);
  try {
    const hecho = await inscribirEnAula(cfg, {
      alumno,
      telefono: pago.telefono.split('@')[0],
      plan,
      monto,
      hoy: fechaDe(Date.now(), x.c.zona),
      nota: `Desde WhatsApp (SígueloCRM): pagó ${formatoMonto(monto, curso.moneda)} por QR${pago.transaccion ? `, transacción ${pago.transaccion}` : ''}. La IA revisó el comprobante.`,
    });
    // Primero se anota (así un reintento nunca lo inscribe dos veces); la contraseña no se guarda.
    await actualizar(pago, {
      estado: 'inscrito',
      motivo: null,
      accion: null,
      aula: { alumno, plan: plan.id, usuario_id: hecho.usuario_id, usuario: hecho.usuario, nueva: hecho.nueva, inscrito_en: new Date().toISOString() },
    });
    const t = textosDe(curso);
    const variables = { alumno, curso: plan.nombre, desde: fechaCorta(hecho.desde), hasta: fechaCorta(hecho.hasta), enlace: cfg.enlace, usuario: hecho.usuario, clave: hecho.clave ?? '', monto: formatoMonto(monto, curso.moneda) };
    const mensajes = [{ tipo: 'aula', texto: rellenar(hecho.nueva ? t.aula! : t.aula_ya!, contacto?.nombre, variables) }];
    if (curso.link_grupo.trim()) mensajes.push({ tipo: 'link', texto: textoLink(curso, contacto?.nombre ?? null, { curso: plan.nombre, monto: variables.monto }) });
    await mandar(x, pago, mensajes);
    const saldo = Number(plan.precio) - monto;
    await avisar(x, pago, `🎓 ${quien(contacto?.nombre, pago.telefono)}: ${alumno} quedó inscrito en el Aula virtual (${plan.nombre}, del ${variables.desde} al ${variables.hasta})${hecho.nueva ? ` con la cuenta nueva "${hecho.usuario}"` : ` en su cuenta "${hecho.usuario}"`}.${saldo > 0.009 ? ` Queda un saldo de ${formatoMonto(saldo, curso.moneda)}.` : ''}`);
    await registrar(x.c.ia.empresa_id, pago.contacto_id, 'pago', `${alumno} quedó inscrito en el Aula virtual: ${plan.nombre}, del ${variables.desde} al ${variables.hasta}, pagó ${variables.monto}${hecho.nueva ? `, cuenta nueva "${hecho.usuario}"` : `, cuenta "${hecho.usuario}"`}.`);
  } catch (err) {
    await paraRevisar(x, pago, curso, `No se pudo inscribir en el aula: ${(err as Error).message}`);
  }
}

// ---------- Plan de tu agencia ----------
// El cliente pagó un plan: se registra la venta, se crea o renueva su acceso al CRM (si el plan lo
// trae), se le confirma y te llega un aviso con todo lo que necesitas para seguir con él.
async function completarAgencia(x: Vuelta, pago: PagoRow, curso: CursoRow, aMano = false): Promise<void> {
  if (pago.agencia?.venta_id) return; // ya se registró (no se repite)
  const empresaId = x.c.ia.empresa_id;
  const contacto = await contactoDe(pago.contacto_id);
  if (!contacto || !curso.plan_id) return paraRevisar(x, pago, curso, 'No se encontró el contacto o el plan');
  const monto = Number(pago.monto ?? curso.precio);
  const tel = pago.telefono.split('@')[0];
  // Lo que contó en la conversación, para su cuenta y para tu aviso.
  const { data: chat } = pago.conversacion_id
    ? await db.from('mensajes').select('remitente, tipo, contenido, creado_en').eq('conversacion_id', pago.conversacion_id).order('creado_en', { ascending: false }).limit(40)
    : { data: [] };
  const lineas = [...(chat || [])]
    .reverse()
    .filter((m) => (m.tipo === 'texto' || m.tipo === 'audio') && m.contenido?.trim())
    .map((m) => `${m.remitente === 'cliente' ? 'Cliente' : 'Nosotros'}: ${m.contenido!.trim()}`);
  const r = await llamar(x.c, [
    {
      role: 'system',
      content: `Un cliente acaba de pagar un plan de una agencia de marketing por WhatsApp. Con la conversación, arma sus datos para que el dueño sepa exactamente cómo seguir.
Responde SOLO con JSON: {"nombre": "nombre de la persona", "negocio": "nombre de su negocio o empresa", "rubro": "a qué se dedica", "correo": "su correo", "necesita": "qué quiere lograr o qué necesita, en una frase", "acordado": "lo que ya se acordó (fechas, detalles, materiales)", "siguiente": "el siguiente paso concreto que debe hacer el dueño con este cliente"}
No inventes nada: lo que no está en la conversación va como null.`,
    },
    { role: 'user', content: lineas.join('\n') || '(sin mensajes)' },
  ]);
  const j = r.ok ? r.json : {};
  const dato = (v: unknown) => (typeof v === 'string' && v.trim() && !/^(null|ninguno|no)$/i.test(v.trim()) ? v.trim().slice(0, 300) : null);
  const nombre = dato(j.nombre) || contacto.nombre?.trim() || `+${tel}`;
  const negocio = dato(j.negocio);
  const v = await ventaPorPago(empresaId, {
    plan_id: curso.plan_id,
    cliente: nombre,
    negocio,
    telefono: tel,
    monto,
    contacto_id: contacto.id,
    nota: `Pagó por QR${pago.transaccion ? ` (transacción ${pago.transaccion})` : ''}: la IA revisó el comprobante.`,
  });
  if (!v.ok) return paraRevisar(x, pago, curso, `No se pudo registrar la venta del plan: ${v.mensaje}`);
  const cuenta = v.cuenta;
  // Primero se anota (un reintento nunca lo registra dos veces); la contraseña no se guarda.
  await actualizar(pago, { estado: 'inscrito', motivo: null, accion: null, agencia: { venta_id: v.venta_id, cuenta_id: cuenta?.empresa_id ?? null, usuario: cuenta?.usuario ?? null, hecho_en: new Date().toISOString() } });
  const hasta = cuenta?.vence_en ? new Intl.DateTimeFormat('es', { timeZone: x.c.zona, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(cuenta.vence_en)) : null;
  const t = textosDe(curso);
  const variables = { curso: v.plan.nombre, monto: formatoMonto(monto, curso.moneda) };
  const mensajes = [{ tipo: 'confirmado', texto: rellenar(t.confirmado, contacto.nombre, variables) }];
  if (cuenta?.nueva && cuenta.contrasena) {
    mensajes.push({
      tipo: 'acceso',
      texto: `🔑 Tu acceso a la plataforma:\n\nEntra aquí: https://${DOMINIO_USUARIOS}\nUsuario: ${cuenta.usuario}\nContraseña: ${cuenta.contrasena}${hasta ? `\nVigente hasta el ${hasta}` : ''}\n\nAhí conectas tu WhatsApp (en Conexiones) y cargas la información de tu negocio.`,
    });
  } else if (cuenta) {
    mensajes.push({ tipo: 'acceso', texto: `✅ Tu acceso a la plataforma quedó renovado${hasta ? ` hasta el ${hasta}` : ''} (usuario ${cuenta.usuario}).` });
  }
  mensajes.push({ tipo: 'registrado', texto: `Ya quedaste registrado en "${v.plan.nombre}" ✅. En breve nos comunicamos contigo para coordinar todo lo demás. ¡Gracias por confiar en nosotros! 🙌` });
  await mandar(x, pago, mensajes);
  if (!aMano) {
    const filas = [
      `💼 *Nueva venta*: ${quien(nombre, pago.telefono)}${negocio ? ` — ${negocio}` : ''} pagó ${formatoMonto(monto, curso.moneda)} por "${v.plan.nombre}" (comprobante revisado ✅).`,
      dato(j.rubro) && `   🏷️ Rubro: ${dato(j.rubro)}`,
      dato(j.correo) && `   ✉️ Correo: ${dato(j.correo)}`,
      dato(j.necesita) && `   🎯 Necesita: ${dato(j.necesita)}`,
      dato(j.acordado) && `   🤝 Acordado: ${dato(j.acordado)}`,
      v.plan.incluye.length ? `   📦 Incluye: ${v.plan.incluye.join(', ')}` : '',
      cuenta?.nueva
        ? `   🔑 Su acceso al CRM: usuario *${cuenta.usuario}*, contraseña *${cuenta.contrasena}*${hasta ? ` (hasta el ${hasta})` : ''}. Ya se lo mandé.`
        : cuenta
          ? `   🔑 Su acceso al CRM quedó renovado${hasta ? ` hasta el ${hasta}` : ''} (usuario ${cuenta.usuario}).`
          : `   📌 Plan sin acceso al CRM: le dije que te comunicas con él para coordinar.`,
      `   👉 Siguiente paso: ${dato(j.siguiente) || 'escríbele para coordinar lo que sigue'}.`,
    ];
    await avisar(x, pago, filas.filter(Boolean).join('\n'));
  }
  await registrar(empresaId, contacto.id, 'pago', `Venta del plan "${v.plan.nombre}" a ${nombre}${negocio ? ` (${negocio})` : ''}: ${formatoMonto(monto, curso.moneda)}${cuenta ? (cuenta.nueva ? ` · acceso nuevo "${cuenta.usuario}"` : ' · acceso renovado') : ''}.`);
}

// Cada 2 minutos: las reservas que confirmaste en el club → se le manda el link; las rechazadas quedan para revisar.
const ultimaRevision = new Map<string, number>();
async function revisarReservas(x: Vuelta): Promise<void> {
  const empresaId = x.c.ia.empresa_id;
  if (Date.now() - (ultimaRevision.get(empresaId) ?? 0) < 2 * MIN) return;
  const { data: reservados } = await db.from('siguelo_pagos').select('*').eq('empresa_id', empresaId).eq('estado', 'reservado').limit(50);
  if (!reservados?.length) return;
  ultimaRevision.set(empresaId, Date.now());
  const cfg = await configClub(empresaId);
  if (!cfg) return;
  let lista: { id: string; estado: string; motivo?: string | null }[];
  try {
    lista = (await rpcVendedor(cfg, 'vendedor_reservas')) || [];
  } catch (err) {
    console.error('Club: no se pudo revisar las reservas:', (err as Error).message);
    return;
  }
  for (const pago of reservados) {
    const r = lista.find((y) => y.id === pago.club_reserva_id);
    const curso = x.cursos.find((k) => k.id === pago.curso_id);
    if (!r || !curso || r.estado === 'pendiente') continue;
    if (r.estado === 'aprobada') {
      await inscribir(x, pago, curso, true);
      await mandarComprobanteClub(x, pago, cfg).catch((err) => console.error('Club: no se pudo mandar el comprobante:', (err as Error).message));
    } else {
      await actualizar(pago, { estado: 'revisar', motivo: `La reserva se ${r.estado === 'rechazada' ? 'rechazó' : 'anuló'} en el club${r.motivo ? `: ${r.motivo}` : ''}` });
      await registrar(empresaId, pago.contacto_id, 'pago', `La reserva de +${pago.telefono.split('@')[0]} se ${r.estado === 'rechazada' ? 'rechazó' : 'anuló'} en el club.`);
    }
  }
}

// ---------- Comprobante del club ----------

// Al aprobar la reserva, tu sistema emite el comprobante (el mismo PDF que imprime la
// secretaria). Se le manda al cliente apenas aparece: enseguida y, si todavía no llegó
// (tu sistema lo sube al sincronizar), se vuelve a buscar cada 10 minutos durante un día.
// Necesita el permiso «Consultas del CRM de WhatsApp» del vendedor; sin él no hace nada.
const BUSCAR_COMPROBANTE_MS = 24 * HORA;
const ultimaBusqueda = new Map<string, number>();

// true si ya no hay que seguir buscando (se mandó, o no hay permiso).
async function mandarComprobanteClub(x: Vuelta, pago: PagoRow, cfg: ConfigClub): Promise<boolean> {
  if (!pago.club || pago.club.comprobante_listo) return true;
  const celular = celularDeChat(pago.telefono);
  if (!celular) return true;
  const r = await comprobantesPorCelular(cfg, celular, pago.creado_en);
  if (!r) return true;
  const yaMandados = new Set(pago.club.comprobantes ?? []);
  const anulados = new Set(r.anulados || []);
  const candidatos = (r.comprobantes || []).filter((c) => !yaMandados.has(c.id) && c.contenido?.lineas).reverse();
  if (!candidatos.length) return false;
  // Uno que ya se mandó (por ejemplo, al verlo como inscripción nueva del sistema) no se repite.
  const nuevos: typeof candidatos = [];
  for (const c of candidatos.slice(0, 3)) if (await apartarComprobante(x.c.ia.empresa_id, c, telefonoDeCelular(celular), 'reserva')) nuevos.push(c);
  if (!nuevos.length) {
    await actualizar(pago, { club: { ...pago.club, comprobantes: [...yaMandados, ...candidatos.map((c) => c.id)], comprobante_listo: true } });
    return true;
  }
  const mensajes: MensajePago[] = [];
  for (const c of nuevos) {
    const url = await subirPdf(x.c.ia.empresa_id, c.numero, await generarPdf(c.contenido, anulados));
    if (!url) {
      // Se suelta para volver a intentarlo en la próxima búsqueda.
      for (const n of nuevos) await db.from('siguelo_club_enviados').delete().eq('empresa_id', x.c.ia.empresa_id).eq('comprobante_id', n.id);
      return false;
    }
    mensajes.push({ tipo: 'comprobante', texto: mensajeWhatsapp(c.contenido) }, { tipo: 'comprobante', texto: `Comprobante ${c.numero}.pdf`, pdf: url });
  }
  await mandar(x, pago, mensajes);
  await actualizar(pago, { club: { ...pago.club, comprobantes: [...yaMandados, ...nuevos.map((c) => c.id)], numeros: [...(pago.club.numeros ?? []), ...nuevos.map((c) => c.numero)], comprobante_listo: true } });
  await registrar(x.c.ia.empresa_id, pago.contacto_id, 'pago', `Se le mandó el comprobante del club ${nuevos.map((c) => c.numero).join(', ')}.`);
  return true;
}

async function buscarComprobantesPendientes(x: Vuelta): Promise<void> {
  const empresaId = x.c.ia.empresa_id;
  if (Date.now() - (ultimaBusqueda.get(empresaId) ?? 0) < 10 * MIN) return;
  ultimaBusqueda.set(empresaId, Date.now());
  const { data } = await db
    .from('siguelo_pagos')
    .select('*')
    .eq('empresa_id', empresaId)
    .eq('estado', 'inscrito')
    .gte('actualizado_en', new Date(Date.now() - BUSCAR_COMPROBANTE_MS).toISOString())
    .limit(20);
  // Los recién inscritos ya se buscaron al aprobarse la reserva.
  const pendientes = (data || []).filter((p) => p.club_reserva_id && p.club && !p.club.comprobante_listo && Date.now() - ms(p.actualizado_en) > 5 * MIN);
  if (!pendientes.length) return;
  const cfg = await configClub(empresaId);
  if (!cfg) return;
  for (const pago of pendientes) {
    try {
      await mandarComprobanteClub(x, pago, cfg);
    } catch (err) {
      console.error('Club: no se pudo buscar el comprobante:', (err as Error).message);
      return;
    }
  }
}

// ---------- Recibos de papel del club ----------

// El recibo está bien (verificado en tu sistema, o lo confirmaste tú): venta ganada, sin
// reserva (ya pagó en la sucursal).
async function registrarRecibo(
  x: Vuelta,
  pago: PagoRow,
  curso: CursoRow | null,
  r: { numero: string; sucursal: string | null; estudiantes: string[]; monto: number },
  aMano = false,
): Promise<void> {
  const empresaId = x.c.ia.empresa_id;
  const contacto = await contactoDe(pago.contacto_id);
  const hechos: string[] = [];
  let oportunidadId: string | null = pago.oportunidad_id ?? null;
  if (contacto && curso) {
    oportunidadId = await oportunidadGanada(empresaId, contacto.id, curso, r.monto);
    if (oportunidadId) hechos.push(`oportunidad ganada de ${formatoMonto(r.monto, curso.moneda)}`);
    const etapa = await moverDeEtapa(empresaId, contacto, curso, pago.linea_id);
    if (etapa) hechos.push(`pasó a "${etapa}"`);
  }
  const nombres = r.estudiantes.filter(Boolean).join(' y ');
  const donde = r.sucursal ? ` de nuestra sucursal ${r.sucursal}` : '';
  await actualizar(pago, {
    estado: 'inscrito',
    monto: r.monto,
    accion: null,
    oportunidad_id: oportunidadId,
    motivo: aMano ? `Recibo del club ${r.numero} confirmado a mano` : `Recibo del club ${r.numero} verificado en tu sistema (sucursal ${r.sucursal ?? '?'}${nombres ? `, ${nombres}` : ''})`,
    club: { tutor: null, estudiantes: [], ...(pago.club || {}), numeros: [...(pago.club?.numeros ?? []), r.numero], comprobante_listo: true },
  });
  const saludo = contacto?.nombre ? `¡Gracias, ${contacto.nombre.trim().split(/\s+/)[0]}!` : '¡Gracias!';
  await mandar(x, pago, [{ tipo: 'recibo', texto: `${saludo} Vimos tu recibo N.º ${r.numero}${donde}: ya está registrado ✅${nombres ? ` (${nombres})` : ''}` }]);
  if (!aMano) await avisar(x, pago, `🧾 ${quien(contacto?.nombre, pago.telefono)} mandó su recibo del club ${r.numero} (${r.sucursal ?? 'sucursal ?'}): ✅ está en tu sistema${hechos.length ? `; ${hechos.join(' · ')}` : ''}.`);
  await registrar(empresaId, pago.contacto_id, 'pago', `Recibo del club ${r.numero} ${aMano ? 'confirmado a mano' : `verificado en el sistema (${r.sucursal ?? '?'})`}, ${formatoMonto(r.monto, curso?.moneda ?? 'Bs')}${hechos.length ? `: ${hechos.join(' · ')}` : ''}.`);
}

// Mandó la foto de un recibo del club (con su logo): pagó en una sucursal. Se busca su
// número en tu sistema del club. Si está (y no se anuló), queda registrado como venta
// ganada y se le agradece. Si no se puede verificar, se le pregunta de qué sucursal es y
// queda para revisar; si no coincide con ningún recibo o se ve editado, queda para
// revisar. Nunca se rechaza solo: un recibo raro lo decides tú.
const numeroRecibo = (t: string | null | undefined) => String(t || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');

async function reciboDelClub(x: Vuelta, pago: PagoRow, l: LecturaComprobante, candidatos: CursoRow[]): Promise<void> {
  const empresaId = x.c.ia.empresa_id;
  const contactoId = pago.contacto_id ?? (await asegurarContacto(empresaId, pago.telefono));
  const numero = numeroRecibo(l.numero_recibo);
  const curso = candidatos.find((k) => k.club) ?? null;
  await actualizar(pago, { contacto_id: contactoId, lectura: l, curso_id: curso?.id ?? null, transaccion: numero ? `RECIBO-${numero}` : null, monto: l.monto });
  const contacto = await contactoDe(contactoId);

  // ¿Es uno que ya mandó, o el PDF que le mandamos nosotros?
  if (numero && contactoId) {
    const { data: suyos } = await db.from('siguelo_pagos').select('id, transaccion, club').eq('contacto_id', contactoId).neq('id', pago.id).limit(50);
    if ((suyos || []).some((p) => p.transaccion === `RECIBO-${numero}` || p.club?.numeros?.includes(numero))) {
      return actualizar(pago, { estado: 'no_es', motivo: `Recibo del club ${numero} que ya estaba registrado` });
    }
  }

  const cfg = await configClub(empresaId);
  let r: ReciboClub | null = null;
  let error = '';
  if (cfg && numero) {
    try {
      r = await verificarRecibo(cfg, numero);
    } catch (err) {
      error = (err as Error).message;
    }
  }
  const sospechas = l.senales_edicion.length ? ` Señales de edición: ${l.senales_edicion.join('; ')}.` : '';

  if (r?.existe && !r.anulado && !sospechas) {
    return registrarRecibo(x, pago, curso, { numero: r.numero, sucursal: r.sucursal, estudiantes: r.estudiantes || [], monto: Number(r.total_pagado) || l.monto || 0 });
  }

  // No se pudo verificar solo: se le pregunta de dónde es y lo revisas tú.
  const motivo = r?.existe && r.anulado
    ? `Recibo del club ${r.numero} ANULADO en tu sistema.${sospechas}`
    : r?.existe
      ? `Recibo del club ${r.numero}: está en tu sistema pero la foto se ve editada.${sospechas}`
      : r && !r.existe
        ? `Recibo del club ${numero} que NO está en tu sistema (puede ser de otro lado o falso).${sospechas}`
        : !numero
          ? `Recibo del club sin número legible.${sospechas}`
          : !cfg
            ? `Recibo del club ${numero}: tu sistema del club no está conectado para verificarlo.${sospechas}`
            : error
              ? `Recibo del club ${numero}: no se pudo verificar (${error}).${sospechas}`
              : `Recibo del club ${numero}: el CRM no tiene el permiso «Consultas del CRM» para verificarlo.${sospechas}`;
  const dudoso = !!(sospechas || (r && (!r.existe || r.anulado)));
  await actualizar(pago, { estado: 'revisar', motivo });
  await mandar(x, pago, [
    dudoso
      ? { tipo: 'revisar', texto: rellenar(textosDe(curso ?? x.cursos[0]).revisar, contacto?.nombre, { curso: curso?.nombre ?? '' }) }
      : { tipo: 'recibo_sucursal', texto: '¡Gracias por mandar tu recibo! 🙌 ¿De qué sucursal es (dónde pagaste)? Así lo registramos.' },
  ]);
  await avisar(x, pago, `🧾 ${quien(contacto?.nombre, pago.telefono)} mandó un recibo del club para revisar: ${motivo}`);
  await registrar(empresaId, contactoId, 'pago', `Recibo del club para revisar: ${motivo}`);
}

// Para el QR de la IA: los cursos de un negocio con su imagen de pago.
export async function cursosConQR(empresaId: string, negocioId: string): Promise<CursoRow[]> {
  const { data, error } = await db.from('siguelo_cursos').select('*').eq('empresa_id', empresaId).eq('activo', true);
  if (error) return [];
  return (data || []).filter((k) => k.qr_url && (!k.negocio_id || k.negocio_id === negocioId));
}
