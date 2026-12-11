import { normalizeMessageContent, type WAMessage } from '@whiskeysockets/baileys';
import { db, todas } from './db.js';
import { recortarTexto } from './textos.js';

// Clientes que llegan por anuncios (sección 57). Cada chat que llega desde un anuncio queda anotado con su
// número, para saber cuántos clientes trae cada número desde Facebook, Instagram o TikTok.
// - "anuncio": WhatsApp trae el dato del anuncio "Click to WhatsApp" de Meta (Facebook o Instagram).
// - "frase": el mensaje trae una de tus frases del anuncio (el mensaje que el anuncio deja escrito). Sirve
//   cuando WhatsApp no manda el dato y para TikTok (que nunca lo manda).

// 'QR / banner': un QR impreso (banner, volante, desfile) que abre WhatsApp con un mensaje ya escrito.
export const REDES = ['Facebook Ads', 'Instagram Ads', 'TikTok Ads', 'QR / banner'] as const;
export type Red = (typeof REDES)[number];
export type Frase = { texto: string; red: Red };
export type DatoAnuncio = { red: Red; anuncio: string | null; anuncio_id: string | null };

// Los textos que WhatsApp deja escritos cuando el cliente toca "Enviar mensaje" en un anuncio sin mensaje
// propio, y los que la gente escribe al venir de uno. Siempre se reconocen, además de tus frases; solo
// cuentan si inician el chat (ver esInicioDeChat), así un "quiero más información" a mitad de una charla no cuenta.
export const FRASES_COMUNES: Frase[] = [
  'Quiero más información',
  'Me pueden dar más información',
  'Puedes darme más información',
  'Puedo obtener más información',
  'Más información sobre esto',
  'Vi su anuncio',
  'Vi tu anuncio',
  'Vi el anuncio',
  'Vi su publicación',
  'Vi tu publicación',
  'Vi su publicidad',
].map((texto) => ({ texto, red: 'Facebook Ads' as Red }));

const MIN = 60_000;
// Un mismo chat cuenta una vez por día (el cliente que vuelve a tocar el anuncio al otro día cuenta otra vez).
const REPETIDO_MS = 24 * 60 * MIN;

type Contexto = {
  externalAdReply?: { title?: string | null; body?: string | null; sourceUrl?: string | null; mediaUrl?: string | null; sourceId?: string | null; sourceApp?: string | null; sourceType?: string | null } | null;
  conversionSource?: string | null;
  entryPointConversionSource?: string | null;
  entryPointConversionApp?: string | null;
};

// El dato del anuncio que trae el mensaje (de cualquier tipo: texto, foto, audio…; también dentro de un
// mensaje temporal o de "ver una vez"), o null si no viene de un anuncio.
export function anuncioDelMensaje(msg: Pick<WAMessage, 'message'>): DatoAnuncio | null {
  const m = (normalizeMessageContent(msg.message) || {}) as Record<string, unknown>;
  let ctx: Contexto | null = null;
  for (const v of Object.values(m)) {
    const c = v && typeof v === 'object' ? (v as { contextInfo?: Contexto | null }).contextInfo : null;
    if (c) { ctx = c; break; }
  }
  if (!ctx) return null;
  const ad = ctx.externalAdReply;
  const fuente = `${ctx.conversionSource || ''} ${ctx.entryPointConversionSource || ''}`.toLowerCase();
  if (!ad && !/fb_ads|ctwa|(^|[^a-z])ads?([^a-z]|$)/.test(fuente)) return null;
  const donde = `${ad?.sourceApp || ''} ${ctx.entryPointConversionApp || ''} ${ad?.sourceUrl || ''} ${ad?.mediaUrl || ''}`.toLowerCase();
  const red: Red = donde.includes('instagram') ? 'Instagram Ads' : 'Facebook Ads';
  const titulo = ad?.title?.trim() || (ad?.body?.trim() ? recortarTexto(ad.body.trim(), 80) : '');
  return { red, anuncio: titulo || null, anuncio_id: ad?.sourceId?.trim() || null };
}

// Para comparar frases: sin mayúsculas, tildes, signos ni emojis.
export const normalizarFrase = (t: string) =>
  t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim();

export function fraseQueCoincide(texto: string | null | undefined, frases: Frase[]): Frase | null {
  const t = normalizarFrase(String(texto || ''));
  if (!t) return null;
  return frases.find((f) => { const n = normalizarFrase(f.texto); return n.length >= 4 && ` ${t} `.includes(` ${n} `); }) ?? null;
}

export function limpiarFrases(v: unknown): Frase[] {
  if (!Array.isArray(v)) return [];
  const vistas = new Set<string>();
  const r: Frase[] = [];
  for (const x of v.slice(0, 30)) {
    const texto = String((x as { texto?: unknown })?.texto ?? '').trim().slice(0, 200);
    const red = (REDES as readonly string[]).includes(String((x as { red?: unknown })?.red)) ? ((x as { red: Red }).red) : 'Facebook Ads';
    const n = normalizarFrase(texto);
    if (n.length < 4 || vistas.has(n)) continue;
    vistas.add(n);
    r.push({ texto, red });
  }
  return r;
}

const frasesCache = new Map<string, { frases: Frase[]; leido: number }>();
export function olvidarFrases(): void { frasesCache.clear(); }

export async function frasesDe(empresaId: string): Promise<Frase[]> {
  const c = frasesCache.get(empresaId);
  if (c && Date.now() - c.leido < 2 * MIN) return c.frases;
  // Sin la sección 57 la tabla no existe: no hay frases.
  const { data } = await db.from('siguelo_anuncio_ajustes').select('frases').eq('empresa_id', empresaId).maybeSingle();
  const frases = limpiarFrases(data?.frases);
  frasesCache.set(empresaId, { frases, leido: Date.now() });
  return frases;
}

// Tus frases y las comunes (las tuyas primero: si coinciden las dos, manda la red que elegiste).
export async function frasesParaDetectar(empresaId: string): Promise<Frase[]> {
  const propias = await frasesDe(empresaId);
  const vistas = new Set(propias.map((f) => normalizarFrase(f.texto)));
  return [...propias, ...FRASES_COMUNES.filter((f) => !vistas.has(normalizarFrase(f.texto)))];
}

// Una frase solo cuenta si inicia el chat: el cliente no había escrito en esa conversación el día anterior.
async function esInicioDeChat(conversacionId: string, cuando: string): Promise<boolean> {
  const { count } = await db
    .from('mensajes')
    .select('id', { count: 'exact', head: true })
    .eq('conversacion_id', conversacionId)
    .eq('remitente', 'cliente')
    .gte('creado_en', new Date(Date.parse(cuando) - REPETIDO_MS).toISOString())
    .lt('creado_en', cuando);
  return !count;
}

type Anotar = { empresaId: string; lineaId: string; conversacionId: string; telefono: string; texto: string | null; dato: DatoAnuncio | null; frase: Frase | null; cuando?: string };

// Anota el chat (una vez por día) y, si el contacto todavía no tiene origen, le pone la red.
async function anotar(a: Anotar): Promise<boolean> {
  const red = a.dato?.red ?? a.frase?.red;
  if (!red) return false;
  const cuando = a.cuando ?? new Date().toISOString();
  const { data: antes, error: sinTabla } = await db
    .from('siguelo_anuncio_chats')
    .select('id')
    .eq('conversacion_id', a.conversacionId)
    .gte('creado_en', new Date(Date.parse(cuando) - REPETIDO_MS).toISOString())
    .lte('creado_en', new Date(Date.parse(cuando) + REPETIDO_MS).toISOString())
    .limit(1);
  let { data: contacto } = await db.from('contactos').select('id, origen').eq('empresa_id', a.empresaId).eq('telefono', a.telefono).maybeSingle();
  if (!contacto) {
    // Como antes (whatsapp/origen-anuncio.ts): el contacto se crea con su origen.
    await db.from('contactos').upsert({ empresa_id: a.empresaId, telefono: a.telefono, origen: red }, { onConflict: 'empresa_id,telefono', ignoreDuplicates: true });
    contacto = (await db.from('contactos').select('id, origen').eq('empresa_id', a.empresaId).eq('telefono', a.telefono).maybeSingle()).data;
  }
  if (contacto && !contacto.origen) await db.from('contactos').update({ origen: red }).eq('id', contacto.id).is('origen', null);
  if (sinTabla || antes?.length) return false;
  const { error } = await db.from('siguelo_anuncio_chats').insert({
    empresa_id: a.empresaId,
    linea_id: a.lineaId,
    conversacion_id: a.conversacionId,
    contacto_id: contacto?.id ?? null,
    telefono: a.telefono,
    red,
    como: a.dato ? 'anuncio' : 'frase',
    // En un QR, la frase dice de cuál banner vino (así se ve en "los que más chats trajeron").
    anuncio: a.dato?.anuncio ?? (a.frase?.red === 'QR / banner' ? a.frase.texto : null),
    anuncio_id: a.dato?.anuncio_id ?? null,
    texto: a.texto ? recortarTexto(a.texto, 300) : null,
    creado_en: cuando,
  });
  if (error) throw new Error(error.message);
  return true;
}

// Cada mensaje que llega de un cliente (whatsapp/mensajes-entrantes.ts): ¿viene de un anuncio?
export async function revisarAnuncio(a: { lineaId: string; conversacionId: string; telefono: string; texto: string | null; msg?: Pick<WAMessage, 'message'> }): Promise<boolean> {
  try {
    const dato = a.msg ? anuncioDelMensaje(a.msg) : null;
    const { data: linea } = await db.from('lineas_whatsapp').select('empresa_id').eq('id', a.lineaId).maybeSingle();
    if (!linea?.empresa_id) return false;
    const frase = dato ? null : fraseQueCoincide(a.texto, await frasesParaDetectar(linea.empresa_id));
    if (!dato && !frase) return false;
    // El mensaje ya está guardado: se mira si hubo otro del cliente en el día anterior (un minuto antes de este).
    if (!dato && !(await esInicioDeChat(a.conversacionId, new Date(Date.now() - MIN).toISOString()))) return false;
    return await anotar({ empresaId: linea.empresa_id, lineaId: a.lineaId, conversacionId: a.conversacionId, telefono: a.telefono, texto: a.texto, dato, frase });
  } catch (err) {
    console.error(`[${a.lineaId}] No se pudo anotar el anuncio:`, (err as Error).message);
    return false;
  }
}

// Al guardar frases nuevas: los chats de los últimos días que empezaron con una de ellas también cuentan.
export async function revisarChatsAnteriores(empresaId: string, frases: Frase[], dias = 90): Promise<number> {
  if (!frases.length) return 0;
  const desde = new Date(Date.now() - dias * 24 * 60 * MIN).toISOString();
  const { data: lineas } = await db.from('lineas_whatsapp').select('id').eq('empresa_id', empresaId);
  const idsLineas = (lineas || []).map((l) => l.id);
  if (!idsLineas.length) return 0;
  const convs = await todas<{ id: string; linea_id: string; contacto_telefono: string }>((d, h) =>
    db.from('conversaciones').select('id, linea_id, contacto_telefono').in('linea_id', idsLineas).order('id').range(d, h),
  );
  const deConv = new Map(convs.map((c) => [c.id, c]));
  let anotados = 0;
  const vistos = new Set<string>();
  for (const f of frases) {
    // Una búsqueda por la palabra más larga de la frase; la comparación fina se hace aquí.
    const clave = normalizarFrase(f.texto).split(' ').sort((x, y) => y.length - x.length)[0];
    if (!clave || clave.length < 3) continue;
    // Cada vocal (y la ñ) como comodín: así encuentra "información" e "informacion".
    const patron = clave.replace(/[aeiouñ]/g, '_');
    const mensajes = await todas<{ conversacion_id: string; contenido: string | null; creado_en: string }>((d, h) =>
      db.from('mensajes').select('conversacion_id, contenido, creado_en').eq('remitente', 'cliente').gte('creado_en', desde).ilike('contenido', `%${patron}%`).order('creado_en').range(d, h),
    );
    for (const m of mensajes) {
      const c = deConv.get(m.conversacion_id);
      if (!c || vistos.has(c.id) || !fraseQueCoincide(m.contenido, [f])) continue;
      if (!(await esInicioDeChat(c.id, m.creado_en))) continue;
      vistos.add(c.id);
      if (await anotar({ empresaId, lineaId: c.linea_id, conversacionId: c.id, telefono: c.contacto_telefono, texto: m.contenido, dato: null, frase: f, cuando: m.creado_en })) anotados++;
    }
  }
  return anotados;
}

export type ReporteAnuncios = {
  total: number;
  por_red: Record<string, number>;
  numeros: { linea_id: string; numero: string; chats_nuevos: number; de_anuncios: number; por_red: Record<string, number>; ganados: number }[];
  anuncios: { anuncio: string; red: string; chats: number }[];
};

// Cuántos clientes llegaron por anuncios en un período, por número, por red y por anuncio; y cuántos de
// ellos ya compraron o se inscribieron (oportunidad ganada).
export async function reporteAnuncios(empresaId: string, lineas: { id: string; nombre: string }[], desde: string, hasta: string): Promise<ReporteAnuncios> {
  const ids = lineas.map((l) => l.id);
  const filas = ids.length
    ? await todas<{ linea_id: string | null; conversacion_id: string | null; contacto_id: string | null; red: string; anuncio: string | null; creado_en: string }>((d, h) =>
        db.from('siguelo_anuncio_chats').select('linea_id, conversacion_id, contacto_id, red, anuncio, creado_en').eq('empresa_id', empresaId).in('linea_id', ids).gte('creado_en', desde).lte('creado_en', hasta).order('creado_en').range(d, h),
      )
    : [];
  const contactos = [...new Set(filas.map((f) => f.contacto_id).filter((x): x is string => !!x))];
  const ganados = new Set<string>();
  for (let i = 0; i < contactos.length; i += 200) {
    const { data } = await db.from('oportunidades').select('contacto_id').eq('empresa_id', empresaId).eq('estado', 'ganada').in('contacto_id', contactos.slice(i, i + 200));
    (data || []).forEach((o) => ganados.add(o.contacto_id));
  }
  const contar = (xs: { red: string }[]) => xs.reduce<Record<string, number>>((r, x) => ({ ...r, [x.red]: (r[x.red] ?? 0) + 1 }), {});
  // Un chat cuenta una vez en el período (aunque haya vuelto a tocar el anuncio otro día).
  const unaVez = <T extends { conversacion_id: string | null; contacto_id: string | null }>(xs: T[]) => {
    const vistos = new Set<string>();
    return xs.filter((x) => { const k = x.conversacion_id ?? x.contacto_id ?? Math.random().toString(); if (vistos.has(k)) return false; vistos.add(k); return true; });
  };
  const unicos = unaVez(filas);
  const numeros = await Promise.all(
    lineas.map(async (l) => {
      const suyos = unicos.filter((f) => f.linea_id === l.id);
      const { count } = await db.from('conversaciones').select('id', { count: 'exact', head: true }).eq('linea_id', l.id).gte('creado_en', desde).lte('creado_en', hasta);
      return { linea_id: l.id, numero: l.nombre, chats_nuevos: count ?? 0, de_anuncios: suyos.length, por_red: contar(suyos), ganados: new Set(suyos.filter((f) => f.contacto_id && ganados.has(f.contacto_id)).map((f) => f.contacto_id)).size };
    }),
  );
  const porAnuncio = new Map<string, { anuncio: string; red: string; chats: number }>();
  for (const f of unicos) {
    if (!f.anuncio) continue;
    const k = `${f.red}|${f.anuncio}`;
    porAnuncio.set(k, { anuncio: f.anuncio, red: f.red, chats: (porAnuncio.get(k)?.chats ?? 0) + 1 });
  }
  return {
    total: unicos.length,
    por_red: contar(unicos),
    numeros,
    anuncios: [...porAnuncio.values()].sort((a, b) => b.chats - a.chats).slice(0, 30),
  };
}
