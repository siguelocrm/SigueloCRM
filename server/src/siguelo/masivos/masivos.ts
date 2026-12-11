import type { AnyMessageContent } from '@whiskeysockets/baileys';
import { db, todas } from '../db.js';
import { MIN, enFranja, inicioDelDia, type Franja } from '../horario.js';
import { elegirVariante, normalizarTexto } from '../textos.js';
import { variablesDeLinea } from '../negocios.js';
import { obtenerSesion } from '../../whatsapp/sesiones.js';
import { marcarEnviadoPorCRM } from '../../whatsapp/mensajes-enviados-por-crm.js';
import type { FiltroMasivo, MasivoEnvioRow, MasivoRow } from '../tipos.js';
import { adaptarParaCliente } from './adaptar.js';
import { leerNivelesPendientes, nivelesPorTelefono, type Nivel } from './nivel.js';
import { conLimite, enviarConReintento, esConexionCaida, limites } from '../reintento.js';
import { jidDestino, pareceLid } from '../../whatsapp/destino.js';
import { cuentasBloqueadas } from '../agencia/bloqueo.js';

// Mensajes masivos (SígueloCRM): un mensaje a muchos contactos desde un número,
// sin apuro y con los mismos cuidados que el seguimiento para que WhatsApp no
// bloquee el número: solo dentro del horario, una pausa al azar entre envíos,
// un tope por día (contado por número, sumando todos sus masivos), primero se
// revisa que el número tenga WhatsApp, varias versiones del texto y pausa sola
// después de 3 errores seguidos. Las pantallas están en client/src/features/masivos.

export const MAX_DESTINATARIOS = 5000;
const ERRORES_PARA_PAUSAR = 3;

// ---------- A quién le llega ----------

export type Destinatario = { telefono: string; nombre: string | null; contacto_id: string | null };

// Solo números de verdad (sin grupos ni @lid). 8 dígitos (celular de Bolivia) → se agrega 591.
export function limpiarTelefono(crudo: string): string | null {
  const t = String(crudo || '').replace(/[^\d]/g, '');
  if (/^[67]\d{7}$/.test(t)) return `591${t}`;
  return /^\d{10,15}$/.test(t) ? t : null;
}

// "59170000000, Juan Pérez" o "70000000 Juan" → número y nombre.
export function leerLinea(linea: string): { telefono: string; nombre: string | null } | null {
  const m = String(linea || '').trim().match(/^([+\d][\d\s\-().]{6,})[\s,;:\t-]*(.*)$/);
  if (!m) return null;
  const telefono = limpiarTelefono(m[1]);
  return telefono ? { telefono, nombre: m[2].trim() || null } : null;
}

type ContactoCorto = { id: string; telefono: string; nombre: string | null; etapa_id: string | null };

async function contactosPorTelefono(empresaId: string, telefonos: string[]): Promise<Map<string, ContactoCorto>> {
  const mapa = new Map<string, ContactoCorto>();
  for (let i = 0; i < telefonos.length; i += 200) {
    const { data } = await db.from('contactos').select('id, telefono, nombre, etapa_id').eq('empresa_id', empresaId).in('telefono', telefonos.slice(i, i + 200));
    for (const c of data || []) mapa.set(c.telefono, c);
  }
  return mapa;
}

// Las personas de los grupos de WhatsApp elegidos (sin este número). Si el grupo da el número real de cada uno,
// ese; si solo da su ID interno de WhatsApp (LID), ese (también le llega). Los admins también.
type Participante = { id: string; phoneNumber?: string; lid?: string };
export async function miembrosDeGrupos(lineaId: string, grupos: { id: string; nombre: string }[]): Promise<{ telefono: string; nombre: string | null }[]> {
  if (!grupos.length) return [];
  const sesion = obtenerSesion(lineaId);
  if (!sesion || sesion.estado !== 'activo') throw new Error('Ese número no está conectado (revisa Conexiones): sin eso no se pueden leer las personas del grupo.');
  const sock = sesion.sock as unknown as { groupMetadata: (jid: string) => Promise<{ participants?: Participante[] }>; user?: { id?: string; lid?: string } };
  const yo = new Set([sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => String(j).split('@')[0].split(':')[0]));
  const vistos = new Map<string, { telefono: string; nombre: string | null }>();
  for (const g of grupos) {
    const meta = await conLimite(sock.groupMetadata(g.id), limites.consultaMs, 'WhatsApp no respondió quiénes están en el grupo');
    for (const p of meta?.participants || []) {
      const jid = p.phoneNumber || p.id;
      const telefono = String(jid || '').split('@')[0].split(':')[0];
      if (!/^\d{8,15}$/.test(telefono) || yo.has(telefono) || (p.lid && yo.has(String(p.lid).split('@')[0].split(':')[0]))) continue;
      if (!vistos.has(telefono)) vistos.set(telefono, { telefono, nombre: null });
    }
  }
  return [...vistos.values()];
}

export async function armarDestinatarios(empresaId: string, lineaId: string, filtro: FiltroMasivo): Promise<Destinatario[]> {
  // 1. De dónde salen los números.
  let base: { telefono: string; nombre: string | null }[] = [];
  if (filtro.origen === 'grupos') {
    // Solo grupos de WhatsApp (van al final).
  } else if (filtro.origen === 'miembros') {
    base = await miembrosDeGrupos(lineaId, filtro.grupos || []);
  } else if (filtro.origen === 'lista') {
    base = (filtro.lista || []).map(leerLinea).filter((x): x is { telefono: string; nombre: string | null } => !!x);
  } else if (filtro.origen === 'chats') {
    const chats = await todas((d, h) => db.from('conversaciones').select('contacto_telefono, contacto_nombre').eq('linea_id', lineaId).order('creado_en').order('id').range(d, h));
    base = chats.map((c) => ({ telefono: c.contacto_telefono, nombre: c.contacto_nombre }));
  } else {
    const cs = await todas((d, h) => db.from('contactos').select('telefono, nombre').eq('empresa_id', empresaId).order('creado_en').order('id').range(d, h));
    base = cs.map((c) => ({ telefono: c.telefono, nombre: c.nombre }));
  }
  // Sin repetidos y solo números de verdad.
  const unicos = new Map<string, { telefono: string; nombre: string | null }>();
  for (const b of base) {
    const t = filtro.origen === 'lista' ? b.telefono : /^\d{10,15}$/.test(b.telefono) ? b.telefono : null;
    if (t && !unicos.has(t)) unicos.set(t, { telefono: t, nombre: b.nombre });
  }
  const contactos = await contactosPorTelefono(empresaId, [...unicos.keys()]);

  // 2. Filtros (etapas, etiquetas, sin "perdidos").
  const etapas = new Set(filtro.etapas || []);
  const sinEtapas = new Set(filtro.excluir_etapas || []);
  const conEtiquetas = async (ids: string[]) => {
    const filas = await todas((d, h) => db.from('contacto_etiquetas').select('contacto_id').in('etiqueta_id', ids).order('contacto_id').order('etiqueta_id').range(d, h));
    return new Set(filas.map((f) => f.contacto_id));
  };
  const conEtiqueta = filtro.etiquetas?.length ? await conEtiquetas(filtro.etiquetas) : null;
  const excluidosPorEtiqueta = filtro.excluir_etiquetas?.length ? await conEtiquetas(filtro.excluir_etiquetas) : null;
  // Qué tan interesados están: con "los que tienen chat con este número", lo de ese chat; si no, lo de
  // todos sus chats. Los que tienen chat sin leer todavía quedan afuera; sin ningún chat: "nada".
  const niveles = new Set(filtro.niveles || []);
  const deNivel = niveles.size ? await nivelesPorTelefono(empresaId, filtro.origen === 'chats' ? lineaId : null) : null;
  const nivelDe = (tel: string): Nivel | null => (deNivel ? deNivel.niveles.get(tel) ?? (deNivel.conChat.has(tel) ? null : 'nada') : null);
  let perdidas = new Set<string>();
  if (filtro.sin_perdidos !== false) {
    const { data } = await db.from('etapas_venta').select('id').eq('empresa_id', empresaId).eq('tipo', 'perdida');
    perdidas = new Set((data || []).map((e) => e.id));
  }
  // Solo los que mostraron interés: lo que anotó la IA al leer su chat (con palabras, los que coinciden).
  let conInteres: Set<string> | null = null;
  if (filtro.con_interes || filtro.intereses?.length) {
    const palabras = (filtro.intereses || []).map(normalizarTexto).filter(Boolean);
    const filas = await todas((d, h) => db.from('siguelo_ia_lecturas').select('contacto_id, interes').eq('empresa_id', empresaId).order('conversacion_id').range(d, h));
    conInteres = new Set(
      filas
        .filter((f) => f.contacto_id && f.interes?.trim() && (!palabras.length || palabras.some((p) => normalizarTexto(f.interes).includes(p))))
        .map((f) => f.contacto_id!),
    );
  }
  const salida: Destinatario[] = [];
  for (const u of unicos.values()) {
    const c = contactos.get(u.telefono);
    if (etapas.size && (!c?.etapa_id || !etapas.has(c.etapa_id))) continue;
    if (conEtiqueta && (!c || !conEtiqueta.has(c.id))) continue;
    if (c?.etapa_id && sinEtapas.has(c.etapa_id)) continue;
    if (c && excluidosPorEtiqueta?.has(c.id)) continue;
    if (deNivel) {
      const n = nivelDe(u.telefono);
      if (!n || !niveles.has(n)) continue;
    }
    if (conInteres && (!c || !conInteres.has(c.id))) continue;
    if (c?.etapa_id && perdidas.has(c.etapa_id)) continue;
    salida.push({ telefono: u.telefono, nombre: (filtro.origen === 'lista' && u.nombre) || c?.nombre || u.nombre || null, contacto_id: c?.id ?? null });
  }
  // Grupos de WhatsApp elegidos (se les publica el mensaje tal cual). Con "miembros" no: les llega a cada persona.
  for (const g of filtro.origen === 'miembros' ? [] : filtro.grupos || []) {
    if (/^[\d-]+@g\.us$/.test(g.id) && !salida.some((s) => s.telefono === g.id)) salida.push({ telefono: g.id, nombre: `Grupo: ${g.nombre}`, contacto_id: null });
  }
  return salida;
}

export const esGrupo = (telefono: string) => telefono.endsWith('@g.us');

// Los intereses que más anotó la IA (para elegir a quiénes les llega).
export async function interesesComunes(empresaId: string): Promise<{ texto: string; n: number }[]> {
  const filas = await todas((d, h) => db.from('siguelo_ia_lecturas').select('interes').eq('empresa_id', empresaId).order('conversacion_id').range(d, h));
  const cuenta = new Map<string, { texto: string; n: number }>();
  for (const f of filas) {
    for (const parte of String(f.interes || '').split(/[,;/]| y /)) {
      const texto = parte.trim();
      const k = normalizarTexto(texto);
      if (k.length < 3) continue;
      const actual = cuenta.get(k) ?? { texto, n: 0 };
      actual.n++;
      cuenta.set(k, actual);
    }
  }
  return [...cuenta.values()].sort((a, b) => b.n - a.n).slice(0, 15);
}

// ---------- El envío ----------

// Cada masivo lleva su propio ritmo (su pausa al azar), así varios masivos del mismo número avanzan a
// la vez (por ejemplo, uno a las personas y otro a los grupos). Para cuidar el número, entre dos
// mensajes masivos del mismo número siempre pasan al menos unos segundos: nunca salen juntos.
type Ritmo = { proximo: number; erroresSeguidos: number };
const ritmos = new Map<string, Ritmo>(); // por masivo
const ultimoDeLinea = new Map<string, number>(); // último mensaje masivo de cada número
export const ritmoMasivos = { separacionMs: 15_000 };
const azar = (m: Pick<MasivoRow, 'pausa_min_seg' | 'pausa_max_seg'>) => {
  const min = Math.min(m.pausa_min_seg, m.pausa_max_seg);
  const max = Math.max(m.pausa_min_seg, m.pausa_max_seg);
  return (min + Math.random() * (max - min)) * 1000;
};
const franjaDe = (m: MasivoRow): Franja => ({ zona: m.zona_horaria, desde: m.hora_inicio, hasta: m.hora_fin });

// El mensaje de WhatsApp: texto, imagen con leyenda o PDF con leyenda.
export function contenidoMasivo(m: Pick<MasivoRow, 'media_tipo' | 'media_url' | 'media_nombre'>, texto: string): AnyMessageContent {
  if (m.media_tipo === 'imagen' && m.media_url) return { image: { url: m.media_url }, caption: texto || undefined };
  if (m.media_tipo === 'pdf' && m.media_url) return { document: { url: m.media_url }, mimetype: 'application/pdf', fileName: m.media_nombre || 'documento.pdf', caption: texto || undefined };
  return { text: texto };
}

// ¿Ese número tiene WhatsApp? (si la línea no lo puede revisar, se asume que sí)
export async function tieneWhatsapp(sock: unknown, telefono: string): Promise<boolean> {
  const s = sock as { onWhatsApp?: (...jids: string[]) => Promise<{ exists: unknown }[] | undefined> };
  if (typeof s.onWhatsApp !== 'function') return true;
  // Un ID interno de WhatsApp (LID) no es un teléfono: no se pregunta (diría que "no tiene WhatsApp"). Se manda a ese ID.
  if (pareceLid(telefono.replace(/\D/g, ''))) return true;
  try {
    const r = await conLimite(s.onWhatsApp(`${telefono}@s.whatsapp.net`), limites.consultaMs, 'WhatsApp no respondió si el número existe');
    if (!Array.isArray(r)) return true;
    return r.length > 0 && !!r[0].exists;
  } catch {
    return true;
  }
}

export async function asegurarContacto(empresaId: string, d: Pick<MasivoEnvioRow, 'contacto_id' | 'telefono' | 'nombre'>): Promise<string | null> {
  if (d.contacto_id) return d.contacto_id;
  const { data: existe } = await db.from('contactos').select('id, nombre').eq('empresa_id', empresaId).eq('telefono', d.telefono).maybeSingle();
  if (existe) {
    if (!existe.nombre && d.nombre) await db.from('contactos').update({ nombre: d.nombre }).eq('id', existe.id);
    return existe.id;
  }
  const { data: nuevo } = await db.from('contactos').insert({ empresa_id: empresaId, telefono: d.telefono, nombre: d.nombre }).select('id').single();
  return nuevo?.id ?? null;
}

// El chat de ese número en esa línea (el abierto, o se reabre el último, o uno nuevo).
export async function chatDe(lineaId: string, telefono: string, nombre: string | null): Promise<string | null> {
  const { data: previos } = await db
    .from('conversaciones')
    .select('id, estado')
    .eq('linea_id', lineaId)
    .eq('contacto_telefono', telefono)
    .order('ultima_actividad', { ascending: false })
    .limit(5);
  const abierto = (previos || []).find((c) => c.estado === 'abierto');
  const ahora = new Date().toISOString();
  if (abierto) {
    await db.from('conversaciones').update({ ultima_actividad: ahora }).eq('id', abierto.id);
    return abierto.id;
  }
  if (previos?.length) {
    await db.from('conversaciones').update({ estado: 'abierto', ultima_actividad: ahora }).eq('id', previos[0].id);
    return previos[0].id;
  }
  const { data } = await db.from('conversaciones').insert({ linea_id: lineaId, contacto_telefono: telefono, contacto_nombre: nombre, estado: 'abierto', ultima_actividad: ahora }).select('id').single();
  return data?.id ?? null;
}

// Cuántos salieron hoy desde este número, sumando todos sus masivos. Los mensajes a personas y las
// publicaciones en grupos se cuentan aparte: un masivo a grupos no le quita cupo al de personas.
async function enviadosHoy(m: MasivoRow, ahora: number, aGrupos: boolean): Promise<number> {
  const desde = new Date(inicioDelDia(ahora, { ...franjaDe(m), desde: '00:00' })).toISOString();
  const { data: suyos } = await db.from('siguelo_masivos').select('id').eq('linea_id', m.linea_id).gte('actualizado_en', new Date(ahora - 3 * 24 * 60 * MIN).toISOString());
  const ids = [...new Set([m.id, ...(suyos || []).map((x) => x.id)])];
  const contar = () => db.from('siguelo_masivo_envios').select('id', { count: 'exact', head: true }).in('masivo_id', ids).eq('estado', 'enviado').gte('enviado_en', desde);
  const [{ count: todos }, { count: grupos }] = await Promise.all([contar(), contar().like('telefono', '%@g.us')]);
  return aGrupos ? (grupos ?? 0) : (todos ?? 0) - (grupos ?? 0);
}

async function actualizarMasivo(m: MasivoRow, cambios: Partial<MasivoRow>): Promise<void> {
  Object.assign(m, cambios);
  await db.from('siguelo_masivos').update({ ...cambios, actualizado_en: new Date().toISOString() }).eq('id', m.id);
}

async function cerrarEnvio(e: MasivoEnvioRow, cambios: Partial<MasivoEnvioRow>): Promise<void> {
  await db.from('siguelo_masivo_envios').update(cambios).eq('id', e.id);
}

// Un envío de un masivo (cada masivo a su ritmo; entre dos mensajes del mismo número, una separación).
async function enviarUno(m: MasivoRow, ahora: number): Promise<void> {
  const est = ritmos.get(m.id) ?? { proximo: ahora + 5_000 + Math.random() * 10_000, erroresSeguidos: 0 };
  ritmos.set(m.id, est);
  if (ahora < est.proximo) return;
  if (ahora < (ultimoDeLinea.get(m.linea_id) ?? 0) + ritmoMasivos.separacionMs) return;

  if (!enFranja(ahora, franjaDe(m))) {
    if (m.motivo !== 'fuera') await actualizarMasivo(m, { motivo: 'fuera' });
    return;
  }
  const sesion = obtenerSesion(m.linea_id);
  if (!sesion || sesion.estado !== 'activo') {
    if (m.motivo !== 'desconectado') await actualizarMasivo(m, { motivo: 'desconectado' });
    return;
  }
  const { data: siguiente } = await db.from('siguelo_masivo_envios').select('*').eq('masivo_id', m.id).eq('estado', 'pendiente').order('orden').limit(1).maybeSingle();
  if (!siguiente) {
    const { count } = await db.from('siguelo_masivo_envios').select('id', { count: 'exact', head: true }).eq('masivo_id', m.id).eq('estado', 'enviando');
    if (!count) await actualizarMasivo(m, { estado: 'terminado', motivo: null, terminado_en: new Date().toISOString() });
    return;
  }
  if ((await enviadosHoy(m, ahora, esGrupo(siguiente.telefono))) >= m.maximo_diario) {
    if (m.motivo !== 'tope') await actualizarMasivo(m, { motivo: 'tope' });
    return;
  }
  // Lo reclama: si otra vuelta ya lo tomó, no hace nada.
  const { data: reclamado } = await db.from('siguelo_masivo_envios').update({ estado: 'enviando' }).eq('id', siguiente.id).eq('estado', 'pendiente').select('id');
  if (!reclamado?.length) return;
  ultimoDeLinea.set(m.linea_id, Date.now());
  if (m.estado !== 'enviando' || m.motivo) await actualizarMasivo(m, { estado: 'enviando', motivo: null });

  // Un grupo de WhatsApp: se publica tal cual (sin {nombre}, sin adaptar, sin crear contacto ni chat).
  const grupo = esGrupo(siguiente.telefono);
  if (!grupo && !(await tieneWhatsapp(sesion.sock, siguiente.telefono))) {
    await cerrarEnvio(siguiente, { estado: 'error', motivo: 'Ese número no tiene WhatsApp' });
    await actualizarMasivo(m, { errores: m.errores + 1 });
    est.proximo = Date.now() + 3_000 + Math.random() * 4_000;
    return;
  }

  const variables = await variablesDeLinea(m.linea_id);
  const elegido = elegirVariante(m.textos, grupo ? null : siguiente.nombre, null, variables);
  if (!elegido.texto && !m.media_url) {
    const motivo = elegido.faltan.length ? `Falta completar ${elegido.faltan.join(', ')} en la ficha del negocio` : 'El mensaje no tiene texto';
    await cerrarEnvio(siguiente, { estado: 'error', motivo });
    await actualizarMasivo(m, { errores: m.errores + 1 });
    return;
  }

  try {
    const contactoId = grupo ? null : await asegurarContacto(m.empresa_id, siguiente);
    const chatId = grupo ? null : await chatDe(m.linea_id, siguiente.telefono, siguiente.nombre);
    // "Que la IA adapte el mensaje": fiel al original, con lo que este cliente ya contó (si falla, va el original).
    if (m.adaptar && !grupo && elegido.texto) elegido.texto = await adaptarParaCliente(m.empresa_id, contactoId, chatId, siguiente.nombre, elegido.texto).catch(() => elegido.texto);
    const jid = grupo ? siguiente.telefono : await jidDestino(sesion.sock, siguiente.telefono);
    const resultado = await enviarConReintento(m.linea_id, sesion.sock, jid, contenidoMasivo(m, elegido.texto));
    const whatsappId = resultado?.key?.id || null;
    if (whatsappId) marcarEnviadoPorCRM(whatsappId);
    const { data: mensaje } = chatId
      ? await db
          .from('mensajes')
          .insert({
            conversacion_id: chatId,
            remitente: 'agente',
            agente_id: null,
            tipo: m.media_url && m.media_tipo ? m.media_tipo : 'texto',
            // Igual que el resto del CRM: en un PDF, "contenido" es el nombre del archivo.
            contenido: m.media_tipo === 'pdf' && m.media_url ? m.media_nombre || 'documento.pdf' : elegido.texto,
            media_url: m.media_url && m.media_tipo ? m.media_url : null,
            whatsapp_id: whatsappId,
          })
          .select('id')
          .single()
      : { data: null };
    await cerrarEnvio(siguiente, { estado: 'enviado', contacto_id: contactoId, texto: elegido.texto, mensaje_id: mensaje?.id ?? null, whatsapp_id: whatsappId, enviado_en: new Date().toISOString(), motivo: null });
    await actualizarMasivo(m, { enviados: m.enviados + 1 });
    console.log(`📣 Masivo "${m.nombre}": enviado a +${siguiente.telefono}`);
    est.erroresSeguidos = 0;
  } catch (err) {
    // Conexión caída: ese envío vuelve a la fila (no se pierde ni cuenta para pausar el masivo).
    if (esConexionCaida(err)) {
      await db.from('siguelo_masivo_envios').update({ estado: 'pendiente' }).eq('id', siguiente.id).eq('estado', 'enviando');
      est.proximo = Date.now() + 60_000;
      return;
    }
    const motivo = (err as Error).message.slice(0, 200);
    await cerrarEnvio(siguiente, { estado: 'error', motivo });
    await actualizarMasivo(m, { errores: m.errores + 1 });
    console.error(`📣 Masivo "${m.nombre}": no se pudo enviar a +${siguiente.telefono}: ${motivo}`);
    if (++est.erroresSeguidos >= ERRORES_PARA_PAUSAR) {
      est.erroresSeguidos = 0;
      // Con el error exacto (y qué hacer), para que no haya que buscarlo.
      const limitado = /rate|overlimit|429|too many|spam|ban|restrict/i.test(motivo);
      const sesionCerrada = /logged out|401|unauthori|conflict|replaced/i.test(motivo);
      const consejo = limitado
        ? 'WhatsApp está limitando los envíos de este número: espera unas horas antes de reanudar y baja el máximo por día.'
        : sesionCerrada
          ? 'Se cerró la sesión de WhatsApp de este número: vuelve a conectarlo en Conexiones (QR) y pulsa "Reanudar".'
          : 'Revisa el número en Conexiones y pulsa "Reanudar".';
      await actualizarMasivo(m, { estado: 'pausado', motivo: `Se pausó solo: ${ERRORES_PARA_PAUSAR} errores de envío seguidos (el último: "${motivo.slice(0, 120)}"). ${consejo}` });
    }
  }
  est.proximo = Date.now() + azar(m);
}

// Para empezar (o seguir) un envío al momento, sin esperar la vuelta de cada minuto.
let despertar: () => void = () => undefined;
export const alDespertarMasivos = (fn: () => void) => {
  despertar = fn;
};
export const despertarMasivos = () => setTimeout(() => despertar(), 500);

// Una vuelta. Devuelve true si hay envíos en marcha (entonces la próxima vuelta es en 5 s).
export async function procesarMasivos(): Promise<boolean> {
  const ahora = Date.now();
  const { data, error } = await db
    .from('siguelo_masivos')
    .select('*')
    .in('estado', ['programado', 'enviando'])
    .lte('inicia_en', new Date(ahora).toISOString())
    .order('creado_en')
    .limit(100);
  if (error || !data?.length) return false;
  const bloqueadas = await cuentasBloqueadas();
  // Varios masivos del mismo número avanzan a la vez: primero el que lleva más tiempo esperando su turno.
  const turno = (m: MasivoRow) => ritmos.get(m.id)?.proximo ?? 0;
  for (const m of [...data].sort((a, b) => turno(a) - turno(b))) {
    if (bloqueadas.has(m.empresa_id)) continue; // cuenta en pausa o vencida: el envío espera
    // Programado sin lista todavía: se arma ahora, con todos los que correspondan en este momento.
    if (m.armado_en === null && !(await armar(m))) continue;
    await enviarUno(m, ahora);
  }
  return true;
}

// Arma la lista de destinatarios de un masivo al empezar. Devuelve false si no queda nada que enviar.
export async function armar(m: MasivoRow): Promise<boolean> {
  // Lo marca primero: si otra vuelta ya lo estaba armando, no se arma dos veces.
  const ahoraIso = new Date().toISOString();
  const { data: tomado } = await db.from('siguelo_masivos').update({ armado_en: ahoraIso }).eq('id', m.id).is('armado_en', null).select('id');
  if (!tomado?.length) return false;
  m.armado_en = ahoraIso;
  let destinatarios: Destinatario[];
  try {
    // Filtra por qué tan interesados están: primero se leen los chats que escribieron desde que lo programaste.
    if (m.filtro.niveles?.length) await leerNivelesPendientes(m.empresa_id, m.filtro.origen === 'chats' ? m.linea_id : null);
    destinatarios = await armarDestinatarios(m.empresa_id, m.linea_id, m.filtro);
  } catch (err) {
    await actualizarMasivo(m, { armado_en: null, motivo: `No se pudo armar la lista: ${(err as Error).message}` });
    return false;
  }
  destinatarios = destinatarios.slice(0, MAX_DESTINATARIOS);
  if (!destinatarios.length) {
    await actualizarMasivo(m, { estado: 'terminado', total: 0, motivo: 'Al empezar no había nadie que cumpliera los filtros.', terminado_en: ahoraIso });
    return false;
  }
  const mezclados = [...destinatarios].sort(() => Math.random() - 0.5);
  for (let i = 0; i < mezclados.length; i += 500) {
    await db.from('siguelo_masivo_envios').insert(
      mezclados.slice(i, i + 500).map((d, k) => ({ masivo_id: m.id, empresa_id: m.empresa_id, contacto_id: d.contacto_id, telefono: d.telefono, nombre: d.nombre, orden: i + k })),
      { defaultToNull: false },
    );
  }
  await actualizarMasivo(m, { total: mezclados.length, estado: 'enviando', motivo: null });
  console.log(`📣 Masivo "${m.nombre}": lista armada al empezar (${mezclados.length}).`);
  return true;
}

// Al arrancar: lo que quedó "enviando" por un reinicio a mitad de camino vuelve a la fila.
export async function reanudarAlArrancar(): Promise<void> {
  await db.from('siguelo_masivo_envios').update({ estado: 'pendiente' }).eq('estado', 'enviando');
}

// Para las pruebas.
export const _reiniciarRitmo = () => {
  ritmos.clear();
  ultimoDeLinea.clear();
};
