import { Router, type Request, type Response } from 'express';
import { requiereRol } from '../../middleware/autenticacion.js';
import { db } from '../db.js';
import { elegirVariante } from '../textos.js';
import { variablesDeLinea } from '../negocios.js';
import { accesoDe, veLinea } from '../usuarios/accesos.js';
import { obtenerSesion } from '../../whatsapp/sesiones.js';
import { marcarEnviadoPorCRM } from '../../whatsapp/mensajes-enviados-por-crm.js';
import type { FiltroMasivo, MasivoRow } from '../tipos.js';
import { conTarjetaDeGrupo } from '../linkDeGrupo.js';
import { jidDestino } from '../../whatsapp/destino.js';
import { esNivel, leerNiveles, sinRevisar } from './nivel.js';
import { MAX_DESTINATARIOS, armarDestinatarios, contenidoMasivo, despertarMasivos, interesesComunes, limpiarTelefono } from './masivos.js';
// Máximo por día de un masivo (por número): hasta 2000 (sección 60 de siguelo.sql).
const MAXIMO_DIARIO_TOPE = 2000;

// Las acciones también las usa la conexión con Claude (siguelo/claude/mcp.ts), con el mismo usuario.
export type Manejador = (req: Request, res: Response) => Promise<unknown>;

// Mensajes masivos: contar a quiénes les llega, crear, pausar, reanudar,
// cancelar y mandarte una prueba. Solo dueños y gerentes, y solo desde
// números a los que tienen acceso.

export const masivosRouter = Router();
const soloAdmin = requiereRol('supervisor', 'dueno');

const hhmm = (v: unknown, defecto: string) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : defecto);
const entero = (v: unknown, min: number, max: number, defecto: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : defecto;
};

function leerFiltro(f: unknown): FiltroMasivo {
  const o = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
  const lista = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, MAX_DESTINATARIOS * 2) : []);
  const grupos = Array.isArray(o.grupos)
    ? o.grupos
        .filter((g): g is { id: string; nombre?: string } => !!g && typeof g === 'object' && typeof (g as { id?: unknown }).id === 'string' && /^[\d-]+@g\.us$/.test((g as { id: string }).id))
        .slice(0, 50)
        .map((g) => ({ id: g.id, nombre: String(g.nombre ?? '').slice(0, 100) }))
    : [];
  return {
    origen: o.origen === 'todos' || o.origen === 'lista' || o.origen === 'grupos' || o.origen === 'miembros' ? o.origen : 'chats',
    etapas: lista(o.etapas),
    etiquetas: lista(o.etiquetas),
    excluir_etapas: lista(o.excluir_etapas),
    excluir_etiquetas: lista(o.excluir_etiquetas),
    niveles: [...new Set(lista(o.niveles).filter(esNivel))],
    sin_perdidos: o.sin_perdidos !== false,
    lista: o.origen === 'lista' ? lista(o.lista) : [],
    con_interes: o.con_interes === true,
    intereses: lista(o.intereses).slice(0, 20).map((x) => x.slice(0, 60)),
    grupos,
  };
}

// ¿Puede usar ese número? Devuelve la empresa o responde el error.
async function numeroPermitido(req: Request, res: Response, lineaId: unknown): Promise<string | null> {
  if (typeof lineaId !== 'string' || !lineaId) {
    res.status(400).json({ error: 'Elige desde qué número se envía.' });
    return null;
  }
  const yo = await accesoDe(req.usuarioAutenticado!.id);
  const { data: linea } = await db.from('lineas_whatsapp').select('id, empresa_id').eq('id', lineaId).maybeSingle();
  if (!yo || !linea || linea.empresa_id !== yo.empresa_id || !veLinea(yo, lineaId)) {
    res.status(403).json({ error: 'No tienes acceso a ese número.' });
    return null;
  }
  return linea.empresa_id;
}

const textosValidos = (v: unknown) => (Array.isArray(v) ? v.map((t) => String(t ?? '').trim()).filter(Boolean).slice(0, 10).map((t) => t.slice(0, 4000)) : []);

function mediaValida(b: Record<string, unknown>): Pick<MasivoRow, 'media_tipo' | 'media_url' | 'media_nombre'> {
  const tipo = b.media_tipo === 'imagen' || b.media_tipo === 'pdf' ? b.media_tipo : null;
  const url = typeof b.media_url === 'string' && /^https:\/\//.test(b.media_url) ? b.media_url : null;
  return tipo && url ? { media_tipo: tipo, media_url: url, media_nombre: typeof b.media_nombre === 'string' ? b.media_nombre.slice(0, 120) : null } : { media_tipo: null, media_url: null, media_nombre: null };
}

export const manejarContar: Manejador = async (req, res) => {
  const empresaId = await numeroPermitido(req, res, req.body?.linea_id);
  if (!empresaId) return;
  try {
    const filtro = leerFiltro(req.body?.filtro);
    const [lista, intereses, faltan] = await Promise.all([
      armarDestinatarios(empresaId, req.body.linea_id, filtro),
      interesesComunes(empresaId).catch(() => []),
      // Filtrando por qué tan interesados están: cuántos chats falta que lea la IA.
      filtro.niveles?.length ? sinRevisar(empresaId, filtro.origen === 'chats' ? req.body.linea_id : null) : Promise.resolve(0),
    ]);
    res.json({ ok: true, total: lista.length, maximo: MAX_DESTINATARIOS, ejemplos: lista.slice(0, 8).map((d) => d.nombre || `+${d.telefono}`), intereses, sin_revisar: faltan });
  } catch (err) {
    res.status(500).json({ error: `No se pudo contar: ${(err as Error).message}. ¿Pegaste la última versión de database/siguelo.sql?` });
  }
};

// La IA lee una tanda de chats para saber qué tan interesado está cada uno (el navegador lo pide
// varias veces hasta que no falte ninguno).
export const manejarLeerNiveles: Manejador = async (req, res) => {
  const empresaId = await numeroPermitido(req, res, req.body?.linea_id);
  if (!empresaId) return;
  try {
    const r = await leerNiveles(empresaId, req.body?.origen === 'chats' ? req.body.linea_id : null);
    res.json({ ok: true, ...r });
  } catch (err) {
    res.status(500).json({ error: `No se pudieron leer los chats: ${(err as Error).message}. ¿Pegaste la sección 54 de database/siguelo.sql?` });
  }
};

export const manejarCrear: Manejador = async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const empresaId = await numeroPermitido(req, res, b.linea_id);
  if (!empresaId) return;
  const lineaId = b.linea_id as string;
  const nombre = String(b.nombre ?? '').trim().slice(0, 120);
  const textos = textosValidos(b.textos);
  const media = mediaValida(b);
  if (!nombre) return res.status(400).json({ error: 'Ponle un nombre al envío.' });
  if (!textos.length && !media.media_url) return res.status(400).json({ error: 'Escribe el mensaje.' });
  const filtro = leerFiltro(b.filtro);
  const inicia = typeof b.inicia_en === 'string' && !Number.isNaN(Date.parse(b.inicia_en)) ? new Date(b.inicia_en) : new Date();
  const desde = hhmm(b.hora_inicio, '08:00');
  const hasta = hhmm(b.hora_fin, '20:00');
  if (desde >= hasta) return res.status(400).json({ error: 'El horario no es válido: la hora de inicio tiene que ser antes que la de fin.' });
  const pausaMin = entero(b.pausa_min_seg, 20, 3600, 40);
  const pausaMax = Math.max(pausaMin, entero(b.pausa_max_seg, 20, 3600, 120));

  let destinatarios;
  try {
    destinatarios = await armarDestinatarios(empresaId, lineaId, filtro);
  } catch (err) {
    return res.status(500).json({ error: `No se pudo armar la lista: ${(err as Error).message}. ¿Pegaste la última versión de database/siguelo.sql?` });
  }
  // Una lista pegada queda fija; con filtros, la lista se arma al empezar (con todos los que
  // correspondan en ese momento), así un masivo programado para el viernes incluye a los de esta semana.
  const alEmpezar = filtro.origen !== 'lista';
  const enElFuturo = inicia.getTime() > Date.now() + 60_000;
  if (!destinatarios.length && !(alEmpezar && enElFuturo)) return res.status(400).json({ error: 'Con esos filtros no le llega a nadie.' });
  if (destinatarios.length > MAX_DESTINATARIOS) return res.status(400).json({ error: `Son ${destinatarios.length} personas: el máximo por envío es ${MAX_DESTINATARIOS}. Divide la lista en varios envíos.` });

  const { data: aj } = await db.from('siguelo_ajustes').select('zona_horaria').eq('empresa_id', empresaId).maybeSingle();
  const fila = {
    empresa_id: empresaId,
    nombre,
    linea_id: lineaId,
    textos,
    ...media,
    filtro: filtro.origen === 'lista' ? { ...filtro, lista: [] } : filtro,
    // Desde Claude se crea en pausa: empieza cuando confirmas (cambiar_masivo "empezar" o "Reanudar" en Masivos).
    estado: b.en_pausa === true ? ('pausado' as const) : ('programado' as const),
    ...(b.en_pausa === true ? { motivo: 'Creado desde Claude: espera tu confirmación para empezar.' } : {}),
    inicia_en: inicia.toISOString(),
    zona_horaria: aj?.zona_horaria || 'America/La_Paz',
    hora_inicio: desde,
    hora_fin: hasta,
    pausa_min_seg: pausaMin,
    pausa_max_seg: pausaMax,
    maximo_diario: entero(b.maximo_diario, 1, MAXIMO_DIARIO_TOPE, 150),
    // Con filtros es lo que daría hoy: al empezar se cuenta de nuevo.
    total: destinatarios.length,
    creado_por: req.usuarioAutenticado!.id,
  };
  let insertado = await db
    .from('siguelo_masivos')
    .insert({ ...fila, armado_en: alEmpezar ? null : new Date().toISOString(), adaptar: b.adaptar === true })
    .select('id')
    .single();
  // Sin la sección 40 de siguelo.sql (armado_en, adaptar): se guarda como antes, con la lista de hoy.
  const sinSeccion40 = !!insertado.error && /armado_en|adaptar/.test(insertado.error.message);
  if (sinSeccion40) insertado = await db.from('siguelo_masivos').insert(fila).select('id').single();
  const { data: masivo, error } = insertado;
  if (error || !masivo) return res.status(500).json({ error: `No se pudo guardar: ${error?.message}. ¿Pegaste la última versión de database/siguelo.sql?` });
  if (alEmpezar && !sinSeccion40) {
    despertarMasivos();
    return res.json({ ok: true, id: masivo.id, total: destinatarios.length, alEmpezar: true });
  }
  // El orden se mezcla al azar: así no les llega a todos en el orden de la lista.
  const mezclados = [...destinatarios].sort(() => Math.random() - 0.5);
  for (let i = 0; i < mezclados.length; i += 500) {
    const { error: e } = await db.from('siguelo_masivo_envios').insert(
      mezclados.slice(i, i + 500).map((d, k) => ({ masivo_id: masivo.id, empresa_id: empresaId, contacto_id: d.contacto_id, telefono: d.telefono, nombre: d.nombre, orden: i + k })),
    );
    if (e) {
      await db.from('siguelo_masivos').delete().eq('id', masivo.id);
      return res.status(500).json({ error: `No se pudo guardar la lista: ${e.message}` });
    }
  }
  despertarMasivos();
  res.json({ ok: true, id: masivo.id, total: destinatarios.length });
};

export const manejarAccion: Manejador = async (req, res) => {
  const { data: m } = await db.from('siguelo_masivos').select('*').eq('id', req.params.id).maybeSingle();
  if (!m) return res.status(404).json({ error: 'Ese envío ya no existe.' });
  if (!(await numeroPermitido(req, res, m.linea_id))) return;
  const accion = req.body?.accion;
  const ahora = new Date().toISOString();
  if (accion === 'pausar') {
    if (!['programado', 'enviando'].includes(m.estado)) return res.status(400).json({ error: 'Ese envío no está en marcha.' });
    await db.from('siguelo_masivos').update({ estado: 'pausado', motivo: null, actualizado_en: ahora }).eq('id', m.id);
  } else if (accion === 'reanudar') {
    if (m.estado !== 'pausado') return res.status(400).json({ error: 'Ese envío no está en pausa.' });
    await db.from('siguelo_masivos').update({ estado: 'enviando', motivo: null, actualizado_en: ahora }).eq('id', m.id);
  } else if (accion === 'cancelar') {
    if (['terminado', 'cancelado'].includes(m.estado)) return res.status(400).json({ error: 'Ese envío ya terminó.' });
    await db.from('siguelo_masivo_envios').update({ estado: 'cancelado', motivo: 'Cancelaste el envío' }).eq('masivo_id', m.id).eq('estado', 'pendiente');
    await db.from('siguelo_masivos').update({ estado: 'cancelado', motivo: null, terminado_en: ahora, actualizado_en: ahora }).eq('id', m.id);
  } else if (accion === 'editar') {
    // Cambiar un envío en marcha (SígueloCRM): el servidor relee el envío antes de cada mensaje, así que
    // los cambios valen desde el próximo. Lo que ya salió no se toca; a quiénes y el número, tampoco.
    if (!['programado', 'enviando', 'pausado'].includes(m.estado)) return res.status(400).json({ error: 'Ese envío ya terminó: no se puede cambiar.' });
    const c = (req.body?.cambios ?? {}) as Record<string, unknown>;
    const cambios: Partial<MasivoRow> = { actualizado_en: ahora };
    // La imagen o el PDF: cambiarlo, quitarlo (media_tipo null) o dejarlo como estaba (sin "media_tipo").
    const conMedia = c.media_tipo !== undefined ? mediaValida(c) : { media_tipo: m.media_tipo, media_url: m.media_url, media_nombre: m.media_nombre };
    if (c.media_tipo !== undefined) Object.assign(cambios, conMedia);
    if (c.nombre !== undefined) {
      const nombre = String(c.nombre ?? '').trim().slice(0, 120);
      if (!nombre) return res.status(400).json({ error: 'Ponle un nombre al envío.' });
      cambios.nombre = nombre;
    }
    if (c.textos !== undefined) {
      const textos = textosValidos(c.textos);
      if (!textos.length && !conMedia.media_url) return res.status(400).json({ error: 'Escribe el mensaje.' });
      cambios.textos = textos;
    } else if (!m.textos.some((t) => t.trim()) && !conMedia.media_url) return res.status(400).json({ error: 'Escribe el mensaje.' });
    const desde = c.hora_inicio !== undefined ? hhmm(c.hora_inicio, m.hora_inicio) : m.hora_inicio;
    const hasta = c.hora_fin !== undefined ? hhmm(c.hora_fin, m.hora_fin) : m.hora_fin;
    if (desde >= hasta) return res.status(400).json({ error: 'El horario no es válido: la hora de inicio tiene que ser antes que la de fin.' });
    cambios.hora_inicio = desde;
    cambios.hora_fin = hasta;
    const pausaMin = c.pausa_min_seg !== undefined ? entero(c.pausa_min_seg, 20, 3600, m.pausa_min_seg) : m.pausa_min_seg;
    cambios.pausa_min_seg = pausaMin;
    cambios.pausa_max_seg = Math.max(pausaMin, c.pausa_max_seg !== undefined ? entero(c.pausa_max_seg, 20, 3600, m.pausa_max_seg) : m.pausa_max_seg);
    if (c.maximo_diario !== undefined) cambios.maximo_diario = entero(c.maximo_diario, 1, MAXIMO_DIARIO_TOPE, m.maximo_diario);
    if (c.adaptar !== undefined) cambios.adaptar = c.adaptar === true;
    // Solo uno que todavía no mandó nada puede cambiar cuándo empieza (también si está en pausa
    // desde que se creó, o ya lo empezaste pero su hora todavía no llega).
    if (c.inicia_en !== undefined && typeof c.inicia_en === 'string' && !Number.isNaN(Date.parse(c.inicia_en))) {
      const { count } = await db.from('siguelo_masivo_envios').select('id', { count: 'exact', head: true }).eq('masivo_id', m.id).neq('estado', 'pendiente');
      if (m.estado === 'programado' || !count) cambios.inicia_en = new Date(c.inicia_en).toISOString();
      else return res.status(400).json({ error: 'Ese envío ya empezó a mandar: ya no se puede cambiar cuándo empieza.' });
    }
    const { error } = await db.from('siguelo_masivos').update(cambios).eq('id', m.id);
    if (error) return res.status(500).json({ error: `No se pudo guardar: ${error.message}` });
    despertarMasivos();
    return res.json({ ok: true });
  } else if (accion === 'eliminar') {
    if (['programado', 'enviando'].includes(m.estado)) return res.status(400).json({ error: 'Primero cancélalo o pausa el envío.' });
    await db.from('siguelo_masivos').delete().eq('id', m.id);
  } else {
    return res.status(400).json({ error: 'Acción no válida.' });
  }
  if (accion === 'reanudar') despertarMasivos();
  res.json({ ok: true });
};

// Te manda el mensaje a ti (o a quien pongas) para que veas cómo llega. No queda en ningún chat.
// Los grupos de WhatsApp donde está ese número (para publicar el masivo también ahí).
export const manejarGrupos: Manejador = async (req, res) => {
  if (!(await numeroPermitido(req, res, req.body?.linea_id))) return;
  const sesion = obtenerSesion(req.body.linea_id);
  if (!sesion || sesion.estado !== 'activo') return res.status(503).json({ error: 'Ese número no está conectado (revisa Conexiones).' });
  try {
    const todos = await (sesion.sock as unknown as { groupFetchAllParticipating: () => Promise<Record<string, { id: string; subject?: string; participants?: unknown[]; announce?: boolean }>> }).groupFetchAllParticipating();
    const grupos = Object.values(todos || {})
      .map((g) => ({ id: g.id, nombre: g.subject?.trim() || 'Grupo sin nombre', personas: g.participants?.length ?? 0, soloAdmins: !!g.announce }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    res.json({ ok: true, grupos });
  } catch (err) {
    res.status(500).json({ error: `No se pudieron leer los grupos: ${(err as Error).message}` });
  }
};

export const manejarPrueba: Manejador = async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!(await numeroPermitido(req, res, b.linea_id))) return;
  const telefono = limpiarTelefono(String(b.telefono ?? ''));
  if (!telefono) return res.status(400).json({ error: 'Escribe el número al que te llega la prueba (por ejemplo 70000000).' });
  const textos = textosValidos(b.textos);
  const media = mediaValida(b);
  if (!textos.length && !media.media_url) return res.status(400).json({ error: 'Escribe el mensaje.' });
  const sesion = obtenerSesion(b.linea_id as string);
  if (!sesion || sesion.estado !== 'activo') return res.status(503).json({ error: 'Ese número no está conectado (revisa Conexiones).' });
  const elegido = elegirVariante(textos, String(b.nombre ?? '') || 'Prueba', null, await variablesDeLinea(b.linea_id as string));
  if (!elegido.texto && !media.media_url) return res.status(400).json({ error: `Falta completar ${elegido.faltan.join(', ')} en la ficha del negocio de ese número.` });
  try {
    const r = await sesion.sock.sendMessage(await jidDestino(sesion.sock, telefono), await conTarjetaDeGrupo(sesion.sock, contenidoMasivo(media, elegido.texto)));
    if (r?.key?.id) marcarEnviadoPorCRM(r.key.id);
    res.json({ ok: true, texto: elegido.texto });
  } catch (err) {
    res.status(500).json({ error: `No se pudo enviar: ${(err as Error).message}` });
  }
};

masivosRouter.post('/siguelo/masivos/contar', soloAdmin, manejarContar);
masivosRouter.post('/siguelo/masivos/leer-niveles', soloAdmin, manejarLeerNiveles);
masivosRouter.post('/siguelo/masivos', soloAdmin, manejarCrear);
masivosRouter.post('/siguelo/masivos/:id/accion', soloAdmin, manejarAccion);
masivosRouter.post('/siguelo/masivos/grupos', soloAdmin, manejarGrupos);
masivosRouter.post('/siguelo/masivos/prueba', soloAdmin, manejarPrueba);
