import { db } from '../db.js';
import { obtenerSesion } from '../../whatsapp/sesiones.js';
import { jidDestino } from '../../whatsapp/destino.js';
import { marcarEnviadoPorCRM } from '../../whatsapp/mensajes-enviados-por-crm.js';
import { enviarConReintento } from '../reintento.js';
import { cambiarEtapa } from '../motor.js';
import { registrar } from '../registro.js';
import { respondidaEnElChat } from '../ia/preguntas.js';
import { normalizarTexto } from '../textos.js';
import { veLinea } from '../usuarios/accesos.js';
import type { EtapaVentaRow } from '../tipos.js';
import { falla, lineaDe, lineasQueVe, NUMERO, texto, type Args, type Ctx, type Herramienta } from './comun.js';

// Contactos y chats desde Claude: buscar, leer el chat, escribirle a una persona, cambiar de etapa y notas.
// Siempre dentro de los números que ve el usuario de la clave.

const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');
const ultimos8 = (t: unknown) => digitos(t).slice(-8);
export const MAX_MENSAJES_CHAT = 80;

type Contacto = { id: string; nombre: string | null; telefono: string; etapa_id: string | null };
type Chat = { id: string; linea_id: string; contacto_telefono: string; estado: string; ultima_actividad: string };

async function etapasDe(ctx: Ctx): Promise<EtapaVentaRow[]> {
  const { data } = await db.from('etapas_venta').select('*').eq('empresa_id', ctx.usuario.empresa_id).order('orden');
  return (data || []) as EtapaVentaRow[];
}

// Los chats de un teléfono en los números que ve (lo más reciente primero).
async function chatsDe(ctx: Ctx, telefono: string): Promise<Chat[]> {
  const lineas = await lineasQueVe(ctx);
  if (!lineas.length) return [];
  const { data } = await db
    .from('conversaciones')
    .select('id, linea_id, contacto_telefono, estado, ultima_actividad')
    .in(
      'linea_id',
      lineas.map((l) => l.id),
    )
    .like('contacto_telefono', `%${ultimos8(telefono)}`)
    .order('ultima_actividad', { ascending: false })
    .limit(20);
  return (data || []).filter((c) => ultimos8(c.contacto_telefono) === ultimos8(telefono)) as Chat[];
}

// Busca por nombre o teléfono. Solo los que tienen chat en un número que ve (o todos, si ve todos los números).
async function buscar(ctx: Ctx, q: string, max = 10): Promise<Contacto[]> {
  const dig = digitos(q);
  let consulta = db.from('contactos').select('id, nombre, telefono, etapa_id').eq('empresa_id', ctx.usuario.empresa_id);
  consulta = dig.length >= 6 ? consulta.like('telefono', `%${dig.slice(-8)}%`) : consulta.ilike('nombre', `%${q.replace(/[%_]/g, '')}%`);
  const { data } = await consulta.order('actualizado_en', { ascending: false }).limit(40);
  const todos = (data || []) as Contacto[];
  const veTodo = ctx.yo.principal || ctx.yo.todas_lineas;
  const fuera: Contacto[] = [];
  for (const c of todos) {
    if (fuera.length >= max) break;
    if (veTodo || (await chatsDe(ctx, c.telefono)).length) fuera.push(c);
  }
  return fuera;
}

// Un contacto a partir de lo que dijo Claude: su id, su teléfono o su nombre (si hay uno solo).
async function contactoDe(ctx: Ctx, a: Args): Promise<Contacto> {
  const id = texto(a.contacto_id);
  if (id) {
    const { data } = await db.from('contactos').select('id, nombre, telefono, etapa_id').eq('id', id).eq('empresa_id', ctx.usuario.empresa_id).maybeSingle();
    if (!data) falla('No encuentro ese contacto (usa buscar_contacto).');
    if (!(ctx.yo.principal || ctx.yo.todas_lineas) && !(await chatsDe(ctx, data!.telefono)).length) falla('No tienes acceso a ese contacto.');
    return data as Contacto;
  }
  const q = texto(a.contacto) || texto(a.telefono);
  if (!q) falla('Di quién: "contacto" (nombre o teléfono) o "contacto_id".');
  const hallados = await buscar(ctx, q, 6);
  if (hallados.length === 1) return hallados[0];
  if (!hallados.length) {
    // Un teléfono que todavía no es contacto (por ejemplo, para escribirle por primera vez).
    if (digitos(q).length >= 7) return { id: '', nombre: null, telefono: digitos(q), etapa_id: null };
    return falla(`No encuentro a "${q}".`);
  }
  return falla(`Hay varios: ${hallados.map((c) => `${c.nombre || 'sin nombre'} (+${digitos(c.telefono)}, contacto_id ${c.id})`).join('; ')}. Di cuál con su contacto_id.`);
}

const fecha = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : null);

// Escribe ya mismo por ese número y lo deja en el chat (a nombre del usuario de la clave).
async function enviarAhora(ctx: Ctx, lineaId: string, telefono: string, conversacionId: string, textoMsg: string, imagenUrl: string | null): Promise<void> {
  const sesion = obtenerSesion(lineaId);
  if (!sesion || sesion.estado !== 'activo') falla('Ese número de WhatsApp no está conectado ahora.');
  const jid = await jidDestino(sesion!.sock, telefono);
  const contenido = imagenUrl ? { image: { url: imagenUrl }, caption: textoMsg } : { text: textoMsg };
  const r = await enviarConReintento(lineaId, sesion!.sock, jid, contenido);
  const whatsappId = r?.key?.id || null;
  if (whatsappId) marcarEnviadoPorCRM(whatsappId);
  await db.from('mensajes').insert({
    conversacion_id: conversacionId,
    remitente: 'agente',
    agente_id: ctx.usuario.id,
    tipo: imagenUrl ? 'imagen' : 'texto',
    contenido: textoMsg,
    media_url: imagenUrl,
    whatsapp_id: whatsappId,
  });
  await db.from('conversaciones').update({ ultima_actividad: new Date().toISOString() }).eq('id', conversacionId);
  await respondidaEnElChat(conversacionId, 'bandeja').catch(() => 0);
}

async function chatParaEscribir(lineaId: string, telefono: string): Promise<string> {
  const { data: abierta } = await db.from('conversaciones').select('id').eq('linea_id', lineaId).eq('contacto_telefono', telefono).eq('estado', 'abierto').maybeSingle();
  if (abierta) return abierta.id;
  const { data: cerrada } = await db.from('conversaciones').select('id').eq('linea_id', lineaId).eq('contacto_telefono', telefono).order('ultima_actividad', { ascending: false }).limit(1).maybeSingle();
  if (cerrada) {
    await db.from('conversaciones').update({ estado: 'abierto', ultima_actividad: new Date().toISOString() }).eq('id', cerrada.id);
    return cerrada.id;
  }
  const { data: nueva, error } = await db.from('conversaciones').insert({ linea_id: lineaId, contacto_telefono: telefono, estado: 'abierto' }).select('id').single();
  if (error || !nueva) return falla('No se pudo abrir el chat.');
  return nueva.id;
}

const CONTACTO = {
  contacto: { type: 'string', description: 'Nombre o teléfono del cliente.' },
  contacto_id: { type: 'string', description: 'El id que dio buscar_contacto (si hay varios con el mismo nombre).' },
};

export const HERRAMIENTAS_CONTACTOS: Herramienta[] = [
  {
    name: 'buscar_contacto',
    title: 'Buscar un cliente',
    description: 'Busca clientes por nombre o teléfono. Dice su etapa, en qué números tiene chat, cuándo escribió por última vez y lo que la IA del CRM resumió de su conversación.',
    inputSchema: { type: 'object', properties: { buscar: { type: 'string', description: 'Nombre (o parte) o teléfono.' } }, required: ['buscar'] },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const q = texto(a.buscar);
      if (q.length < 2) falla('Escribe al menos 2 letras o el teléfono.');
      const [hallados, etapas, lineas] = await Promise.all([buscar(ctx, q), etapasDe(ctx), lineasQueVe(ctx)]);
      const nombreLinea = new Map(lineas.map((l) => [l.id, l.nombre] as const));
      const contactos = await Promise.all(
        hallados.map(async (c) => {
          const chats = await chatsDe(ctx, c.telefono);
          const { data: lect } = chats.length ? await db.from('siguelo_ia_lecturas').select('resumen, interes').eq('conversacion_id', chats[0].id).maybeSingle() : { data: null };
          return {
            contacto_id: c.id,
            nombre: c.nombre,
            telefono: `+${digitos(c.telefono)}`,
            etapa: etapas.find((e) => e.id === c.etapa_id)?.nombre ?? null,
            chats: chats.map((x) => ({ numero: nombreLinea.get(x.linea_id), ultima_actividad: fecha(x.ultima_actividad) })),
            resumen_ia: lect?.resumen ?? null,
            le_interesa: lect?.interes ?? null,
          };
        }),
      );
      return { encontrados: contactos.length, contactos };
    },
  },
  {
    name: 'ver_chat',
    title: 'Leer el chat de un cliente',
    description: 'Los últimos mensajes de un cliente (lo que escribió él, lo que le respondió la IA o una persona). Si tiene chat en varios números, el más reciente (o el del "numero" que digas).',
    inputSchema: { type: 'object', properties: { ...CONTACTO, numero: NUMERO, cantidad: { type: 'number', description: `Cuántos mensajes (por defecto 30, máximo ${MAX_MENSAJES_CHAT}).` } } },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const c = await contactoDe(ctx, a);
      const linea = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      const chats = (await chatsDe(ctx, c.telefono)).filter((x) => !linea || x.linea_id === linea.id);
      if (!chats.length) falla(linea ? `No tiene chat con ${linea.nombre}.` : 'No tiene chat en tus números.');
      const chat = chats[0];
      const n = Math.min(MAX_MENSAJES_CHAT, Math.max(1, Math.round(Number(a.cantidad) || 30)));
      const [{ data: msgs }, lineas, { data: lect }] = await Promise.all([
        db.from('mensajes').select('remitente, tipo, contenido, creado_en, agente_id').eq('conversacion_id', chat.id).order('creado_en', { ascending: false }).limit(n),
        lineasQueVe(ctx),
        db.from('siguelo_ia_lecturas').select('resumen, interes, sin_respuestas').eq('conversacion_id', chat.id).maybeSingle(),
      ]);
      const quien = (r: string, agente: string | null) => (r === 'cliente' ? 'cliente' : agente ? 'persona del negocio' : 'negocio (IA, bot o automático)');
      return {
        cliente: c.nombre || `+${digitos(c.telefono)}`,
        telefono: `+${digitos(c.telefono)}`,
        numero: lineas.find((l) => l.id === chat.linea_id)?.nombre,
        otros_numeros: chats.slice(1).map((x) => lineas.find((l) => l.id === x.linea_id)?.nombre),
        resumen_ia: lect?.resumen ?? null,
        la_ia_le_responde: lect?.sin_respuestas ? 'no (apagada para este cliente)' : 'sí',
        mensajes: (msgs || [])
          .reverse()
          .map((m) => ({ de: quien(m.remitente, m.agente_id), cuando: fecha(m.creado_en), texto: m.contenido || `[${m.tipo}]`, ...(m.contenido && m.tipo !== 'texto' ? { tipo: m.tipo } : {}) })),
      };
    },
  },
  {
    name: 'mandar_mensaje',
    title: 'Escribirle a un cliente',
    description:
      'Le escribe YA a una persona por un número del CRM (queda en su chat, a tu nombre). Solo cuando el usuario lo pida: muéstrale antes el texto y a quién, y espera que diga que sí. Para escribirle a muchos, usa crear_masivo.',
    inputSchema: { type: 'object', properties: { ...CONTACTO, numero: NUMERO, texto: { type: 'string' }, imagen_url: { type: 'string', description: 'Opcional: link https de una imagen (el texto va como leyenda).' } }, required: ['texto'] },
    ejecutar: async (ctx, a) => {
      const msg = texto(a.texto);
      if (!msg) falla('Falta el texto.');
      const img = texto(a.imagen_url) || null;
      if (img && !/^https:\/\//.test(img)) falla('El link de la imagen tiene que empezar con https://');
      const c = await contactoDe(ctx, a);
      let linea = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      const chats = await chatsDe(ctx, c.telefono);
      if (!linea) {
        if (!chats.length) falla('No tiene chat en tus números: di por cuál número escribirle ("numero").');
        const l = (await lineasQueVe(ctx)).find((x) => x.id === chats[0].linea_id)!;
        linea = l;
      }
      if (!veLinea(ctx.yo, linea.id)) falla('No tienes acceso a ese número.');
      const tel = chats.find((x) => x.linea_id === linea!.id)?.contacto_telefono || digitos(c.telefono);
      const convId = await chatParaEscribir(linea.id, tel);
      await enviarAhora(ctx, linea.id, tel, convId, msg, img);
      return { ok: true, a: c.nombre || `+${digitos(tel)}`, por: linea.nombre };
    },
  },
  {
    name: 'cambiar_etapa',
    title: 'Cambiar de etapa a un cliente',
    description: 'Pasa a un cliente a otra etapa del embudo (por ejemplo "Venta Ganada" si ya se inscribió). Pasarlo a una etapa perdida hace que no reciba más mensajes automáticos.',
    inputSchema: { type: 'object', properties: { ...CONTACTO, etapa: { type: 'string', description: 'Nombre de la etapa (ver ver_numeros).' } }, required: ['etapa'] },
    ejecutar: async (ctx, a) => {
      const c = await contactoDe(ctx, a);
      if (!c.id) falla('Ese teléfono todavía no es un contacto.');
      const etapas = await etapasDe(ctx);
      const n = normalizarTexto(texto(a.etapa));
      const exacta = etapas.filter((e) => normalizarTexto(e.nombre) === n);
      const parecidas = exacta.length ? exacta : etapas.filter((e) => normalizarTexto(e.nombre).includes(n));
      if (parecidas.length !== 1) falla(`${parecidas.length ? 'Hay varias etapas parecidas' : 'No encuentro esa etapa'}. Las etapas: ${etapas.map((e) => e.nombre).join(', ')}.`);
      const destino = parecidas[0];
      const antes = etapas.find((e) => e.id === c.etapa_id)?.nombre ?? 'sin etapa';
      if (destino.id === c.etapa_id) return { ok: true, nota: `Ya estaba en "${destino.nombre}".` };
      await cambiarEtapa(ctx.usuario.empresa_id, c.id, destino);
      await registrar(ctx.usuario.empresa_id, c.id, 'etapa', `${c.nombre || 'Cliente'}: de "${antes}" a "${destino.nombre}" (desde Claude)`);
      return { ok: true, cliente: c.nombre, de: antes, a: destino.nombre };
    },
  },
  {
    name: 'agregar_nota',
    title: 'Agregar una nota a un cliente',
    description: 'Deja una nota en la ficha del cliente (la ve el equipo en el CRM).',
    inputSchema: { type: 'object', properties: { ...CONTACTO, nota: { type: 'string' } }, required: ['nota'] },
    ejecutar: async (ctx, a) => {
      const nota = texto(a.nota).slice(0, 2000);
      if (!nota) falla('Falta la nota.');
      const c = await contactoDe(ctx, a);
      if (!c.id) falla('Ese teléfono todavía no es un contacto.');
      const { error } = await db.from('notas').insert({ contacto_id: c.id, autor_id: ctx.usuario.id, texto: nota });
      if (error) falla(`No se pudo guardar: ${error.message}`);
      return { ok: true, cliente: c.nombre };
    },
  },
  {
    name: 'ia_para_cliente',
    title: 'Prender o apagar la IA para un cliente',
    description: 'Que la IA del CRM deje de responderle a un cliente (por ejemplo, porque lo atiende una persona) o que vuelva a responderle. Es por chat (en ese número).',
    inputSchema: { type: 'object', properties: { ...CONTACTO, numero: NUMERO, responde: { type: 'boolean', description: 'true: la IA le responde · false: no le responde.' } }, required: ['responde'] },
    ejecutar: async (ctx, a) => {
      if (typeof a.responde !== 'boolean') falla('Falta "responde" (true o false).');
      const c = await contactoDe(ctx, a);
      const linea = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      const chat = (await chatsDe(ctx, c.telefono)).find((x) => !linea || x.linea_id === linea.id);
      if (!chat) falla('No tiene chat en ese número.');
      const { data: hay } = await db.from('siguelo_ia_lecturas').select('conversacion_id').eq('conversacion_id', chat!.id).maybeSingle();
      const cambio = { sin_respuestas: a.responde === false };
      const { error } = hay
        ? await db.from('siguelo_ia_lecturas').update(cambio).eq('conversacion_id', chat!.id)
        : await db.from('siguelo_ia_lecturas').insert({ conversacion_id: chat!.id, empresa_id: ctx.usuario.empresa_id, contacto_id: c.id || null, linea_id: chat!.linea_id, ...cambio });
      if (error) falla(`No se pudo: ${error.message}`);
      return { ok: true, cliente: c.nombre || `+${digitos(c.telefono)}`, la_ia_le_responde: a.responde };
    },
  },
];
