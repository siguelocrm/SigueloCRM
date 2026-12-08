import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { HORA } from '../horario.js';
import { registrar } from '../registro.js';
import { llamar } from './config.js';
import { negociosDeEmpresa, numeroAviso, reglasDelNumero, telefonoAvisosDe } from '../negocios.js';
import type { IaRow, SalidaRow } from '../tipos.js';
import { recortarTexto } from '../textos.js';

// Lo que le pides al CRM desde tu WhatsApp personal (el de los avisos), además de responder con R12:
//   - "pendientes" (o "pendientes de Quillacollo"): las preguntas que todavía esperan tu respuesta, en un
//     solo mensaje, con sus códigos. Así no tienes que buscarlas entre los avisos de cada número.
//   - "mándale los horarios al 70000000", "envíale la bienvenida a 591…", "dile al 7… que mañana no hay
//     clases": el CRM le manda a ese cliente la respuesta rápida, la regla del bot (por ejemplo la
//     bienvenida) o el mensaje que pediste, desde el número de su chat, y te confirma.

type Config = { ia: IaRow; clave: string; zona: string };
const normal = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Te responde por el mismo número por el que le escribiste (sin el encabezado de avisos).
async function responderte(c: Config, lineaDueno: string, telDueno: string, referencia: 'pendientes' | 'orden', texto: string): Promise<void> {
  const tel = numeroAviso(telDueno);
  if (tel.length < 7) return;
  await db.from('siguelo_ia_salida').insert({ empresa_id: c.ia.empresa_id, linea_id: lineaDueno, telefono: tel, origen: 'aviso', referencia, contenido: texto, vence: new Date().toISOString() });
}

// ¿Este número es el principal de avisos? (ve todo). Si no, solo lo de los negocios cuyos avisos le llegan.
async function negociosQueVe(c: Config, telDueno: string): Promise<{ todo: boolean; negocios: Set<string> }> {
  const yo = numeroAviso(telDueno).slice(-8);
  const principal = numeroAviso(c.ia.avisos?.telefono).slice(-8);
  const negocios = await negociosDeEmpresa(c.ia.empresa_id);
  const suyos = negocios.filter((n) => telefonoAvisosDe(c.ia.avisos?.telefono, n).slice(-8) === yo);
  return { todo: principal.length >= 7 && principal === yo, negocios: new Set(suyos.map((n) => n.id)) };
}

// ---------- "pendientes" ----------

const PIDE_PENDIENTES = /^\s*¿?\s*(?:mis\s+|las\s+)?(?:preguntas\s+)?pendientes?\b|^\s*¿?\s*qu[eé]\s+(?:tengo\s+)?pendientes?/i;

export const pidePendientes = (t: string) => PIDE_PENDIENTES.test(t);

const hace = (iso: string) => {
  const min = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return min < 60 ? `hace ${min} min` : min < 48 * 60 ? `hace ${Math.round(min / 60)} h` : `hace ${Math.round(min / 1440)} días`;
};

export async function listarPendientes(c: Config, lineaDueno: string, texto: string, telDueno: string): Promise<void> {
  const [{ data: preguntas }, negocios, { data: lineas }, ve] = await Promise.all([
    db
      .from('siguelo_ia_preguntas')
      .select('codigo, nombre, telefono, pregunta, negocio_id, linea_id, creado_en')
      .eq('empresa_id', c.ia.empresa_id)
      .eq('estado', 'esperando')
      .gte('creado_en', new Date(Date.now() - 72 * HORA).toISOString())
      .order('creado_en', { ascending: false })
      .limit(200),
    negociosDeEmpresa(c.ia.empresa_id),
    db.from('lineas_whatsapp').select('id, nombre').eq('empresa_id', c.ia.empresa_id),
    negociosQueVe(c, telDueno),
  ]);
  const nombreLinea = new Map((lineas || []).map((l) => [l.id, l.nombre || ''] as const));
  const nombreNegocio = new Map(negocios.map((n) => [n.id, n.nombre] as const));
  // "pendientes de Quillacollo": solo las de ese número o negocio.
  const filtro = normal(texto.replace(PIDE_PENDIENTES, '').replace(/[?¿!.]/g, '').replace(/\b(de|del|en|la|el|los|las|numero|sucursal)\b/gi, '').trim());
  const donde = (p: { negocio_id: string | null; linea_id: string }) => `${nombreLinea.get(p.linea_id) || ''} ${p.negocio_id ? nombreNegocio.get(p.negocio_id) || '' : ''}`;
  const lista = (preguntas || [])
    .filter((p) => ve.todo || (!!p.negocio_id && ve.negocios.has(p.negocio_id)))
    .filter((p) => !filtro || normal(donde(p)).includes(filtro));
  if (!lista.length) {
    await responderte(c, lineaDueno, telDueno, 'pendientes', filtro ? `✅ No tienes preguntas pendientes de "${filtro}".` : '✅ No tienes preguntas pendientes. ¡Todo al día!');
    return;
  }
  const MAX = 15;
  const filas = lista.slice(0, MAX).map((p) => {
    const quien = p.nombre || `+${String(p.telefono).split('@')[0]}`;
    const lugar = nombreLinea.get(p.linea_id) || (p.negocio_id && nombreNegocio.get(p.negocio_id)) || '';
    return `*R${p.codigo}* · ${quien}${lugar ? ` — ${lugar}` : ''} · ${hace(p.creado_en)}\n   "${recortarTexto(String(p.pregunta || '').replace(/\s+/g, ' '), 160)}"`;
  });
  const total = lista.length;
  await responderte(
    c,
    lineaDueno,
    telDueno,
    'pendientes',
    `📋 *Pendientes${filtro ? ` de "${filtro}"` : ''}* (${total}):\n\n${filas.join('\n\n')}${total > MAX ? `\n\n…y ${total - MAX} más (escribe "pendientes" y el nombre del número para verlas por número).` : ''}\n\nRespóndeme *R${lista[0].codigo} tu respuesta*.`,
  );
}

// ---------- "mándale … al 7…" ----------

// Una orden para mandarle algo a un cliente: un verbo de enviar/decir y un número de teléfono.
const VERBO = /\b(m[aá]nd[aá]?(?:le|les)?|env[ií][aá]?(?:le|les)?|p[aá]sa(?:le|les)|escr[ií]be(?:le|les)|d[ií](?:le|les)|activ[aá](?:le|les)?|comp[aá]rte(?:le|les))\b/i;
export const telefonoEn = (t: string): string | null => {
  const m = /(?:\+?\s*591[\s-]?)?\b[67](?:[\s-]?\d){7}\b|\+?\b\d(?:[\s-]?\d){9,13}\b/.exec(t);
  if (!m) return null;
  return numeroAviso(m[0].replace(/\D/g, ''));
};
// Empieza con el verbo ("mándale…", "dile al 7… que…") y el número va antes de un "que": así "dile que
// llame al 70000000" (la respuesta para un cliente) no se toma como una orden para ese número.
export const esOrden = (t: string) => {
  const inicio = t.trim();
  const verbo = VERBO.exec(inicio);
  return !!verbo && verbo.index === 0 && !!telefonoEn(inicio.split(/\bque\b/i)[0]);
};
// En la respuesta a un R12: "R12 mándale los horarios" (mandar algo guardado, no escribirle tu respuesta).
export const pideMandarAlgo = (t: string) => /^\s*(m[aá]nd[aá]?(?:le|les)?|env[ií][aá]?(?:le|les)?|p[aá]sa(?:le|les)|activ[aá](?:le|les)?|comp[aá]rte(?:le|les))\b/i.test(t);

type Destino = { telefono: string; linea_id: string | null; conversacion_id: string | null; contacto_id: string | null; nombre: string | null };

// Ejecuta una orden. Con "destino" (la respuesta a un R12), el cliente ya se sabe.
export async function ejecutarOrden(c: Config, lineaDueno: string, texto: string, telDueno: string, destino?: Destino): Promise<boolean> {
  const empresaId = c.ia.empresa_id;
  const ve = await negociosQueVe(c, telDueno);
  const negocios = await negociosDeEmpresa(empresaId);
  const { data: lineasTodas } = await db.from('lineas_whatsapp').select('id, nombre').eq('empresa_id', empresaId);
  const { data: lineasNeg } = await db.from('siguelo_lineas').select('linea_id, negocio_id').eq('empresa_id', empresaId);
  const negocioDe = new Map((lineasNeg || []).map((l) => [l.linea_id, l.negocio_id] as const));
  // Un encargado de sucursal solo manda desde los números de su negocio.
  const lineas = (lineasTodas || []).filter((l) => ve.todo || ve.negocios.has(negocioDe.get(l.id) ?? ''));
  if (!lineas.length) {
    await responderte(c, lineaDueno, telDueno, 'orden', 'No tienes ningún número del CRM a tu cargo para mandar mensajes.');
    return true;
  }

  // El cliente y desde qué número: el de su chat más reciente (en tus números), o el que pidas.
  const telefono = destino?.telefono ?? telefonoEn(texto)!;
  const { data: chats } = await db
    .from('conversaciones')
    .select('id, linea_id, contacto_nombre, ultima_actividad')
    .eq('contacto_telefono', telefono)
    .in('linea_id', lineas.map((l) => l.id))
    .order('ultima_actividad', { ascending: false })
    .limit(5);

  const [{ data: respuestas }, { data: reglas }] = await Promise.all([
    db.from('respuestas_rapidas').select('id, titulo, tipo, contenido, media_url, partes').eq('empresa_id', empresaId).order('titulo'),
    // Con '*': "disparador" (la bienvenida) no está en los tipos de esta parte del servidor.
    db.from('respuestas_automaticas').select('*').eq('empresa_id', empresaId).eq('activo', true),
  ]);
  const rr = respuestas || [];
  const bots = (reglas || []) as unknown as { id: string; nombre: string | null; palabra_clave: string; disparador?: string | null }[];
  const listaR = rr.map((r, i) => `r${i + 1}: ${r.titulo}`).join('\n') || '(ninguna)';
  const listaB = bots.map((b, i) => `b${i + 1}: ${b.nombre || b.palabra_clave}${b.disparador === 'primer_mensaje' || b.disparador === 'primer_mensaje_del_dia' ? ' (es la bienvenida)' : ''}`).join('\n') || '(ninguna)';
  const listaL = lineas.map((l, i) => `l${i + 1}: ${l.nombre}${negocioDe.get(l.id) ? ` (${negocios.find((n) => n.id === negocioDe.get(l.id))?.nombre ?? ''})` : ''}`).join('\n');
  const e = c.ia.estilo;
  const r = await llamar(c, [
    {
      role: 'system',
      content: `Eres el asistente del CRM de WhatsApp de un negocio. El dueño te escribe desde su WhatsApp una orden para mandarle algo a un cliente. Entiende qué quiere mandarle:
- Una o varias RESPUESTAS RÁPIDAS (por su título; "los horarios", "la información", "el QR", "precios"…).
- Una REGLA DEL BOT (por ejemplo "la bienvenida", "el bot de bienvenida").
- Un mensaje escrito ("dile que…", "avísale que…"): escríbelo tú para el cliente, corto, tono ${e?.tono || 'amable'}, ${e?.trato === 'usted' ? 'de usted' : 'tuteando'}, sin inventar nada que el dueño no dijo.
- Si nombra un número del negocio ("desde Quillacollo"), su id en "linea".
Si no se entiende qué mandar (o lo que pide no existe en las listas), "entendido": false y en "duda" pregúntale en una línea qué quiere mandar.

RESPUESTAS RÁPIDAS (id: título):
${listaR}

REGLAS DEL BOT (id: nombre):
${listaB}

NÚMEROS DEL NEGOCIO (id: nombre):
${listaL}

Responde SOLO con JSON: {"entendido": true o false, "respuestas": ["r1"], "bot": "b1" o "", "texto": "mensaje para el cliente o vacío", "linea": "l1" o "", "duda": ""}`,
    },
    { role: 'user', content: texto },
  ]);
  if (!r.ok) {
    await responderte(c, lineaDueno, telDueno, 'orden', `No pude entender tu pedido ahora (${r.mensaje}). Inténtalo de nuevo en un rato.`);
    return true;
  }
  const j = r.json as { entendido?: unknown; respuestas?: unknown; bot?: unknown; texto?: unknown; linea?: unknown; duda?: unknown };
  const porId = <T,>(lista: T[], prefijo: string, id: unknown): T | undefined => {
    const m = new RegExp(`^${prefijo}(\\d+)$`).exec(String(id || '').trim());
    return m ? lista[Number(m[1]) - 1] : undefined;
  };
  const elegidasR = [...new Set(Array.isArray(j.respuestas) ? j.respuestas : [])].map((id) => porId(rr, 'r', id)).filter((x): x is (typeof rr)[number] => !!x);
  const bot = porId(bots, 'b', j.bot);
  const mensaje = typeof j.texto === 'string' ? j.texto.trim() : '';
  if (j.entendido === false || (!elegidasR.length && !bot && !mensaje)) {
    const duda = typeof j.duda === 'string' && j.duda.trim() ? j.duda.trim() : '¿Qué le mando? Por ejemplo: *mándale los horarios al 70000000*.';
    await responderte(c, lineaDueno, telDueno, 'orden', `🤔 ${duda}`);
    return true;
  }
  const pedida = porId(lineas, 'l', j.linea);
  const linea = pedida?.id ?? destino?.linea_id ?? chats?.[0]?.linea_id ?? (lineas.some((l) => l.id === lineaDueno) ? lineaDueno : lineas[0].id);
  const nombreLinea = lineas.find((l) => l.id === linea)?.nombre ?? 'tu número';
  // La regla del bot tiene que valer para ese número (las de un negocio solo salen por sus números).
  if (bot && !(await reglasDelNumero([bot], linea)).length) {
    await responderte(c, lineaDueno, telDueno, 'orden', `"${bot.nombre || bot.palabra_clave}" es de otro negocio: no sale por ${nombreLinea}. Dime desde qué número mandarlo (por ejemplo "…desde Cercado").`);
    return true;
  }
  const chat = destino?.conversacion_id && destino.linea_id === linea ? destino.conversacion_id : chats?.find((x) => x.linea_id === linea)?.id ?? null;
  const { data: contacto } = destino?.contacto_id
    ? { data: { id: destino.contacto_id, nombre: destino.nombre } }
    : await db.from('contactos').select('id, nombre').eq('empresa_id', empresaId).eq('telefono', telefono).maybeSingle();

  const lote = randomUUID();
  const base = {
    empresa_id: empresaId,
    conversacion_id: chat,
    contacto_id: contacto?.id ?? null,
    linea_id: linea,
    telefono,
    vence: new Date().toISOString(),
    estado: 'pendiente' as const,
    aprobado: true, // lo pediste tú: sale aunque el cliente escriba mientras tanto
    lote,
  };
  const filas: Partial<SalidaRow>[] = [];
  if (mensaje) filas.push({ ...base, origen: 'respuesta', referencia: 'orden', tipo: 'texto', contenido: mensaje, orden: 0 });
  const tipoDe = (t: string) => (['texto', 'imagen', 'pdf', 'documento', 'audio'].includes(t) ? t : 'texto') as SalidaRow['tipo'];
  for (const q of elegidasR) {
    const partes = [{ tipo: q.tipo, contenido: q.contenido, media_url: q.media_url }, ...(Array.isArray(q.partes) ? q.partes : [])];
    for (const m of partes) {
      if (!m.media_url && !String(m.contenido || '').trim()) continue;
      filas.push({ ...base, origen: 'respuesta_rapida', referencia: q.id, tipo: m.media_url ? tipoDe(m.tipo) : 'texto', contenido: m.contenido || '', media_url: m.media_url, orden: filas.length });
    }
  }
  if (bot) filas.push({ ...base, origen: 'bot', referencia: bot.id, contenido: `Activa "${bot.nombre || bot.palabra_clave}" del bot`, orden: filas.length });
  const { error } = await db.from('siguelo_ia_salida').insert(filas.map((f) => ({ tipo: 'texto' as const, ...f })), { defaultToNull: false });
  const quien = contacto?.nombre || destino?.nombre || chats?.[0]?.contacto_nombre || `+${telefono}`;
  if (error) {
    await responderte(c, lineaDueno, telDueno, 'orden', `No pude dejarlo listo para enviar (${error.message}).`);
    return true;
  }
  const que = [
    mensaje && `"${recortarTexto(mensaje, 120)}"`,
    ...elegidasR.map((q) => `la respuesta rápida "${q.titulo}"`),
    bot && `"${bot.nombre || bot.palabra_clave}" del bot`,
  ].filter(Boolean);
  await responderte(c, lineaDueno, telDueno, 'orden', `✅ Listo: le mando a *${quien}*${quien.startsWith('+') ? '' : ` (+${telefono})`} desde *${nombreLinea}*: ${que.join(', ')}.${chats?.some((x) => x.linea_id === linea) ? '' : ' (Es un chat nuevo en ese número.)'}`);
  await registrar(empresaId, contacto?.id ?? null, 'ia', `Por orden tuya desde WhatsApp, se le manda a ${quien} desde ${nombreLinea}: ${que.join(', ')}.`);
  return true;
}
