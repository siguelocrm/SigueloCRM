import { db } from '../db.js';
import { DIA, HORA, MIN, fechaDe, instante } from '../horario.js';
import { obtenerSesion } from '../../whatsapp/sesiones.js';
import { jidDestino } from '../../whatsapp/destino.js';
import { marcarEnviadoPorCRM } from '../../whatsapp/mensajes-enviados-por-crm.js';
import { conLimite, enviarConReintento, limites } from '../reintento.js';
import { linkDeGrupo } from '../linkDeGrupo.js';
import { etapasDelEmbudo, lineaDeNegocio, negociosDeEmpresa, numeroAviso, telefonoAvisosDe } from '../negocios.js';
import { cambiarEtapa } from '../motor.js';
import { asegurarContacto, chatDe, tieneWhatsapp } from '../masivos/masivos.js';
import { configClub, rpcVendedor, type ConfigClub } from './club.js';
import type { GrupoNegocio, NegocioRow } from '../tipos.js';

// Grupo de padres (pedido del Director, 10/12/2026). En la ficha del negocio, un grupo de WhatsApp
// marcado como «grupo de padres». Una vez al día, desde las 18:30 (hora del negocio), el servidor:
//  1. le pregunta a tu sistema del club qué familias se inscribieron desde la última revisión
//     (crm_familias_nuevas; la primera vez, todas las que tienen una inscripción vigente);
//  2. si el celular del papá o la mamá ya tiene chat en el CRM, lo pasa a «Venta ganada» (así no le
//     llegan más mensajes de venta);
//  3. lo añade directo al grupo (el número del negocio tiene que ser administrador del grupo). Si
//     WhatsApp no deja (su privacidad no lo permite, salió hace poco...) le manda el link del grupo,
//     una sola vez (si ya le llegó el link por un masivo en la última semana, no se lo repite);
//  4. revisa quiénes entraron con el link y te manda un resumen a tu WhatsApp (el de los avisos).
// Entre una familia y otra hay una pausa al azar, para cuidar el número.

export const HORA_REVISION = '18:30';
export const ritmoGrupoPadres = { pausaMinMs: 20_000, pausaMaxMs: 45_000 };
const LINK_NO_REPETIR_MS = 7 * DIA;
const REVISAR_ENTRADAS_MS = 30 * DIA;

export type FamiliaNueva = { celular: string; tutor: string | null; sucursal_id: string; sucursal: string; hijos: string[]; inscrito_en: string };
type RespuestaFamilias = { corte: string; familias: FamiliaNueva[] };
type Resultado = 'agregado' | 'ya_estaba' | 'link' | 'sin_whatsapp' | 'error';
type Persona = { nombre: string; telefono: string; detalle?: string };

export type ResumenGrupo = {
  negocio: string;
  grupo: string;
  familias: number;
  agregados: Persona[];
  yaEstaban: Persona[];
  links: Persona[];
  linkAntes: Persona[];
  sinWhatsapp: Persona[];
  errores: Persona[];
  entraron: Persona[];
  ganadas: number;
  problema: string | null;
};

type Participante = { id?: string; phoneNumber?: string; lid?: string; admin?: string | null };
type SockGrupos = {
  user?: { id?: string; lid?: string };
  groupGetInviteInfo?: (codigo: string) => Promise<{ id?: string; subject?: string } | undefined>;
  groupMetadata?: (jid: string) => Promise<{ subject?: string; participants?: Participante[] }>;
  groupParticipantsUpdate?: (jid: string, personas: string[], accion: 'add') => Promise<{ status?: string | number; jid?: string }[]>;
};
type InfoGrupo = { jid: string | null; nombre: string; miembros: Set<string>; soyAdmin: boolean; soyMiembro: boolean };

const digitos = (t: string | null | undefined) => String(t || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const telefonoDe = (p: Participante) => digitos(p.phoneNumber || (String(p.id || '').endsWith('@s.whatsapp.net') ? p.id : ''));
const primerNombre = (t: string | null) => (t || '').trim().split(/\s+/)[0]?.toLowerCase().replace(/^./, (c) => c.toUpperCase()) || '';
const esperar = (ms: number) => (ms > 0 ? new Promise((ok) => setTimeout(ok, ms)) : Promise.resolve());
const pausa = () => esperar(ritmoGrupoPadres.pausaMinMs + Math.random() * Math.max(0, ritmoGrupoPadres.pausaMaxMs - ritmoGrupoPadres.pausaMinMs));
const conTiempo = <T>(p: Promise<T> | undefined): Promise<T | undefined> =>
  p ? conLimite(p, limites.consultaMs, 'WhatsApp no respondió').catch(() => undefined) : Promise.resolve(undefined);

// Los grupos de padres de la empresa, cada uno con las sucursales del club cuyas familias recibe.
export function gruposDePadres(negocios: NegocioRow[]): { negocio: NegocioRow; grupo: GrupoNegocio; codigo: string; sucursales: Set<string> }[] {
  const lista = [];
  for (const negocio of negocios) {
    for (const grupo of negocio.grupos || []) {
      const g = grupo.padres ? linkDeGrupo(grupo.link) : null;
      const sucursales = new Set((grupo.sucursales_club?.length ? grupo.sucursales_club : [negocio.club_sucursal_id]).filter(Boolean) as string[]);
      if (g && sucursales.size) lista.push({ negocio, grupo, codigo: g.codigo, sucursales });
    }
  }
  return lista;
}

// Las familias inscritas desde esa fecha (null = todas las vigentes). null si el vendedor del CRM no tiene
// el permiso «Consultas del CRM» (o al sistema del club le falta la función).
export async function familiasNuevas(cfg: ConfigClub, desde: string | null): Promise<RespuestaFamilias | null> {
  try {
    const r = (await rpcVendedor(cfg, 'crm_familias_nuevas', { p_desde: desde })) as RespuestaFamilias;
    return { corte: r?.corte || new Date().toISOString(), familias: Array.isArray(r?.familias) ? r.familias : [] };
  } catch (err) {
    if (/permiso de consultas del CRM|permission denied|Could not find the function|does not exist|PGRST202|42883|42501/i.test((err as Error).message)) return null;
    throw err;
  }
}

// El grupo visto desde este número: quiénes están y si este número es administrador.
async function infoGrupo(sock: SockGrupos, codigo: string, nombre: string): Promise<InfoGrupo> {
  const info = await conTiempo(sock.groupGetInviteInfo?.(codigo));
  const jid = info?.id ? (info.id.includes('@') ? info.id : `${info.id}@g.us`) : null;
  const vacio: InfoGrupo = { jid, nombre: info?.subject?.trim() || nombre, miembros: new Set(), soyAdmin: false, soyMiembro: false };
  if (!jid) return vacio;
  const meta = await conTiempo(sock.groupMetadata?.(jid));
  if (!meta?.participants) return vacio;
  const yo = new Set([digitos(sock.user?.id), digitos(sock.user?.lid)].filter((x) => x.length >= 7));
  let soyAdmin = false;
  let soyMiembro = false;
  const miembros = new Set<string>();
  for (const p of meta.participants) {
    const tel = telefonoDe(p);
    if (tel) miembros.add(tel);
    if ([digitos(p.id), digitos(p.lid), tel].some((x) => yo.has(x))) {
      soyMiembro = true;
      soyAdmin = !!p.admin;
    }
  }
  return { jid, nombre: meta.subject?.trim() || vacio.nombre, miembros, soyAdmin, soyMiembro };
}

// ¿Este número ya le mandó el link de ese grupo a esa persona en la última semana? (por ejemplo, con un masivo)
async function yaRecibioLink(lineaId: string, telefono: string, codigo: string): Promise<boolean> {
  // ¿Ya va en camino? (p. ej. el comprobante del club con el link del grupo, aún en la cola de salida).
  const { data: enCola } = await db
    .from('siguelo_ia_salida')
    .select('id')
    .eq('telefono', telefono)
    .in('estado', ['pendiente', 'enviando', 'enviado'])
    .ilike('contenido', `%${codigo}%`)
    .gte('creado_en', new Date(Date.now() - LINK_NO_REPETIR_MS).toISOString())
    .limit(1);
  if (enCola?.length) return true;
  const { data: chats } = await db.from('conversaciones').select('id').eq('linea_id', lineaId).eq('contacto_telefono', telefono).limit(5);
  const ids = (chats || []).map((c) => c.id);
  if (!ids.length) return false;
  const { data } = await db
    .from('mensajes')
    .select('id')
    .in('conversacion_id', ids)
    .eq('remitente', 'agente')
    .ilike('contenido', `%${codigo}%`)
    .gte('creado_en', new Date(Date.now() - LINK_NO_REPETIR_MS).toISOString())
    .limit(1);
  return !!data?.length;
}

// Si esa persona ya está en el CRM, pasa a «Venta ganada» (la de su embudo). Devuelve si cambió.
async function pasarAGanada(empresaId: string, telefono: string, embudoNegocio: string | null): Promise<boolean> {
  const { data: contacto } = await db.from('contactos').select('id, etapa_id').eq('empresa_id', empresaId).eq('telefono', telefono).maybeSingle();
  if (!contacto) return false;
  const { data: deEmbudo } = contacto.etapa_id ? await db.from('siguelo_etapa_embudo').select('embudo_id').eq('etapa_id', contacto.etapa_id).maybeSingle() : { data: null };
  const embudo = contacto.etapa_id ? (deEmbudo?.embudo_id ?? null) : embudoNegocio;
  const ganada = (await etapasDelEmbudo(empresaId, embudo)).find((e) => e.tipo === 'ganada');
  if (!ganada || ganada.id === contacto.etapa_id) return false;
  await cambiarEtapa(empresaId, contacto.id, ganada);
  return true;
}

export const textoInvitacion = (nombre: string | null, negocio: string, grupo: string, link: string) =>
  `Hola${nombre ? ` ${nombre}` : ''} 👋 Le saluda ${negocio || 'el club'}. Le invitamos al grupo de padres de familia${grupo ? ` «${grupo}»` : ''}, donde compartimos los avisos de las clases. Únase aquí 👉 ${link}`;

// Manda el link y lo deja en el chat (el contacto se crea si no existía).
async function mandarLink(empresaId: string, lineaId: string, sock: unknown, telefono: string, nombre: string | null, texto: string): Promise<void> {
  await asegurarContacto(empresaId, { contacto_id: null, telefono, nombre });
  const chatId = await chatDe(lineaId, telefono, nombre);
  const r = await enviarConReintento(lineaId, sock, await jidDestino(sock as never, telefono), { text: texto });
  const whatsappId = r?.key?.id || null;
  if (whatsappId) marcarEnviadoPorCRM(whatsappId);
  if (chatId) await db.from('mensajes').insert({ conversacion_id: chatId, remitente: 'agente', agente_id: null, tipo: 'texto', contenido: texto, whatsapp_id: whatsappId });
}

const resumenVacio = (negocio: string, grupo: string): ResumenGrupo => ({
  negocio,
  grupo,
  familias: 0,
  agregados: [],
  yaEstaban: [],
  links: [],
  linkAntes: [],
  sinWhatsapp: [],
  errores: [],
  entraron: [],
  ganadas: 0,
  problema: null,
});

// Un grupo de padres: sus familias nuevas y quiénes entraron con el link. null si su número no está conectado
// (se reintenta en la próxima vuelta, sin perder a nadie).
async function revisarGrupo(
  empresaId: string,
  d: { negocio: NegocioRow; grupo: GrupoNegocio; codigo: string },
  familias: FamiliaNueva[],
): Promise<ResumenGrupo | null> {
  const lineaId = await lineaDeNegocio(d.negocio.id);
  const sesion = lineaId ? obtenerSesion(lineaId) : undefined;
  if (!lineaId || !sesion || sesion.estado !== 'activo') return null;
  const sock = sesion.sock as unknown as SockGrupos;
  const g = await infoGrupo(sock, d.codigo, d.grupo.nombre);
  const res = resumenVacio(d.negocio.nombre, g.nombre);
  const link = linkDeGrupo(d.grupo.link)?.link ?? d.grupo.link;
  if (!g.jid) res.problema = 'WhatsApp no reconoce el link del grupo (¿lo cambiaron?): revisa el link en la ficha del negocio.';
  else if (!g.soyMiembro) res.problema = 'el número de este negocio no está en el grupo: no puedo añadir a nadie ni ver quién entró, solo mando el link. Agrégalo al grupo como administrador.';
  else if (!g.soyAdmin) res.problema = 'el número de este negocio no es administrador del grupo: no puedo añadir directo, solo mando el link. Hazlo administrador para que las añada solo.';

  // Los que recibieron el link antes: ¿ya entraron?
  if (g.soyMiembro) {
    const { data: invitados } = await db
      .from('siguelo_grupo_padres')
      .select('id, telefono, nombre')
      .eq('empresa_id', empresaId)
      .eq('grupo_codigo', d.codigo)
      .eq('resultado', 'link')
      .is('entro_en', null)
      .gte('creado_en', new Date(Date.now() - REVISAR_ENTRADAS_MS).toISOString());
    for (const x of invitados || []) {
      if (!g.miembros.has(x.telefono)) continue;
      await db.from('siguelo_grupo_padres').update({ entro_en: new Date().toISOString(), actualizado_en: new Date().toISOString() }).eq('id', x.id);
      res.entraron.push({ nombre: x.nombre || '', telefono: x.telefono });
    }
  }

  // Un mismo celular puede venir de dos sucursales del mismo grupo: una sola vez.
  const unicas = [...new Map(familias.map((f) => [f.celular, f] as const)).values()];
  res.familias = unicas.length;
  let tocoWhatsapp = false;
  for (const f of unicas) {
    const telefono = numeroAviso(f.celular);
    const persona: Persona = { nombre: f.tutor?.trim() || f.hijos.join(', '), telefono };
    if (await pasarAGanada(empresaId, telefono, d.negocio.embudo_id).catch(() => false)) res.ganadas++;
    const { data: antes } = await db
      .from('siguelo_grupo_padres')
      .select('id, resultado, entro_en, creado_en')
      .eq('empresa_id', empresaId)
      .eq('grupo_codigo', d.codigo)
      .eq('telefono', telefono)
      .maybeSingle();
    if (antes && (antes.resultado === 'agregado' || antes.resultado === 'ya_estaba' || antes.entro_en)) continue;

    if (tocoWhatsapp) await pausa();
    tocoWhatsapp = false;
    let resultado: Resultado;
    let detalle: string | null = null;
    let yaTenia = false;
    if (g.miembros.has(telefono)) {
      resultado = 'ya_estaba';
    } else if (antes?.resultado === 'link' && Date.now() - new Date(antes.creado_en).getTime() < LINK_NO_REPETIR_MS) {
      continue;
    } else if (!(await tieneWhatsapp(sock, telefono))) {
      resultado = 'sin_whatsapp';
      tocoWhatsapp = true;
    } else {
      tocoWhatsapp = true;
      let agregado: string | null = null;
      if (g.jid && g.soyAdmin && sock.groupParticipantsUpdate) {
        try {
          const r = await conLimite(sock.groupParticipantsUpdate(g.jid, [`${telefono}@s.whatsapp.net`], 'add'), limites.envioMs, 'WhatsApp no respondió al añadir');
          agregado = String(r?.[0]?.status ?? '');
        } catch (err) {
          agregado = (err as Error).message.slice(0, 120);
        }
      }
      if (agregado === '200') resultado = 'agregado';
      else if (agregado === '409') resultado = 'ya_estaba';
      else {
        resultado = 'link';
        // 403: su privacidad no deja que lo añadan · 408: salió del grupo hace poco · 401: lo bloqueó.
        detalle = agregado === null ? null : agregado === '403' ? 'su privacidad no deja añadirlo' : agregado === '408' ? 'salió del grupo hace poco' : `WhatsApp no dejó añadirlo (${agregado})`;
        if (await yaRecibioLink(lineaId, telefono, d.codigo)) {
          detalle = 'ya tenía el link (le llegó en los últimos días)';
          yaTenia = true;
          tocoWhatsapp = agregado !== null;
        } else {
          try {
            await mandarLink(empresaId, lineaId, sock, telefono, f.tutor, textoInvitacion(primerNombre(f.tutor), d.negocio.nombre, g.nombre, link));
            if (await pasarAGanada(empresaId, telefono, d.negocio.embudo_id).catch(() => false)) res.ganadas++;
          } catch (err) {
            resultado = 'error';
            detalle = `no salió el link: ${(err as Error).message.slice(0, 150)}`;
          }
        }
      }
    }
    const ahora = new Date().toISOString();
    await db.from('siguelo_grupo_padres').upsert(
      {
        empresa_id: empresaId,
        negocio_id: d.negocio.id,
        grupo_codigo: d.codigo,
        telefono,
        nombre: persona.nombre,
        hijos: f.hijos.join(', '),
        sucursal: f.sucursal,
        resultado,
        detalle,
        entro_en: resultado === 'agregado' || resultado === 'ya_estaba' ? ahora : null,
        creado_en: ahora,
        actualizado_en: ahora,
      },
      { onConflict: 'empresa_id,grupo_codigo,telefono' },
    );
    const conDetalle: Persona = { ...persona, ...(detalle ? { detalle } : {}) };
    if (resultado === 'agregado') res.agregados.push(persona);
    else if (resultado === 'ya_estaba') res.yaEstaban.push(persona);
    else if (resultado === 'link') (yaTenia ? res.linkAntes : res.links).push(conDetalle);
    else if (resultado === 'sin_whatsapp') res.sinWhatsapp.push(persona);
    else if (resultado === 'error') res.errores.push(conDetalle);
  }
  return res;
}

const nombres = (xs: Persona[], max = 8) => {
  const lista = xs.slice(0, max).map((x) => `${x.nombre || 'sin nombre'} (${x.telefono.replace(/^591/, '')})${x.detalle ? ` — ${x.detalle}` : ''}`);
  return lista.join('; ') + (xs.length > max ? `; y ${xs.length - max} más` : '');
};

// El resumen para tu WhatsApp ('' si no pasó nada que contar).
export function textoResumen(r: ResumenGrupo): string {
  const nada = !r.familias && !r.entraron.length && !r.problema;
  if (nada) return '';
  const l = [`👨‍👩‍👧 *Grupo de padres «${r.grupo}»* (${r.negocio}) — revisión del día`, `• Familias nuevas en el sistema del club: ${r.familias}`];
  if (r.agregados.length) l.push(`• ✅ Las añadí al grupo: ${r.agregados.length} (${nombres(r.agregados)})`);
  if (r.yaEstaban.length) l.push(`• Ya estaban en el grupo: ${r.yaEstaban.length}`);
  if (r.links.length) l.push(`• 📨 Les mandé el link (no se pudo añadirlas directo): ${r.links.length} (${nombres(r.links)})`);
  if (r.linkAntes.length) l.push(`• Ya tenían el link de días anteriores (no se lo repetí): ${r.linkAntes.length}`);
  if (r.entraron.length) l.push(`• 🎉 Entraron con el link: ${r.entraron.length} (${nombres(r.entraron)})`);
  if (r.sinWhatsapp.length) l.push(`• ⚠️ Sin WhatsApp (revisa el número en el sistema del club): ${nombres(r.sinWhatsapp)}`);
  if (r.errores.length) l.push(`• ❌ No se pudo: ${nombres(r.errores)}`);
  if (r.ganadas) l.push(`• Pasé a «Venta ganada»: ${r.ganadas}`);
  if (r.problema) l.push(`⚠️ Ojo: ${r.problema}`);
  return l.join('\n');
}

async function avisar(empresaId: string, negocio: NegocioRow, texto: string): Promise<void> {
  const { data: ia } = await db.from('siguelo_ia').select('avisos').eq('empresa_id', empresaId).maybeSingle();
  // A ti (el número general de avisos); si no hay, al del negocio. Sale por el número de avisos o el del negocio.
  const general = numeroAviso(ia?.avisos?.telefono);
  const telefono = general.length >= 7 ? general : telefonoAvisosDe(null, negocio);
  const lineaId = ia?.avisos?.linea_id || (await lineaDeNegocio(negocio.id));
  if (telefono.length < 7 || !lineaId) {
    console.warn('Grupo de padres: no hay a dónde mandarte el resumen (pon tu número en IA → Ajustes → Avisos).');
    return;
  }
  const { error } = await db.from('siguelo_ia_salida').insert({
    empresa_id: empresaId,
    linea_id: lineaId,
    telefono,
    origen: 'aviso',
    referencia: 'grupo_padres',
    contenido: texto,
    vence: new Date().toISOString(),
  });
  if (error) console.error('Grupo de padres: no se pudo dejar el resumen:', error.message);
}

async function zonaDe(empresaId: string): Promise<string> {
  const { data } = await db.from('siguelo_ajustes').select('zona_horaria').eq('empresa_id', empresaId).maybeSingle();
  return data?.zona_horaria || 'America/La_Paz';
}

// La revisión del día de una empresa. forzar = aunque no sea la hora o ya se haya hecho hoy (pruebas).
export async function revisarGruposEmpresa(empresaId: string, opciones: { forzar?: boolean } = {}): Promise<ResumenGrupo[] | null> {
  const ahora = Date.now();
  const zona = await zonaDe(empresaId);
  const hoy = fechaDe(ahora, zona);
  if (!opciones.forzar && ahora < instante(hoy, HORA_REVISION, zona)) return null;
  const { data: info } = await db.from('siguelo_club_info').select('conectado, grupos_corte, grupos_dia').eq('empresa_id', empresaId).maybeSingle();
  // Supabase da la fecha como texto (2026-12-10); se normaliza por si llega como fecha.
  const dia = info?.grupos_dia ? (typeof info.grupos_dia === 'string' ? info.grupos_dia.slice(0, 10) : new Date(info.grupos_dia).toISOString().slice(0, 10)) : null;
  if (!info?.conectado || (!opciones.forzar && dia === hoy)) return null;
  const destinos = gruposDePadres(await negociosDeEmpresa(empresaId));
  if (!destinos.length) return null;
  const cfg = await configClub(empresaId);
  if (!cfg) return null;

  // Una hora de margen: lo inscrito justo al hacer la consulta anterior no se pierde (nadie recibe nada dos veces).
  const desde = info.grupos_corte ? new Date(new Date(info.grupos_corte).getTime() - HORA).toISOString() : null;
  const respuesta = await familiasNuevas(cfg, desde);
  const guardar = (cambios: Record<string, unknown>) =>
    db.from('siguelo_club_info').update({ ...cambios, grupos_dia: hoy, actualizado_en: new Date().toISOString() }).eq('empresa_id', empresaId);
  if (!respuesta) {
    const texto =
      '👨‍👩‍👧 *Grupo de padres*: no pude ver las familias nuevas. En tu sistema del club, en Vendedores, marca «Consultas del CRM» en el vendedor del CRM (y revisa que tenga las sucursales de tus grupos).';
    await guardar({ grupos_resumen: texto });
    await avisar(empresaId, destinos[0].negocio, texto);
    return [];
  }

  const resumenes: ResumenGrupo[] = [];
  for (const d of destinos) {
    const r = await revisarGrupo(empresaId, d, respuesta.familias.filter((f) => d.sucursales.has(f.sucursal_id)));
    // Su número no está conectado: se reintenta en la próxima vuelta (sin guardar el corte, nadie se pierde).
    if (!r) {
      console.warn(`Grupo de padres: el número de "${d.negocio.nombre}" no está conectado; se reintenta en unos minutos.`);
      return null;
    }
    resumenes.push(r);
  }
  const textos = resumenes.map(textoResumen).filter(Boolean);
  await guardar({ grupos_corte: respuesta.corte, grupos_resumen: textos.join('\n\n') || 'Sin familias nuevas.' });
  for (let i = 0; i < resumenes.length; i++) {
    const t = textoResumen(resumenes[i]);
    if (t) await avisar(empresaId, destinos[i].negocio, t);
  }
  return resumenes;
}

// Una vuelta (cada pocos minutos): cada empresa con el club conectado, una vez al día desde las 18:30.
export async function revisarGruposDePadres(): Promise<void> {
  const { data } = await db.from('siguelo_club').select('empresa_id');
  for (const c of data || []) {
    await revisarGruposEmpresa(c.empresa_id).catch((err) => console.error('Grupo de padres:', (err as Error).message));
  }
}

export const REVISAR_GRUPOS_CADA_MS = 5 * MIN;
