import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { HORA, MIN } from '../horario.js';
import { registrar } from '../registro.js';
import { llamar } from './config.js';
import { negociosDeEmpresa, numeroAviso, telefonoAvisosDe } from '../negocios.js';
import type { IaRow } from '../tipos.js';
import { recortarTexto } from '../textos.js';
import { transcribirAudios } from './audios.js';
import { conversar } from './asistente.js';
import { ejecutarOrden, esOrden, listarPendientes, pideMandarAlgo, pidePendientes } from './ordenes.js';

// Lo que la IA no sabe te lo pregunta por WhatsApp con un código ("R12"). Cuando
// le respondes "R12 tu respuesta" (o solo tu respuesta, si hay una sola pregunta
// esperando) desde tu WhatsApp personal, la IA le escribe al cliente con eso, lo
// guarda en "Lo que aprendió" de ese negocio (así le responde sola a los demás
// clientes) y te confirma. Los códigos son los mismos que los de Redes sociales.

type Config = { ia: IaRow; clave: string; zona: string };
const digitos = (t: string | null | undefined) => String(t || '').replace(/\D/g, '');
const recortar = (t: string, n: number) => recortarTexto(t, n);

// Crea la pregunta y devuelve su código (null si falta pegar el SQL).
export async function crearPregunta(
  c: Config,
  // aprender: false en avisos que no son una pregunta (un reclamo, un pago, pide hablar con una persona):
  // tu respuesta le llega al cliente pero no queda en "Lo que aprendió".
  datos: { conversacion_id: string; contacto_id: string | null; linea_id: string; negocio_id: string | null; telefono: string; nombre: string; pregunta: string; aprender?: boolean },
): Promise<number | null> {
  const { data: codigo, error } = await db.rpc('siguelo_redes_codigo', {});
  if (error || !codigo) return null;
  const { aprender, ...resto } = datos;
  const { error: e } = await db
    .from('siguelo_ia_preguntas')
    .insert({ empresa_id: c.ia.empresa_id, codigo, ...resto, ...(aprender === false ? { aprender: false } : {}), pregunta: recortar(datos.pregunta.trim() || '(sin texto)', 500) });
  return e ? null : codigo;
}

// El mensaje para el cliente con lo que dijo el dueño (si la IA falla, va lo que escribiste tal cual).
// Sin código ("verificar"), primero se revisa que tu mensaje de verdad responda la pregunta (no un "hola").
// Retoma la pregunta con naturalidad ("Justo me confirmaron sobre lo que me preguntaste de…") y tiene en
// cuenta lo que se habló mientras tanto (la IA siguió la conversación).
async function redactar(c: Config, negocio: string, pregunta: string, respuesta: string, verificar: boolean, conversacion = ''): Promise<string | null> {
  const e = c.ia.estilo;
  const r = await llamar(c, [
    {
      role: 'system',
      content: `Eres el asistente de WhatsApp de "${negocio}". Un cliente necesitaba algo que solo el dueño podía responder (una pregunta, un pedido, un reclamo o un pago); le dijiste que lo ibas a consultar y el dueño te dijo qué responderle. Escribe el mensaje para el cliente con eso, sin inventar nada más.
- Empieza retomando su pregunta con naturalidad, como quien acaba de averiguarlo (por ejemplo: "¡Justo me confirmaron sobre lo que me preguntaste de los horarios del sábado! …"). Nombra el tema en pocas palabras para que entienda a qué te refieres.
- Si después de su pregunta la conversación siguió con otra cosa, primero dale esta respuesta y, si corresponde, retoma en una frase corta lo que venían hablando. No repitas lo que ya se le dijo.
Tono ${e?.tono || 'amable'}, ${e?.trato === 'usted' ? 'trata de usted' : 'tutea'}, ${e?.emojis === 'no' ? 'sin emojis' : 'pocos emojis'}, corto. Responde SOLO con JSON: {${verificar ? '"es_respuesta": true o false (false si el mensaje del dueño NO responde lo que preguntó el cliente: un saludo, un "ok", otra cosa), ' : ''}"respuesta": "texto para el cliente"}`,
    },
    { role: 'user', content: `Lo que preguntó el cliente: ${pregunta}\nRespuesta del dueño: ${respuesta}${conversacion ? `\n\nLo último de la conversación (lo más reciente abajo):\n${conversacion}` : ''}` },
  ]);
  if (verificar && (!r.ok || r.json.es_respuesta !== true)) return null;
  const texto = r.ok && typeof r.json.respuesta === 'string' ? r.json.respuesta.trim() : '';
  return texto || respuesta;
}

// Al número que te escribió (el general o el de avisos de un negocio).
async function confirmar(c: Config, lineaId: string, texto: string, telDueno: string): Promise<void> {
  const tel = numeroAviso(telDueno);
  if (tel.length < 7) return;
  await db.from('siguelo_ia_salida').insert({ empresa_id: c.ia.empresa_id, linea_id: lineaId, telefono: tel, origen: 'aviso', referencia: 'respuesta', contenido: `• ${texto}`, vence: new Date().toISOString() });
}

// ¿Parece una pregunta para el asistente (datos, cuántos, resumen...) y no la respuesta a un cliente?
const pareceConsulta = (t: string) => /\?|^\s*(cu[aá]nt|qu[eé]\b|cu[aá]l|c[oó]mo|d[aá]me|p[aá]same|mand[aá]me|resumen|datos|reporte|informe|compar)/i.test(t);
// "ok", "gracias", un emoji: no se responde nada.
const esAcuse = (t: string) => /^(?:\s*(?:ok|okey|okay|gracias|muchas gracias|mil gracias|listo|ya|dale|perfecto|bien|genial|excelente|super|súper|👍|🙏|👌|✅|😊|🙌|❤️)[\s.,!¡]*)+$/iu.test(t);

// Un mensaje tuyo (desde tu número personal): si responde a una pregunta, se usa.
// Devuelve true si era para un cliente (con código, o la respuesta a la única pregunta esperando).
export async function usarRespuesta(c: Config, lineaDueno: string, texto: string, telDueno: string): Promise<boolean> {
  const limpio = texto.trim();
  if (!limpio) return true;
  const cod = /^\s*R\s?(\d{1,6})\b[\s:.,-]*([\s\S]+)$/i.exec(limpio);
  let p: { id: string; codigo: number; conversacion_id: string | null; contacto_id: string | null; linea_id: string; negocio_id: string | null; telefono: string; nombre: string | null; pregunta: string; aprender?: boolean } | null = null;
  let respuesta = '';
  if (cod) {
    const { data } = await db.from('siguelo_ia_preguntas').select('*').eq('empresa_id', c.ia.empresa_id).eq('codigo', Number(cod[1])).eq('estado', 'esperando').maybeSingle();
    p = data;
    respuesta = cod[2].trim();
  } else {
    // Sin código: solo si hay una sola pregunta esperando (de WhatsApp y de Redes).
    const [{ data: wa }, { data: redes }] = await Promise.all([
      db.from('siguelo_ia_preguntas').select('*').eq('empresa_id', c.ia.empresa_id).eq('estado', 'esperando').gte('creado_en', new Date(Date.now() - 24 * HORA).toISOString()).order('creado_en', { ascending: false }).limit(20),
      db.from('siguelo_redes_comentarios').select('id').eq('empresa_id', c.ia.empresa_id).eq('accion', 'preguntado').limit(1),
    ]);
    // Solo las preguntas de los negocios cuyos avisos llegan a este número.
    const negocios = await negociosDeEmpresa(c.ia.empresa_id);
    const deEsteNumero = (wa || []).filter((q) => {
      const n = negocios.find((x) => x.id === q.negocio_id);
      return telefonoAvisosDe(c.ia.avisos?.telefono, n).slice(-8) === numeroAviso(telDueno).slice(-8);
    });
    if (deEsteNumero.length === 1 && !redes?.length && limpio.length > 2) {
      p = deEsteNumero[0];
      respuesta = limpio;
    } else if (deEsteNumero.length > 1 && !pareceConsulta(limpio) && !esAcuse(limpio)) {
      await confirmar(c, lineaDueno, `Tengo ${deEsteNumero.length} preguntas esperando: respóndeme con el código, por ejemplo *R${deEsteNumero[0].codigo} tu respuesta*.`, telDueno);
      return true;
    }
  }
  if (cod && !p) {
    // Un código que ya no espera respuesta: antes no se decía nada y no sabías si había salido.
    const { data: vieja } = await db.from('siguelo_ia_preguntas').select('estado, nombre, telefono').eq('empresa_id', c.ia.empresa_id).eq('codigo', Number(cod[1])).maybeSingle();
    const quien = vieja ? vieja.nombre || `+${String(vieja.telefono).split('@')[0]}` : '';
    await confirmar(
      c,
      lineaDueno,
      vieja?.estado === 'respondida'
        ? `R${cod[1]} ya estaba respondida (a *${quien}* ya le llegó una respuesta, quizás de otro encargado). No le mandé nada más.`
        : `No encuentro la pregunta R${cod[1]}. Revisa el número del código (está en el aviso que te llegó).`,
      telDueno,
    );
    return true;
  }
  if (!p || !respuesta) return false;

  // "R12 mándale los horarios": se le manda la respuesta rápida o la regla del bot que pediste (no se aprende).
  if (cod && pideMandarAlgo(respuesta) && p.conversacion_id) {
    await ejecutarOrden(c, lineaDueno, respuesta, telDueno, { telefono: p.telefono, linea_id: p.linea_id, conversacion_id: p.conversacion_id, contacto_id: p.contacto_id, nombre: p.nombre });
    await db.from('siguelo_ia_preguntas').update({ estado: 'respondida', respuesta, respondido_en: new Date().toISOString() }).eq('id', p.id);
    return true;
  }

  const { data: negocio } = p.negocio_id ? await db.from('siguelo_negocios').select('nombre').eq('id', p.negocio_id).maybeSingle() : { data: null };
  // Lo último del chat, para que la respuesta encaje con lo que se habló mientras tanto.
  const { data: ultimos } = p.conversacion_id
    ? await db.from('mensajes').select('remitente, contenido').eq('conversacion_id', p.conversacion_id).order('creado_en', { ascending: false }).limit(8)
    : { data: null };
  const conversacion = (ultimos || [])
    .filter((m) => (m.contenido || '').trim())
    .reverse()
    .map((m) => `${m.remitente === 'cliente' ? 'Cliente' : 'Negocio'}: ${recortar(String(m.contenido), 300)}`)
    .join('\n');
  const mensaje = await redactar(c, negocio?.nombre ?? 'el negocio', p.pregunta, respuesta, !cod, conversacion);
  if (!mensaje) return false; // sin código y no era la respuesta: puede ser una pregunta para el asistente
  if (p.conversacion_id) {
    await db.from('siguelo_ia_salida').insert({
      empresa_id: c.ia.empresa_id,
      conversacion_id: p.conversacion_id,
      contacto_id: p.contacto_id,
      linea_id: p.linea_id,
      telefono: p.telefono,
      origen: 'respuesta',
      tipo: 'texto',
      referencia: `dueno:${p.codigo}`,
      contenido: mensaje,
      estado: 'pendiente',
      aprobado: true, // lo respondiste tú: sale aunque el cliente haya escrito otra cosa
      lote: randomUUID(),
      orden: 0,
      vence: new Date().toISOString(),
    });
    // Ya no "necesita que lo veas".
    const { data: lec } = await db.from('siguelo_ia_lecturas').select('atencion').eq('conversacion_id', p.conversacion_id).maybeSingle();
    if (lec?.atencion && !lec.atencion.hecho) await db.from('siguelo_ia_lecturas').update({ atencion: { ...lec.atencion, hecho: Date.now() } }).eq('conversacion_id', p.conversacion_id);
  }
  await db.from('siguelo_ia_preguntas').update({ estado: 'respondida', respuesta, respondido_en: new Date().toISOString() }).eq('id', p.id);
  // Aprende (solo de las preguntas): la próxima vez le responde sola a cualquier cliente de ese negocio.
  const { error: errAprende } =
    p.aprender === false ? { error: true } : await db.from('siguelo_aprendido').insert({ empresa_id: c.ia.empresa_id, negocio_id: p.negocio_id, pregunta: p.pregunta, respuesta });
  const quien = p.nombre || `+${p.telefono.split('@')[0]}`;
  await confirmar(c, lineaDueno, `✅ R${p.codigo}: le respondí a *${quien}*: "${recortar(mensaje, 160)}".${errAprende ? '' : ' Lo aprendí para responderle a los demás.'}`, telDueno);
  await registrar(c.ia.empresa_id, p.contacto_id, 'ia', `IA le respondió a ${quien} con lo que dijiste (R${p.codigo}): "${recortar(mensaje, 100)}"${errAprende ? '' : ' · lo aprendió'}.`);
  return true;
}

// Lo que le preguntas al asistente desde tu WhatsApp ("¿cuántos escribieron hoy en Cercado?"):
// responde por el mismo número, con los datos de toda tu cuenta. Solo desde tu número principal
// (IA → Ajustes → Avisos); el de un encargado de sucursal no ve los datos de las demás.
async function preguntarAlAsistente(c: Config, lineaDueno: string, texto: string, telDueno: string): Promise<void> {
  const principal = numeroAviso(c.ia.avisos?.telefono);
  if (principal.length < 7 || principal.slice(-8) !== numeroAviso(telDueno).slice(-8)) {
    await confirmar(c, lineaDueno, 'Las preguntas sobre los datos solo se responden al número principal de avisos (IA → Ajustes → Avisos).', telDueno);
    return;
  }
  const r = await conversar(c, null, texto, 'whatsapp');
  const tel = numeroAviso(telDueno);
  // Si preguntaba por lo que tiene que responder, que sepa cómo pedir la lista con los códigos.
  const pista = /\b(respond|contest|pendiente|aclarar|atender)/i.test(texto) ? '\n\n💡 Para la lista de preguntas con su código (R12) para responder, escríbeme *pendientes* (o *pendientes de Quillacollo*).' : '';
  const contenido = r.ok ? `🤖 ${r.mensaje.texto}${r.mensaje.acciones?.length ? '\n\n(Te dejé los cambios listos en el CRM: IA → Asistente → "Aplicar".)' : ''}${pista}` : `🤖 No pude responderte ahora: ${r.mensaje}`;
  await db.from('siguelo_ia_salida').insert({ empresa_id: c.ia.empresa_id, linea_id: lineaDueno, telefono: tel, origen: 'aviso', referencia: 'asistente', contenido, vence: new Date().toISOString() });
  await registrar(c.ia.empresa_id, null, 'ia', `Asistente por WhatsApp: "${recortar(texto, 100)}" → "${recortar(r.ok ? r.mensaje.texto : r.mensaje, 120)}"`);
}

// Los mensajes nuevos de tu número personal en esta conversación.
export async function leerDueno(c: Config, conversacionId: string, lineaId: string, desde: string | null, telDueno: string): Promise<void> {
  const { data: mensajes } = await db
    .from('mensajes')
    .select('id, remitente, contenido, tipo, media_url, creado_en')
    .eq('conversacion_id', conversacionId)
    .eq('remitente', 'cliente')
    .gt('creado_en', desde ?? new Date(Date.now() - 30 * MIN).toISOString())
    .order('creado_en')
    .limit(10);
  // También puedes responder con una nota de voz ("R12, dile que sí hay cupo"): se pasa a texto.
  await transcribirAudios(c.clave, c.ia.empresa_id, null, mensajes || []);
  // Lo que no era para un cliente va junto al asistente (por si lo mandaste en varios mensajes).
  const preguntas: string[] = [];
  for (const m of mensajes || []) {
    if ((m.tipo !== 'texto' && m.tipo !== 'audio') || !m.contenido?.trim()) continue;
    const t = String(m.contenido);
    // "pendientes": tus preguntas sin responder, en un solo mensaje.
    if (pidePendientes(t)) {
      await listarPendientes(c, lineaId, t, telDueno);
      continue;
    }
    // "mándale los horarios al 70000000": se lo manda a ese cliente.
    if (!/^\s*R\s?\d/i.test(t) && esOrden(t)) {
      await ejecutarOrden(c, lineaId, t, telDueno);
      continue;
    }
    const paraCliente = await usarRespuesta(c, lineaId, String(m.contenido), telDueno);
    if (!paraCliente && !esAcuse(m.contenido)) preguntas.push(m.contenido.trim());
  }
  if (preguntas.length) await preguntarAlAsistente(c, lineaId, preguntas.join('\n'), telDueno).catch((err) => console.error('Asistente por WhatsApp:', (err as Error).message));
}
