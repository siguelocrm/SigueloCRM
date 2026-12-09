import type { Request, Response } from 'express';
import { db } from '../db.js';
import { normalizarTexto } from '../textos.js';
import { accesoDe, veLinea, type Acceso } from '../usuarios/accesos.js';
import { configDeEmpresa } from '../ia/config.js';
import { usarRespuesta } from '../ia/dueno.js';
import { aplicarUna, ESQUEMA, leerEstado, validar, type Accion } from '../ia/asistente.js';
import { numeroAviso } from '../negocios.js';
import { manejarAccion, manejarContar, manejarCrear, manejarGrupos, manejarLeerNiveles, manejarPrueba, type Manejador } from '../masivos/rutas.js';
import type { UsuarioAutenticado } from '../../middleware/autenticacion.js';
import { dentroDelLimite, usuarioDeClave } from './claves.js';

export const MAX_PENDIENTES_LEIDOS = 500;
export const MAX_PENDIENTES_MOSTRADOS = 60;

// Conexión con Claude (claude.ai → Conectores → conector personalizado): un servidor MCP en /mcp.
// Claude llama a estas herramientas con tu clave (Mi empresa → Conectar con Claude). Cada herramienta usa
// las mismas funciones que la página (mismas validaciones, topes y permisos por número). Los masivos que
// crea Claude quedan EN PAUSA hasta que confirmas.

type Ctx = { usuario: UsuarioAutenticado; yo: Acceso };
type Args = Record<string, unknown>;
type Herramienta = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  ejecutar: (ctx: Ctx, a: Args) => Promise<unknown>;
};

class ErrorParaClaude extends Error {}
const falla = (mensaje: string): never => {
  throw new ErrorParaClaude(mensaje);
};

// Llama a una acción de la página como si la hubiera pedido el usuario de la clave.
async function llamar(m: Manejador, ctx: Ctx, body: unknown, params: Record<string, string> = {}): Promise<Record<string, any>> {
  const res = {
    codigo: 200,
    cuerpo: {} as Record<string, any>,
    status(n: number) {
      this.codigo = n;
      return this;
    },
    json(x: Record<string, any>) {
      this.cuerpo = x ?? {};
      return this;
    },
  };
  await m({ body, params, headers: {}, usuarioAutenticado: ctx.usuario } as unknown as Request, res as unknown as Response);
  if (res.codigo >= 400) falla(String(res.cuerpo?.error || 'No se pudo hacer.'));
  return res.cuerpo;
}

const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const lista = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : typeof v === 'string' && v.trim() ? [v.trim()] : []);

// ---------- Buscar por nombre ----------

async function lineasQueVe(ctx: Ctx) {
  const { data } = await db.from('lineas_whatsapp').select('id, nombre, numero, estado').eq('empresa_id', ctx.usuario.empresa_id).order('nombre');
  return (data || []).filter((l) => veLinea(ctx.yo, l.id));
}

// "Quillacollo", "+591 7111 1111", o el id.
async function lineaDe(ctx: Ctx, numero: unknown): Promise<{ id: string; nombre: string }> {
  const lineas = await lineasQueVe(ctx);
  const q = texto(numero);
  if (!q) {
    if (lineas.length === 1) return lineas[0];
    falla(`Di desde qué número: ${lineas.map((l) => l.nombre).join(', ')}.`);
  }
  const dig = q.replace(/\D/g, '');
  const n = normalizarTexto(q);
  const exactas = lineas.filter((l) => l.id === q || normalizarTexto(l.nombre) === n || (dig.length >= 7 && String(l.numero || '').replace(/\D/g, '').endsWith(dig.slice(-8))));
  const parecidas = exactas.length ? exactas : lineas.filter((l) => normalizarTexto(l.nombre).includes(n));
  if (parecidas.length === 1) return parecidas[0];
  return falla(parecidas.length ? `Hay varios números parecidos a "${q}": ${parecidas.map((l) => l.nombre).join(', ')}. Di cuál.` : `No encuentro el número "${q}". Tus números: ${lineas.map((l) => l.nombre).join(', ')}.`);
}

// Nombres (o ids) de etapas o etiquetas → ids.
function idsDe(nombres: string[], opciones: { id: string; nombre: string }[], que: string): string[] {
  return nombres.map((x) => {
    const n = normalizarTexto(x);
    const una = opciones.find((o) => o.id === x || normalizarTexto(o.nombre) === n) ?? (opciones.filter((o) => normalizarTexto(o.nombre).includes(n)).length === 1 ? opciones.find((o) => normalizarTexto(o.nombre).includes(n)) : undefined);
    return una?.id ?? falla(`No encuentro ${que} "${x}". Las que hay: ${opciones.map((o) => o.nombre).join(', ') || '(ninguna)'}.`);
  });
}

const NIVELES = ['nada', 'interes', 'decidiendo', 'inscrito'];

// El filtro que entiende Claude (con nombres) → el de la página (con ids).
async function filtroDe(ctx: Ctx, lineaId: string, f: Args = {}) {
  const origen = ['chats', 'todos', 'lista', 'grupos', 'miembros'].includes(String(f.origen)) ? String(f.origen) : 'chats';
  const [{ data: etapas }, { data: etiquetas }] = await Promise.all([
    db.from('etapas_venta').select('id, nombre').eq('empresa_id', ctx.usuario.empresa_id),
    db.from('etiquetas_whatsapp').select('id, nombre').eq('linea_id', lineaId).eq('eliminada', false),
  ]);
  const niveles = lista(f.niveles).map((x) => normalizarTexto(x));
  const sinNiveles = lista(f.excluir_niveles).map((x) => normalizarTexto(x));
  for (const n of [...niveles, ...sinNiveles]) if (!NIVELES.includes(n)) falla(`Nivel "${n}" no válido: usa nada, interes, decidiendo o inscrito.`);
  if (niveles.length && sinNiveles.length) falla('Usa "niveles" o "excluir_niveles", no los dos.');
  const nivelesFinal = sinNiveles.length ? NIVELES.filter((n) => !sinNiveles.includes(n)) : niveles;
  if (sinNiveles.length && !nivelesFinal.length) falla('Excluiste todos los niveles: no le llegaría a nadie.');
  let grupos: { id: string; nombre: string }[] = [];
  const pedidos = lista(f.grupos);
  if (pedidos.length) {
    const r = await llamar(manejarGrupos, ctx, { linea_id: lineaId });
    grupos = idsDe(pedidos, r.grupos, 'el grupo').map((id) => ({ id, nombre: (r.grupos as { id: string; nombre: string }[]).find((g) => g.id === id)!.nombre }));
  }
  return {
    origen,
    etapas: idsDe(lista(f.etapas), etapas || [], 'la etapa'),
    excluir_etapas: idsDe(lista(f.excluir_etapas), etapas || [], 'la etapa'),
    etiquetas: idsDe(lista(f.etiquetas), etiquetas || [], 'la etiqueta'),
    excluir_etiquetas: idsDe(lista(f.excluir_etiquetas), etiquetas || [], 'la etiqueta'),
    niveles: nivelesFinal,
    sin_perdidos: f.incluir_venta_perdida !== true,
    con_interes: lista(f.intereses).length > 0,
    intereses: lista(f.intereses),
    lista: origen === 'lista' ? lista(f.lista) : [],
    grupos,
  };
}

// La imagen o el PDF del mensaje (un link público https).
function mediaDe(a: Args) {
  const img = texto(a.imagen_url);
  const pdf = texto(a.pdf_url);
  if (img && pdf) falla('Un masivo lleva una imagen o un PDF, no los dos.');
  for (const u of [img, pdf]) if (u && !/^https:\/\//.test(u)) falla('El link de la imagen o del PDF tiene que empezar con https://');
  return img ? { media_tipo: 'imagen', media_url: img, media_nombre: null } : pdf ? { media_tipo: 'pdf', media_url: pdf, media_nombre: texto(a.pdf_nombre) || 'archivo.pdf' } : { media_tipo: null, media_url: null, media_nombre: null };
}

async function masivoDe(ctx: Ctx, id: unknown) {
  const { data: m } = await db.from('siguelo_masivos').select('*').eq('id', texto(id)).eq('empresa_id', ctx.usuario.empresa_id).maybeSingle();
  if (!m || !veLinea(ctx.yo, m.linea_id)) falla('No encuentro ese envío (usa ver_masivos para ver los ids).');
  return m!;
}

// ---------- Esquemas ----------

const FILTRO = {
  type: 'object',
  description: 'A quiénes les llega. Sin nada: a todos los que tienen chat con ese número (menos los de Venta perdida).',
  properties: {
    origen: { type: 'string', enum: ['chats', 'todos', 'lista', 'grupos', 'miembros'], description: 'chats: los que tienen chat con ese número (lo más seguro) · todos: todos los contactos · lista: los números de "lista" · grupos: se publica en los grupos de WhatsApp de "grupos" · miembros: un mensaje privado a cada persona de esos grupos.' },
    niveles: { type: 'array', items: { type: 'string', enum: NIVELES }, description: 'Solo estos niveles de interés (lo lee la IA de cada chat): nada = escribió y no dijo nada · interes = preguntó · decidiendo = casi se inscribe · inscrito = ya se inscribió.' },
    excluir_niveles: { type: 'array', items: { type: 'string', enum: NIVELES }, description: 'A todos menos estos niveles (por ejemplo ["inscrito"]).' },
    etapas: { type: 'array', items: { type: 'string' }, description: 'Solo los que están en estas etapas (nombres, ver ver_numeros).' },
    excluir_etapas: { type: 'array', items: { type: 'string' }, description: 'Menos los que están en estas etapas.' },
    etiquetas: { type: 'array', items: { type: 'string' }, description: 'Solo con estas etiquetas de WhatsApp (ver ver_etiquetas).' },
    excluir_etiquetas: { type: 'array', items: { type: 'string' }, description: 'Menos los que tienen estas etiquetas.' },
    intereses: { type: 'array', items: { type: 'string' }, description: 'Solo los interesados en algo en particular (palabras: "ajedrez", "dibujo").' },
    incluir_venta_perdida: { type: 'boolean', description: 'true para incluir a los de Venta perdida (ahí están los que pidieron no recibir más). Por defecto no.' },
    lista: { type: 'array', items: { type: 'string' }, description: 'Con origen "lista": "70000000" o "70000000, Ana".' },
    grupos: { type: 'array', items: { type: 'string' }, description: 'Nombres de los grupos de WhatsApp (ver ver_grupos). Con origen chats/todos/lista también se publica ahí.' },
  },
};
const NUMERO = { type: 'string', description: 'El número del CRM: su nombre (por ejemplo "Quillacollo") o su teléfono.' };

const HERRAMIENTAS: Herramienta[] = [
  {
    name: 'ver_numeros',
    title: 'Ver números y etapas',
    description: 'Los números de WhatsApp del CRM que puedes usar (y si están conectados) y las etapas de venta. Úsalo primero.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx) => {
      const [lineas, { data: etapas }] = await Promise.all([lineasQueVe(ctx), db.from('etapas_venta').select('nombre, tipo, orden').eq('empresa_id', ctx.usuario.empresa_id).order('orden')]);
      return {
        numeros: lineas.map((l) => ({ nombre: l.nombre, telefono: l.numero ? `+${l.numero}` : null, conectado: l.estado === 'activo' })),
        etapas: (etapas || []).map((e) => `${e.nombre}${e.tipo === 'ganada' ? ' (ganada)' : e.tipo === 'perdida' ? ' (perdida: no se les escribe)' : ''}`),
        niveles_de_interes: { nada: 'escribió y no dijo nada', interes: 'preguntó', decidiendo: 'casi se inscribe', inscrito: 'ya se inscribió' },
      };
    },
  },
  {
    name: 'ver_etiquetas',
    title: 'Ver etiquetas de un número',
    description: 'Las etiquetas de WhatsApp de un número (para filtrar un masivo).',
    inputSchema: { type: 'object', properties: { numero: NUMERO }, required: ['numero'] },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const l = await lineaDe(ctx, a.numero);
      const { data } = await db.from('etiquetas_whatsapp').select('nombre').eq('linea_id', l.id).eq('eliminada', false).order('nombre');
      return { numero: l.nombre, etiquetas: (data || []).map((e) => e.nombre) };
    },
  },
  {
    name: 'ver_grupos',
    title: 'Ver grupos de WhatsApp de un número',
    description: 'Los grupos de WhatsApp donde está un número (el número tiene que estar conectado).',
    inputSchema: { type: 'object', properties: { numero: NUMERO }, required: ['numero'] },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const l = await lineaDe(ctx, a.numero);
      const r = await llamar(manejarGrupos, ctx, { linea_id: l.id });
      return { numero: l.nombre, grupos: (r.grupos as { nombre: string; personas: number; soloAdmins: boolean }[]).map((g) => ({ nombre: g.nombre, personas: g.personas, solo_admins_escriben: g.soloAdmins })) };
    },
  },
  {
    name: 'contar_destinatarios',
    title: 'Contar a quiénes les llega un masivo',
    description: 'Cuenta a cuántos les llegaría un masivo con ese filtro, con algunos nombres de ejemplo. Si filtras por niveles de interés y faltan chats por leer, avisa: usa leer_niveles y vuelve a contar.',
    inputSchema: { type: 'object', properties: { numero: NUMERO, filtro: FILTRO }, required: ['numero'] },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const l = await lineaDe(ctx, a.numero);
      const r = await llamar(manejarContar, ctx, { linea_id: l.id, filtro: await filtroDe(ctx, l.id, a.filtro as Args) });
      return {
        numero: l.nombre,
        total: r.total,
        maximo_por_envio: r.maximo,
        ejemplos: r.ejemplos,
        ...(r.sin_revisar ? { chats_sin_leer: r.sin_revisar, aviso: `Faltan leer ${r.sin_revisar} chats para saber su nivel de interés (por ahora no se cuentan): usa leer_niveles y vuelve a contar.` } : {}),
      };
    },
  },
  {
    name: 'leer_niveles',
    title: 'Leer el nivel de interés de los chats',
    description: 'La IA del CRM lee una tanda de chats (unos 150) para saber qué tan interesado está cada uno. Repite hasta que "faltan" sea 0. Usa consultas a la IA del CRM.',
    inputSchema: { type: 'object', properties: { numero: NUMERO, origen: { type: 'string', enum: ['chats', 'todos'], description: 'chats: solo los de ese número · todos: los de todos los números.' } }, required: ['numero'] },
    ejecutar: async (ctx, a) => {
      const l = await lineaDe(ctx, a.numero);
      const r = await llamar(manejarLeerNiveles, ctx, { linea_id: l.id, origen: a.origen === 'todos' ? 'todos' : 'chats' });
      return { leidos: r.leidos, faltan: r.faltan, ...(r.error ? { aviso: r.error } : {}) };
    },
  },
  {
    name: 'mandar_prueba',
    title: 'Mandar una prueba del masivo',
    description: 'Manda el mensaje (una de las versiones al azar) a un teléfono, para ver cómo llega. No queda en ningún chat.',
    inputSchema: {
      type: 'object',
      properties: {
        numero: NUMERO,
        telefono: { type: 'string', description: 'A quién le llega la prueba, por ejemplo 70000000.' },
        textos: { type: 'array', items: { type: 'string' }, description: 'Las versiones del mensaje. Variables: {nombre} {negocio} {sucursal} {direccion} {horario}.' },
        imagen_url: { type: 'string' },
        pdf_url: { type: 'string' },
        pdf_nombre: { type: 'string' },
      },
      required: ['numero', 'telefono', 'textos'],
    },
    ejecutar: async (ctx, a) => {
      const l = await lineaDe(ctx, a.numero);
      const r = await llamar(manejarPrueba, ctx, { linea_id: l.id, telefono: texto(a.telefono), textos: lista(a.textos), ...mediaDe(a) });
      return { enviado: true, texto: r.texto };
    },
  },
  {
    name: 'crear_masivo',
    title: 'Crear un masivo (queda en pausa)',
    description:
      'Crea un envío masivo. Queda EN PAUSA: no sale nada hasta que lo empieces con cambiar_masivo "empezar". Antes de empezarlo, muéstrale al usuario el número, a cuántos les llega, el texto y el horario, y espera que diga que sí. Escribe 2 o 3 versiones del mensaje para cuidar el número.',
    inputSchema: {
      type: 'object',
      properties: {
        numero: NUMERO,
        nombre: { type: 'string', description: 'Nombre del envío (solo lo ve el negocio).' },
        textos: { type: 'array', items: { type: 'string' }, description: 'Versiones del mensaje (a cada uno le llega una al azar). Variables: {nombre} {negocio} {sucursal} {direccion} {horario}.' },
        filtro: FILTRO,
        empieza_en: { type: 'string', description: 'Cuándo empieza (fecha y hora ISO, por ejemplo 2026-12-10T09:00:00-04:00). Sin esto: apenas lo empieces.' },
        hora_inicio: { type: 'string', description: 'Envía desde (HH:MM, hora del negocio). Por defecto 08:00.' },
        hora_fin: { type: 'string', description: 'Hasta (HH:MM). Por defecto 20:00.' },
        pausa_min_seg: { type: 'number', description: 'Pausa mínima entre mensajes (segundos, 20 o más). Por defecto 40.' },
        pausa_max_seg: { type: 'number', description: 'Pausa máxima. Por defecto 120.' },
        maximo_diario: { type: 'number', description: 'Máximo de mensajes por día. Por defecto 150.' },
        adaptar: { type: 'boolean', description: 'true: la IA adapta cada mensaje con lo que el cliente ya contó (usa una consulta por persona).' },
        imagen_url: { type: 'string', description: 'Link público https de una imagen.' },
        pdf_url: { type: 'string', description: 'Link público https de un PDF.' },
        pdf_nombre: { type: 'string' },
      },
      required: ['numero', 'nombre', 'textos'],
    },
    ejecutar: async (ctx, a) => {
      const l = await lineaDe(ctx, a.numero);
      const r = await llamar(manejarCrear, ctx, {
        linea_id: l.id,
        nombre: texto(a.nombre),
        textos: lista(a.textos),
        ...mediaDe(a),
        filtro: await filtroDe(ctx, l.id, a.filtro as Args),
        inicia_en: texto(a.empieza_en) || undefined,
        hora_inicio: a.hora_inicio,
        hora_fin: a.hora_fin,
        pausa_min_seg: a.pausa_min_seg ?? 40,
        pausa_max_seg: a.pausa_max_seg ?? 120,
        maximo_diario: a.maximo_diario ?? 150,
        adaptar: a.adaptar === true,
        en_pausa: true,
      });
      return {
        id: r.id,
        numero: l.nombre,
        total_hoy: r.total,
        estado: 'en pausa',
        siguiente_paso: 'Muéstrale al usuario el resumen y, solo si confirma, usa cambiar_masivo con accion "empezar".',
        ...(r.alEmpezar ? { nota: 'La lista se arma al empezar: le llega a todos los que cumplan el filtro en ese momento.' } : {}),
      };
    },
  },
  {
    name: 'ver_masivos',
    title: 'Ver masivos',
    description: 'Los últimos envíos masivos con su estado y cuántos salieron.',
    inputSchema: { type: 'object', properties: { estado: { type: 'string', enum: ['programado', 'enviando', 'pausado', 'terminado', 'cancelado'] }, limite: { type: 'number', description: 'Cuántos (por defecto 15).' } } },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      let q = db.from('siguelo_masivos').select('*').eq('empresa_id', ctx.usuario.empresa_id).order('creado_en', { ascending: false }).limit(Math.min(50, Math.max(1, Number(a.limite) || 15)));
      if (typeof a.estado === 'string') q = q.eq('estado', a.estado as 'programado');
      const [{ data }, lineas] = await Promise.all([q, lineasQueVe(ctx)]);
      const nombre = new Map(lineas.map((l) => [l.id, l.nombre] as const));
      return (data || [])
        .filter((m) => nombre.has(m.linea_id))
        .map((m) => ({
          id: m.id,
          nombre: m.nombre,
          numero: nombre.get(m.linea_id),
          estado: m.estado,
          total: m.total,
          enviados: m.enviados,
          no_salieron: m.errores,
          empieza: m.inicia_en,
          horario: `${m.hora_inicio} a ${m.hora_fin}`,
          maximo_diario: m.maximo_diario,
          textos: m.textos,
          ...(m.motivo ? { motivo: m.motivo } : {}),
        }));
    },
  },
  {
    name: 'cambiar_masivo',
    title: 'Empezar, pausar o cancelar un masivo',
    description: '"empezar" (o reanudar) un masivo en pausa: SOLO después de que el usuario lo confirme. "pausar" lo detiene. "cancelar" lo termina para siempre (no se puede deshacer: confirma antes).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, accion: { type: 'string', enum: ['empezar', 'pausar', 'cancelar'] } }, required: ['id', 'accion'] },
    annotations: { destructiveHint: true },
    ejecutar: async (ctx, a) => {
      const m = await masivoDe(ctx, a.id);
      const accion = a.accion === 'empezar' ? 'reanudar' : a.accion === 'pausar' || a.accion === 'cancelar' ? a.accion : falla('Acción no válida.');
      await llamar(manejarAccion, ctx, { accion }, { id: m.id });
      if (accion === 'reanudar') await db.from('siguelo_masivos').update({ motivo: null }).eq('id', m.id);
      return { ok: true, masivo: m.nombre, ahora: accion === 'reanudar' ? 'en marcha' : accion === 'pausar' ? 'en pausa' : 'cancelado' };
    },
  },
  {
    name: 'editar_masivo',
    title: 'Editar un masivo',
    description: 'Cambia un masivo que no terminó: el texto, el nombre, el horario, las pausas o el máximo por día. Vale desde el próximo mensaje; lo que ya salió no cambia. A quiénes les llega no se puede cambiar.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        nombre: { type: 'string' },
        textos: { type: 'array', items: { type: 'string' } },
        hora_inicio: { type: 'string' },
        hora_fin: { type: 'string' },
        pausa_min_seg: { type: 'number' },
        pausa_max_seg: { type: 'number' },
        maximo_diario: { type: 'number' },
        empieza_en: { type: 'string', description: 'Solo si todavía no empezó.' },
      },
      required: ['id'],
    },
    ejecutar: async (ctx, a) => {
      const m = await masivoDe(ctx, a.id);
      const cambios: Args = {};
      for (const k of ['nombre', 'hora_inicio', 'hora_fin', 'pausa_min_seg', 'pausa_max_seg', 'maximo_diario'] as const) if (a[k] !== undefined) cambios[k] = a[k];
      if (a.textos !== undefined) cambios.textos = lista(a.textos);
      if (a.empieza_en !== undefined) cambios.inicia_en = a.empieza_en;
      await llamar(manejarAccion, ctx, { accion: 'editar', cambios }, { id: m.id });
      return { ok: true, masivo: m.nombre };
    },
  },
  {
    name: 'ver_pendientes',
    title: 'Ver preguntas pendientes',
    description:
      'Lo que espera tu respuesta (códigos R12) de las últimas 72 horas, en dos listas: "preguntas" (lo que la IA del CRM no supo responder: tu respuesta le llega al cliente y la aprende) y "avisos" (se inscribió, mandó un comprobante para revisar, pagó y no mandó datos, está molesto, pide una persona: puedes contestarle igual con responder_pendiente, pero no hace falta). Empieza por las preguntas.',
    inputSchema: { type: 'object', properties: { numero: { type: 'string', description: 'Opcional: solo las de ese número.' } } },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const linea = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      const [{ data }, lineas] = await Promise.all([
        db
          .from('siguelo_ia_preguntas')
          .select('codigo, nombre, telefono, pregunta, linea_id, creado_en, aprender')
          .eq('empresa_id', ctx.usuario.empresa_id)
          .eq('estado', 'esperando')
          .gte('creado_en', new Date(Date.now() - 72 * 3_600_000).toISOString())
          .order('creado_en', { ascending: false })
          .limit(MAX_PENDIENTES_LEIDOS),
        lineasQueVe(ctx),
      ]);
      const nombre = new Map(lineas.map((l) => [l.id, l.nombre] as const));
      const filas = (data || []).filter((p) => nombre.has(p.linea_id) && (!linea || p.linea_id === linea.id));
      const corto = (t: string) => (t.length > 300 ? `${t.slice(0, 300)}…` : t);
      const fila = (p: (typeof filas)[number]) => ({ codigo: `R${p.codigo}`, cliente: p.nombre || `+${String(p.telefono).split('@')[0]}`, numero: nombre.get(p.linea_id), pregunta: corto(String(p.pregunta || '')), desde: p.creado_en });
      const preguntas = filas.filter((p) => p.aprender !== false);
      const avisos = filas.filter((p) => p.aprender === false);
      const porNumero: Record<string, number> = {};
      for (const p of preguntas) porNumero[nombre.get(p.linea_id)!] = (porNumero[nombre.get(p.linea_id)!] || 0) + 1;
      const lleno = (data || []).length >= MAX_PENDIENTES_LEIDOS;
      const verPreguntas = preguntas.slice(0, MAX_PENDIENTES_MOSTRADOS);
      const verAvisos = avisos.slice(0, Math.max(0, MAX_PENDIENTES_MOSTRADOS - verPreguntas.length));
      return {
        total_preguntas: lleno ? `${preguntas.length} o más` : preguntas.length,
        total_avisos: lleno ? `${avisos.length} o más` : avisos.length,
        preguntas_por_numero: porNumero,
        ...(verPreguntas.length + verAvisos.length < filas.length ? { nota: `Se muestran las ${MAX_PENDIENTES_MOSTRADOS} más nuevas (primero las preguntas). Para ver otras, pide las de un número.` } : {}),
        preguntas: verPreguntas.map(fila),
        avisos: verAvisos.map(fila),
      };
    },
  },
  {
    name: 'responder_pendiente',
    title: 'Responder una pregunta pendiente',
    description:
      'Responde una pregunta pendiente (R12): la IA del CRM le escribe al cliente con tu respuesta (en el tono del negocio) y lo aprende para los demás. Si la respuesta empieza con "mándale…" (por ejemplo "mándale los horarios"), le manda esa respuesta rápida o regla del bot. Pasa la respuesta tal como la dice el usuario.',
    inputSchema: { type: 'object', properties: { codigo: { type: 'string', description: 'El código, por ejemplo "R12" o "12".' }, respuesta: { type: 'string' } }, required: ['codigo', 'respuesta'] },
    ejecutar: async (ctx, a) => {
      const codigo = Number(texto(a.codigo).replace(/\D/g, ''));
      const respuesta = texto(a.respuesta);
      if (!codigo || !respuesta) falla('Falta el código o la respuesta.');
      const { data: p } = await db.from('siguelo_ia_preguntas').select('id, linea_id, estado, nombre').eq('empresa_id', ctx.usuario.empresa_id).eq('codigo', codigo).maybeSingle();
      if (!p || !veLinea(ctx.yo, p.linea_id)) falla(`No encuentro la pregunta R${codigo}.`);
      if (p!.estado !== 'esperando') falla(`R${codigo} ya estaba respondida: no le mandé nada más.`);
      const c = await configDeEmpresa(ctx.usuario.empresa_id);
      if (!c) falla('La IA del CRM no tiene su clave cargada (IA → Ajustes).');
      const usado = await usarRespuesta(c!, c!.ia.avisos?.linea_id || p!.linea_id, `R${codigo} ${respuesta}`, numeroAviso(c!.ia.avisos?.telefono));
      const { data: despues } = await db.from('siguelo_ia_preguntas').select('estado').eq('id', p!.id).maybeSingle();
      if (!usado || despues?.estado !== 'respondida') falla('No se pudo usar esa respuesta. Intenta de nuevo en un rato.');
      const { data: salida } = await db.from('siguelo_ia_salida').select('contenido').eq('referencia', `dueno:${codigo}`).eq('empresa_id', ctx.usuario.empresa_id).order('creado_en', { ascending: false }).limit(1);
      return { ok: true, cliente: p!.nombre, le_llega: salida?.[0]?.contenido ?? '(se le mandó lo que pediste)' };
    },
  },
  {
    name: 'ver_configuracion',
    title: 'Ver la configuración del seguimiento y la IA',
    description:
      'Todo lo que está configurado: el seguimiento automático (activo, horario, límites, stop), las etapas de cada embudo con sus recordatorios, reactivaciones y palabras que cambian de etapa, los negocios (sucursales) con su información para la IA, los números y a qué negocio están, la IA (modo, estilo, si mueve de etapa), respuestas rápidas, bot y lo último que pasó. También cuántos contactos hay en cada etapa. Las etapas se nombran e1, e2… y los negocios n1, n2… (para cambiar_configuracion).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx) => {
      const c = await configDeEmpresa(ctx.usuario.empresa_id);
      if (!c) falla('La IA del CRM no está configurada todavía (IA → Ajustes).');
      const estado = await leerEstado(c!);
      const empresa = ctx.usuario.empresa_id;
      const conteos = await Promise.all(
        [...estado.etapas.entries()].map(async ([k, e]) => {
          const { count } = await db.from('contactos').select('id', { count: 'exact', head: true }).eq('empresa_id', empresa).eq('etapa_id', e.id);
          return `- ${k} "${e.nombre}": ${count ?? 0}`;
        }),
      );
      const { count: sinEtapa } = await db.from('contactos').select('id', { count: 'exact', head: true }).eq('empresa_id', empresa).is('etapa_id', null);
      return `${estado.texto}\n\nCONTACTOS EN CADA ETAPA:\n${conteos.join('\n')}\n- sin etapa: ${sinEtapa ?? 0}`;
    },
  },
  {
    name: 'cambiar_configuracion',
    title: 'Cambiar la configuración del seguimiento y la IA',
    description: `Cambia el seguimiento, los mensajes de una etapa, las palabras que cambian de etapa, la ficha de un negocio o la IA. Primero llámala con "aplicar": false (o sin "aplicar") para ver qué cambiaría, muéstraselo al usuario y, cuando diga que sí, vuelve a llamarla igual con "aplicar": true. Usa los ids e1/n1 de ver_configuracion.\n\n${ESQUEMA.replace(/\(se hacen recién cuando el dueño pulsa "Aplicar"\)/, '')}`,
    inputSchema: {
      type: 'object',
      properties: {
        acciones: { type: 'array', items: { type: 'object' }, description: 'Una o más acciones como las de arriba (con "tipo").' },
        aplicar: { type: 'boolean', description: 'true solo después de que el usuario confirme.' },
      },
      required: ['acciones'],
    },
    ejecutar: async (ctx, a) => {
      const c = await configDeEmpresa(ctx.usuario.empresa_id);
      if (!c) falla('La IA del CRM no está configurada todavía (IA → Ajustes).');
      const pedidas = Array.isArray(a.acciones) ? (a.acciones as Record<string, unknown>[]).slice(0, 15) : [];
      if (!pedidas.length) falla('Falta "acciones".');
      const estado = await leerEstado(c!);
      const validas: Accion[] = [];
      const problemas: string[] = [];
      pedidas.forEach((x, i) => {
        const v = x && typeof x === 'object' ? validar(x, estado) : 'no es una acción';
        if (typeof v === 'string') problemas.push(`${i + 1}: ${v}`);
        else validas.push(v);
      });
      if (a.aplicar !== true || problemas.length) {
        return { aplicado: false, cambiaria: validas.map((v) => v.descripcion), ...(problemas.length ? { problemas, nota: 'Corrige los problemas: no se aplicó nada.' } : { nota: 'Muéstraselo al usuario y, si dice que sí, vuelve a llamar con "aplicar": true.' }) };
      }
      const hecho: string[] = [];
      for (const v of validas) {
        try {
          await aplicarUna(ctx.usuario.empresa_id, v);
          hecho.push(`✓ ${v.descripcion}`);
        } catch (err) {
          hecho.push(`✗ ${v.descripcion} (${(err as Error).message})`);
        }
      }
      return { aplicado: true, resultado: hecho };
    },
  },
];

// ---------- Protocolo (MCP por HTTP, sin sesión) ----------

const VERSIONES = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCCIONES = `SígueloCRM: el CRM de WhatsApp del negocio (números, chats, mensajes masivos y la IA que responde a los clientes).
- Empieza con ver_numeros. Habla con el usuario en español y simple.
- Masivos: cuenta primero (contar_destinatarios), propone 2 o 3 versiones del mensaje y crea con crear_masivo (queda en pausa). Solo usa cambiar_masivo "empezar" cuando el usuario lo confirme después de ver el número, a cuántos les llega, el texto y el horario. Nunca lo empieces por tu cuenta.
- Pendientes: ver_pendientes y responder_pendiente con lo que diga el usuario.
- Configuración (seguimiento, etapas, IA, fichas): ver_configuracion; para cambiar, cambiar_configuracion sin aplicar, muéstrale lo que cambiaría y aplica solo cuando el usuario diga que sí.`;

const respuesta = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const error = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function atender(ctx: Ctx, msg: Record<string, any>): Promise<Record<string, unknown> | null> {
  const esPedido = msg && typeof msg === 'object' && 'id' in msg && msg.id !== null;
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return esPedido ? error(msg?.id, -32600, 'Pedido no válido') : null;
  if (!esPedido) return null; // notificaciones (por ejemplo "initialized"): no llevan respuesta
  switch (msg.method) {
    case 'initialize': {
      const pedida = String(msg.params?.protocolVersion ?? '');
      return respuesta(msg.id, {
        protocolVersion: VERSIONES.includes(pedida) ? pedida : VERSIONES[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'siguelocrm', title: 'SígueloCRM', version: '1.0.0' },
        instructions: INSTRUCCIONES,
      });
    }
    case 'ping':
      return respuesta(msg.id, {});
    case 'tools/list':
      return respuesta(msg.id, { tools: HERRAMIENTAS.map(({ ejecutar: _e, ...h }) => h) });
    case 'tools/call': {
      const h = HERRAMIENTAS.find((x) => x.name === msg.params?.name);
      if (!h) return error(msg.id, -32602, `No existe la herramienta "${msg.params?.name}".`);
      try {
        const datos = await h.ejecutar(ctx, (msg.params?.arguments ?? {}) as Args);
        console.log(`🤖 Claude (${ctx.usuario.empresa_id.slice(0, 8)}): ${h.name}`);
        return respuesta(msg.id, { content: [{ type: 'text', text: typeof datos === 'string' ? datos : JSON.stringify(datos, null, 2) }] });
      } catch (err) {
        const m = err instanceof ErrorParaClaude ? err.message : `Algo falló en el CRM: ${(err as Error).message}`;
        return respuesta(msg.id, { content: [{ type: 'text', text: m }], isError: true });
      }
    }
    default:
      return error(msg.id, -32601, `Método no disponible: ${msg.method}`);
  }
}

// La clave: en el encabezado Authorization (Bearer), en X-Api-Key, o al final de la dirección (/mcp/sgl_…).
export function claveDelPedido(req: Request): string {
  const auth = String(req.headers.authorization || '');
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  const api = req.headers['x-api-key'];
  if (typeof api === 'string' && api.trim()) return api.trim();
  return typeof req.params?.clave === 'string' ? req.params.clave.trim() : '';
}

export async function manejarMcp(req: Request, res: Response): Promise<unknown> {
  const quien = await usuarioDeClave(claveDelPedido(req));
  if (!quien.ok) return res.status(401).json(error(null, -32001, quien.motivo));
  if (!dentroDelLimite(quien.claveId)) return res.status(429).json(error(null, -32002, 'Demasiados pedidos seguidos: espera un minuto.'));
  const yo = await accesoDe(quien.usuario.id);
  if (!yo) return res.status(401).json(error(null, -32001, 'El usuario de esa clave ya no existe.'));
  const ctx: Ctx = { usuario: quien.usuario, yo };
  const cuerpo = req.body;
  if (Array.isArray(cuerpo)) {
    const salida = (await Promise.all(cuerpo.map((m) => atender(ctx, m)))).filter(Boolean);
    return salida.length ? res.json(salida) : res.status(202).end();
  }
  if (!cuerpo || typeof cuerpo !== 'object') return res.status(400).json(error(null, -32700, 'Se esperaba JSON.'));
  const r = await atender(ctx, cuerpo);
  return r ? res.json(r) : res.status(202).end();
}
