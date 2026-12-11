import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { HORA, MIN, ajustar, fechaDe, instante } from '../horario.js';
import { registrar } from '../registro.js';
import { cambiarEtapa } from '../motor.js';
import { etapasDelEmbudo, negocioDeLinea, otrosNegocios, lineaDeNegocio, reglasDelNumero, telefonoAvisosDe, numerosDeAvisos } from '../negocios.js';
import { llamar } from './config.js';
import { cursosConQR, pagoEnCurso } from '../pagos/inscripcion.js';
import { formatoMonto } from '../pagos/comprobante.js';
import { configClub, datosClubParaIA } from '../club/club.js';
import { familiaParaIA } from '../club/consultas.js';
import { datosAulaParaIA } from '../aula/aula.js';
import { aprendidoDe, textoAprendido } from '../redes/redes.js';
import { AQUI, armarMensajes, validarResultado, type DatosContexto, type LineaConversacion, type ResultadoIA } from './contexto.js';
import { desempaquetar, empaquetar, linkDeMapa } from './ubicacion.js';
import { crearPregunta, leerDueno } from './dueno.js';
import { textoParaIA, transcribirAudios } from './audios.js';
import { agendarReunion, duracionDe, huecosLibres, reunionDe, reunionesActivas, textoReunion, type Hueco } from './reuniones.js';
import { bienvenidaHasta, fueEnviadoPorCRM } from '../../whatsapp/mensajes-enviados-por-crm.js';
import type { CursoRow, EtapaVentaRow, IaRow, LecturaRow, NegocioRow, PorLeerRow, SalidaRow, TipoAviso } from '../tipos.js';
import { jidDestino, pareceLid } from '../../whatsapp/destino.js';
import { obtenerSesion } from '../../whatsapp/sesiones.js';
import { cortar, recortarTexto, lineaSecretaria, secretariasDe } from '../textos.js';

// La IA lee cada conversación cuando el cliente termina de escribir y, con la
// ficha del negocio de ese número: mueve de etapa, anota lo que necesita que
// lo veas, te avisa, y responde (o deja la respuesta para que la apruebes) con
// respuestas rápidas, el link de un grupo o el pase a otra sucursal. Lo que
// manda lo envía salida.ts. Es contenido/ia.js de la extensión, en el servidor.

type Config = { ia: IaRow; clave: string; zona: string };

const QUIETO_SEG = 20; // deja que el cliente termine de escribir (suelen mandar varios mensajes)
const NO_RESPONDER_VIEJOS_MS = 2 * HORA; // no se contestan mensajes viejos
const REPETIR_AVISO_MS = 6 * HORA; // el mismo tipo de aviso del mismo cliente, como mucho cada 6 h
const ESPERA_REPETIR_MS = 2 * MIN; // el "déjame consultarlo": no dos veces seguidas en 2 min (así el cliente nunca queda sin nada)
// Ya le dijo que lo está consultando y no hay otra cosa que decirle: un "sigo consultándolo" corto, como mucho
// cada 15 min (así no queda sin respuesta, pero tampoco se le repite lo mismo en cada mensaje).
export const SIGO_CONSULTANDO_MS = 15 * MIN;
const sigoConsultando = (trato?: string) => `Sigo consultándolo 🙏 Apenas tenga la respuesta ${trato === 'usted' ? 'le' : 'te'} escribo.`;
const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() || 0 : 0);
const digitos = (t: string | null | undefined) => String(t || '').replace(/\D/g, '');

// ¿Es tu WhatsApp personal (el de los avisos)? A ese nunca le responde la IA.
const esNumeroPersonal = (telefono: string, personal: string) => {
  const a = digitos(telefono.split('@')[0]);
  const b = digitos(personal);
  return b.length >= 7 && a.length >= 7 && (a.endsWith(b) || b.endsWith(a));
};

// El número real de un chat guardado con el ID interno de WhatsApp (LID), si WhatsApp lo sabe; si no, el mismo.
async function telefonoReal(lineaId: string, telefono: string): Promise<string> {
  const d = digitos(telefono.split('@')[0]);
  if (!pareceLid(d)) return telefono;
  const sesion = obtenerSesion(lineaId);
  if (!sesion) return telefono;
  const jid = await jidDestino(sesion.sock, d).catch(() => '');
  return jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : telefono;
}

const formatear = (iso: string, zona: string) =>
  new Intl.DateTimeFormat('es', { timeZone: zona, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

// Respuestas rápidas del negocio (las de todos y las suyas) que este cliente todavía no recibió.
async function respuestasDisponibles(empresaId: string, negocioId: string, yaEnviadas: Set<string>) {
  const [{ data: respuestas }, { data: asignadas }, cuando] = await Promise.all([
    // Con '*': "partes" (los mensajes que siguen) existe recién con la sección 44 del SQL.
    db.from('respuestas_rapidas').select('*').eq('empresa_id', empresaId).order('titulo'),
    db.from('siguelo_respuesta_negocio').select('respuesta_id, negocio_id'),
    cuandoDe(empresaId, 'respuesta'),
  ]);
  const de = new Map<string, string[]>();
  for (const a of asignadas || []) de.set(a.respuesta_id, [...(de.get(a.respuesta_id) || []), a.negocio_id]);
  return (respuestas || [])
    .filter((r) => !yaEnviadas.has(r.id) && (!de.get(r.id)?.length || de.get(r.id)!.includes(negocioId)))
    .map((r) => ({ ...r, cuando: cuando.get(r.id) || '' }));
}

// Lo que dice una respuesta rápida, con los mensajes que siguen (para que la IA sepa qué manda).
const contenidoCompleto = (r: { contenido: string; partes?: { tipo: string; contenido: string }[] }) =>
  [r.contenido, ...(Array.isArray(r.partes) ? r.partes.map((p) => (p.tipo !== 'texto' ? `[${p.tipo}] ${p.contenido || ''}` : p.contenido).trim()) : [])].filter(Boolean).join(' / ');

// "Cuándo la usa la IA" de cada respuesta rápida o regla del bot (sin la última versión del SQL, ninguno).
async function cuandoDe(empresaId: string, tipo: 'respuesta' | 'bot'): Promise<Map<string, string>> {
  const { data, error } = await db.from('siguelo_cuando_ia').select('item_id, cuando').eq('empresa_id', empresaId).eq('tipo', tipo);
  if (error) return new Map();
  return new Map((data || []).filter((x) => x.cuando.trim()).map((x) => [x.item_id, x.cuando.trim()] as const));
}

// Reglas y flujos del bot de este número que la IA puede activar: los que tienen "cuándo",
// y no se le activaron a este cliente en las últimas 24 h.
async function botsDisponibles(empresaId: string, lineaId: string, conversacionId: string) {
  const cuando = await cuandoDe(empresaId, 'bot');
  if (!cuando.size) return [];
  const [{ data: reglas }, { data: usados }] = await Promise.all([
    db.from('respuestas_automaticas').select('id, nombre, palabra_clave, tipo, flujo, pasos').eq('empresa_id', empresaId).eq('activo', true).in('id', [...cuando.keys()]),
    db.from('siguelo_ia_salida').select('referencia').eq('conversacion_id', conversacionId).eq('origen', 'bot').in('estado', ['pendiente', 'enviando', 'enviado']).gte('creado_en', new Date(Date.now() - 24 * HORA).toISOString()),
  ]);
  const ya = new Set((usados || []).map((x) => x.referencia));
  const delNumero = await reglasDelNumero(reglas || [], lineaId);
  return delNumero.filter((r) => !ya.has(r.id)).map((r) => ({ id: r.id, nombre: r.nombre || r.palabra_clave, cuando: cuando.get(r.id)! }));
}

// ¿Hay un flujo del bot esperando la respuesta de este cliente? Entonces contesta el bot, no la IA.
async function flujoEsperando(conversacionId: string): Promise<boolean> {
  const { data } = await db.from('bot_sesiones').select('actualizado_en').eq('conversacion_id', conversacionId).maybeSingle();
  return !!data && Date.now() - ms(data.actualizado_en) < 24 * HORA;
}

// ¿El bot de bienvenida respondió el último mensaje del cliente? (El cliente no volvió a escribir después
// de la bienvenida: 5 s de margen por si manda dos mensajes seguidos.) Se mira lo que sabe el servidor
// (al momento, incluso durante la demora del bot) y, después de un reinicio, lo guardado (sección 49).
const MARGEN_BIENVENIDA_MS = 5_000;
async function bienvenidaDespues(conversacionId: string, ultimoCliente: string): Promise<boolean> {
  const cliente = ms(ultimoCliente);
  const enMemoria = bienvenidaHasta(conversacionId);
  if (enMemoria !== null) return cliente <= enMemoria + MARGEN_BIENVENIDA_MS;
  const { data: delBot } = await db
    .from('mensajes')
    .select('id, creado_en')
    .eq('conversacion_id', conversacionId)
    .eq('remitente', 'agente')
    .gte('creado_en', new Date(cliente - 10 * MIN).toISOString())
    .order('creado_en', { ascending: false })
    .limit(10);
  if (!delBot?.length) return false;
  const { data: origen, error } = await (db as unknown as { from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => { eq: (c: string, v: string) => PromiseLike<{ data: { mensaje_id: string }[] | null; error: unknown }> } } } })
    .from('siguelo_mensaje_origen')
    .select('mensaje_id')
    .in('mensaje_id', delBot.map((m) => m.id))
    .eq('detalle', 'bienvenida');
  if (error || !origen?.length) return false;
  const ultima = Math.max(...delBot.filter((m) => origen.some((o) => o.mensaje_id === m.id)).map((m) => ms(m.creado_en)));
  return cliente <= ultima + MARGEN_BIENVENIDA_MS;
}

// Lo que ya se le mandó (o está por mandarse) a este cliente: cada respuesta rápida y cada grupo, una sola vez.
async function referenciasEnviadas(contactoId: string | null, conversacionId: string): Promise<Set<string>> {
  const consulta = db.from('siguelo_ia_salida').select('referencia').in('origen', ['respuesta_rapida', 'grupo']).in('estado', ['pendiente', 'enviando', 'enviado']);
  const { data } = contactoId ? await consulta.eq('contacto_id', contactoId) : await consulta.eq('conversacion_id', conversacionId);
  return new Set((data || []).map((x) => x.referencia).filter((x): x is string => !!x));
}

// Cursos con QR de pago de este negocio (Fase 5). El QR de cada uno, como mucho cada 6 h al mismo cliente.
async function cursosDisponibles(empresaId: string, negocioId: string, conversacionId: string): Promise<CursoRow[]> {
  const cursos = await cursosConQR(empresaId, negocioId);
  if (!cursos.length) return [];
  const { data } = await db
    .from('siguelo_ia_salida')
    .select('referencia')
    .eq('conversacion_id', conversacionId)
    .eq('origen', 'qr')
    .in('estado', ['pendiente', 'enviando', 'enviado'])
    .gte('creado_en', new Date(Date.now() - 6 * HORA).toISOString());
  const ya = new Set((data || []).map((x) => x.referencia));
  return cursos.filter((k) => !ya.has(k.id));
}
// Sin precio fijo (club o aula), el precio sale de esos sistemas: no se le dice "Bs 0" a la IA.
const precioDe = (k: CursoRow) =>
  Number(k.precio) > 0 ? formatoMonto(k.precio, k.moneda) : k.aula ? 'el precio del plan del Aula virtual que elija' : k.club ? 'la mensualidad según los cursos que tome (sistema del club)' : 'precio a consultar';
const cursosCortos = (cursos: CursoRow[]) => cursos.map((k) => ({ id: k.id, nombre: k.nombre, precio: precioDe(k) }));
// Un curso que es un plan de tu agencia: con lo que incluye y cuánto dura (para que la IA lo explique).
async function conPlanes(cursos: CursoRow[]) {
  const ids = [...new Set(cursos.map((k) => k.plan_id).filter((x): x is string => !!x))];
  const { data: planes } = ids.length ? await db.from('siguelo_planes').select('*').in('id', ids) : { data: [] };
  return cursosCortos(cursos).map((k, i) => {
    const p = (planes || []).find((x) => x.id === cursos[i].plan_id);
    if (!p) return k;
    const dura = p.duracion_dias % 30 === 0 ? `${p.duracion_dias / 30} ${p.duracion_dias === 30 ? 'mes' : 'meses'}` : `${p.duracion_dias} días`;
    return { ...k, precio: `${k.precio} por ${dura}${p.incluye.length ? `; incluye: ${p.incluye.join(', ')}` : ''}${p.con_crm ? '; incluye su acceso a la plataforma (CRM de WhatsApp con IA), que le llega apenas paga' : ''}` };
  });
}

// ¿Por qué no responde sola ahora? ('' si puede)
async function motivoSinAuto(c: Config, conversacionId: string, ultimaPersona: number): Promise<string> {
  if (c.ia.modo !== 'automatico') return 'modo para aprobar';
  if (ultimaPersona && Date.now() - ultimaPersona < c.ia.pausa_si_escribes_min * MIN) return `le escribió una persona hace menos de ${c.ia.pausa_si_escribes_min} min`;
  const inicioHoy = new Date(instante(fechaDe(Date.now(), c.zona), '00:00', c.zona)).toISOString();
  const contar = (filtro: (q: any) => any) =>
    filtro(db.from('siguelo_ia_salida').select('id', { count: 'exact', head: true }).eq('origen', 'respuesta').eq('estado', 'enviado').gte('cerrado_en', inicioHoy)).then(
      (r: { count: number | null }) => r.count ?? 0,
    );
  if ((await contar((q) => q.eq('conversacion_id', conversacionId))) >= c.ia.max_por_cliente_dia) return `ya recibió ${c.ia.max_por_cliente_dia} respuestas de la IA hoy`;
  if ((await contar((q) => q.eq('empresa_id', c.ia.empresa_id))) >= c.ia.max_respuestas_dia) return `se llegó al máximo de ${c.ia.max_respuestas_dia} respuestas de la IA hoy`;
  return '';
}

type Contexto = {
  c: Config;
  fila: PorLeerRow;
  lectura: LecturaRow;
  negocio: NegocioRow;
  nombre: string;
  contacto: { id: string; nombre: string | null; etapa_id: string | null; etapa_actualizada_en?: string | null } | null;
  etapas: EtapaVentaRow[];
  respuestas: Awaited<ReturnType<typeof respuestasDisponibles>>;
  otros: NegocioRow[];
  cursos: CursoRow[];
  bots: Awaited<ReturnType<typeof botsDisponibles>>;
  clienteUltimo: boolean;
  ultimaPersona: number;
  // Lo último que escribió el cliente (para la pregunta que te llega por WhatsApp).
  preguntaCliente: string;
  // Lo pidió una persona con el botón "Responder con IA" de la bandeja: responde sí o sí, al momento.
  forzado: boolean;
  // "Responder los que quedaron sin respuesta" (IA → Ponerse al día): responde aunque el mensaje sea
  // de hace más de 2 horas (llegó mientras el número estaba desconectado o restringido). Los demás frenos sí aplican.
  atrasado: boolean;
  // Reuniones virtuales: los horarios que vio la IA y la que quedó agendada en esta lectura.
  huecos: Hueco[];
  reunion: { texto: string; enlace: string } | null;
  // La pregunta de este chat que ya te llegó (R12) y todavía no respondiste: no se repite el "déjame consultarlo"
  // ni se crea otro código cada vez que el cliente escribe.
  consultando: { id: string; codigo: number; pregunta: string } | null;
};

async function encolarAviso(x: Contexto, tipo: TipoAviso, motivo: string): Promise<boolean> {
  const av = x.c.ia.avisos;
  // El número de avisos de este negocio (o el general).
  const telAviso = telefonoAvisosDe(av?.telefono, x.negocio);
  if (!av?.activo || telAviso.length < 7 || !av.tipos?.[tipo]) return false;
  // Una pregunta que solo tú sabes: te llega al momento, con un código para que respondas (R12).
  const esPregunta = tipo === 'pregunta';
  // Ya te llegó la pregunta de este cliente y no la respondiste: lo nuevo que escribe se suma a esa misma
  // pregunta (el mismo código) y te avisa como mucho cada 10 minutos, solo si escribió algo con contenido.
  if (x.consultando && (esPregunta || tipo === 'fuera')) {
    const nuevo = x.preguntaCliente.trim();
    const p = x.consultando;
    if (nuevo && !p.pregunta.includes(nuevo)) {
      p.pregunta = recortarTexto(`${p.pregunta}\nDespués escribió: ${nuevo}`, 500);
      await db.from('siguelo_ia_preguntas').update({ pregunta: p.pregunta }).eq('id', p.id);
    }
    if (nuevo.length < 12 || Date.now() - (x.lectura.avisado[tipo] || 0) < 10 * MIN) return false;
    x.lectura.avisado = { ...x.lectura.avisado, [tipo]: Date.now() };
    const telC = digitos(x.fila.telefono.split('@')[0]);
    await db.from('siguelo_ia_salida').insert({
      empresa_id: x.c.ia.empresa_id,
      contacto_id: x.contacto?.id ?? null,
      linea_id: av.linea_id || x.fila.linea_id,
      telefono: telAviso,
      origen: 'aviso',
      referencia: tipo,
      contenido: `• *${x.nombre}*${telC ? ` (+${telC})` : ''} — ${x.negocio.nombre}: sigue esperando tu respuesta y escribió: "${recortarTexto(nuevo, 200)}"\n   ↪️ Es la misma consulta: respóndeme *R${p.codigo} tu respuesta*.`,
      vence: new Date().toISOString(),
    });
    return true;
  }
  if (Date.now() - (x.lectura.avisado[tipo] || 0) < (esPregunta ? 3 * MIN : REPETIR_AVISO_MS)) return false;
  x.lectura.avisado = { ...x.lectura.avisado, [tipo]: Date.now() };
  const tel = digitos(x.fila.telefono.split('@')[0]);
  // Todo aviso sobre un cliente trae su código para responderle desde tu WhatsApp. Solo se aprende
  // de las preguntas (lo que no sabía); de un reclamo o un "quiere hablar con una persona", no.
  const aprender = tipo === 'pregunta' || tipo === 'fuera';
  const codigo = await crearPregunta(x.c, {
    conversacion_id: x.fila.conversacion_id,
    contacto_id: x.contacto?.id ?? null,
    linea_id: x.fila.linea_id,
    negocio_id: x.negocio.id,
    telefono: x.fila.telefono,
    nombre: x.nombre,
    pregunta: x.preguntaCliente || motivo,
    aprender,
  });
  await db.from('siguelo_ia_salida').insert({
    empresa_id: x.c.ia.empresa_id,
    contacto_id: x.contacto?.id ?? null,
    linea_id: av.linea_id || x.fila.linea_id,
    telefono: telAviso,
    origen: 'aviso',
    referencia: tipo,
    contenido: `• *${x.nombre}*${tel ? ` (+${tel})` : ''} — ${x.negocio.nombre}: ${motivo}${codigo ? `\n   ↪️ ${aprender ? `Respóndeme *R${codigo} tu respuesta* y se lo digo (y lo aprendo).` : `Para contestarle desde aquí: *R${codigo} tu mensaje*.`}` : ''}`,
    // Lo urgente (una pregunta, pide una persona, está molesto) llega al momento; lo demás se junta.
    vence: new Date(Date.now() + (esPregunta || tipo === 'humano' || tipo === 'molesto' ? 0 : Math.max(0, av.juntar_min || 0) * MIN)).toISOString(),
  });
  return true;
}

// La ubicación como texto con el link (si no se puede mandar el pin).
const textoDeUbicacion = (contenido: string) => {
  const l = desempaquetar(contenido);
  return `📍 ${[l.nombre, l.direccion].filter(Boolean).join(' — ')}\n${linkDeMapa(l.ubicacion)}`;
};

// Arma lo que se le manda al cliente: la respuesta, las respuestas rápidas, el link del grupo y el pase.
async function gestionarRespuesta(x: Contexto, r: ResultadoIA): Promise<string> {
  const { c } = x;
  // Con el botón "Responder con IA" lo pidió una persona: ninguno de estos frenos aplica.
  if (!x.forzado) {
    if (c.ia.modo === 'apagado') return '';
    if (r.no_quiere_mas) return 'no le respondió: no quiere más mensajes';
    if (x.lectura.sin_respuestas) return 'no le respondió: apagaste la IA en este chat';
    const etapa = x.etapas.find((e) => e.id === x.contacto?.etapa_id);
    if (etapa?.tipo === 'perdida') return `no le respondió: está en "${etapa.nombre}"`;
    // Solo si el cliente fue el último en escribir, y hace poco.
    if (!x.clienteUltimo) return 'no le respondió: ya le contestó una persona después de su último mensaje';
    if (!x.atrasado && Date.now() - ms(x.fila.ultimo_cliente) > NO_RESPONDER_VIEJOS_MS) return 'no le respondió: su mensaje es de hace más de 2 horas';
  }

  let texto = r.puede_responder ? r.respuesta : '';
  let espera = false;
  // Si la IA dice que no puede responder, es lo mismo que "no sabe": va el "déjame consultarlo" y te avisa.
  const noSabe = r.necesita_al_dueno || r.no_pudo;
  // Y no deja la conversación ahí: "Mientras tanto, ¿quieres que te pase los horarios?" (para que siga).
  const seguir = !texto && noSabe && (x.forzado || c.ia.si_no_sabe === 'espera') ? r.seguir.trim() : '';
  // Si ya le dijiste que lo estás consultando (y no respondiste), no se le repite: ya lo sabe.
  if (!texto && noSabe && c.ia.texto_espera.trim() && !x.consultando && (x.forzado || (c.ia.si_no_sabe === 'espera' && Date.now() - ms(x.lectura.espera_enviada) > ESPERA_REPETIR_MS))) {
    texto = seguir ? `${c.ia.texto_espera.trim()} ${seguir}` : c.ia.texto_espera.trim();
    espera = true;
  } else if (!texto && seguir) {
    // El "déjame consultarlo" ya salió hace poco: no se repite, pero la conversación sigue.
    texto = seguir;
  } else if (!texto && noSabe && x.consultando && (x.forzado || (c.ia.si_no_sabe === 'espera' && Date.now() - ms(x.lectura.espera_enviada) > SIGO_CONSULTANDO_MS))) {
    // Ya le dijo que lo está consultando y la IA no tiene otra cosa que decirle: no queda sin respuesta.
    texto = sigoConsultando(c.ia.estilo?.trato);
    espera = true;
  }
  // Mientras espera tu respuesta, el cliente puede llamar o escribir a la secretaria de la sucursal
  // (si el negocio tiene su número): así no se queda esperando si no te da tiempo de responder.
  const secretaria = espera ? lineaSecretaria(x.negocio, c.ia.estilo?.trato) : '';
  if (secretaria && !secretariasDe(x.negocio).some((y) => texto.includes(y.telefono))) texto = `${texto}\n\n${secretaria}`;
  const ac = c.ia.acciones;
  const respuestas = ac.respuestas_rapidas ? x.respuestas.filter((rr) => r.respuestas_rapidas.includes(rr.id)) : [];
  const grupo = ac.grupos && r.grupo ? x.negocio.grupos.find((g) => g.id === r.grupo && g.link) : undefined;
  const otro = ac.pases && r.pase ? x.otros.find((n) => n.id === r.pase!.negocio_id) : undefined;
  const lineaOtro = otro ? await lineaDeNegocio(otro.id) : null;
  const curso = r.qr ? x.cursos.find((k) => k.id === r.qr && k.qr_url) : undefined;
  const bot = r.bot ? x.bots.find((b) => b.id === r.bot) : undefined;
  // La ubicación en el mapa: la de este negocio o la de otra sucursal.
  const lugar = r.ubicacion === AQUI ? x.negocio : r.ubicacion ? x.otros.find((n) => n.id === r.ubicacion) : undefined;
  const mapa = lugar?.ubicacion?.trim() ? lugar : undefined;
  const reunion = x.reunion;
  if (!texto && !respuestas.length && !grupo && !curso && !bot && !mapa && !(otro && lineaOtro) && !reunion) {
    if (!noSabe) return `no le respondió: la IA no vio nada que contestar${r.resumen ? ` (${r.resumen})` : ''}`;
    if (x.consultando) return `no le respondió: hace menos de 15 min le dijo que lo sigue consultando (R${x.consultando.codigo}); espera tu respuesta`;
    const yaEspero = c.ia.si_no_sabe === 'espera' && c.ia.texto_espera.trim() && Date.now() - ms(x.lectura.espera_enviada) <= ESPERA_REPETIR_MS;
    return `no le respondió porque no tiene esa información en la ficha${yaEspero ? ' (el "déjame consultarlo" ya se le mandó hace poco)' : c.ia.si_no_sabe === 'avisar' ? ' (en Ajustes está "No responde y te avisa")' : ''}: respóndele tú o agrega el dato en Negocios`;
  }
  if (texto && c.ia.firma.trim() && !texto.includes(c.ia.firma.trim())) texto += `\n${c.ia.firma.trim()}`;

  const motivo = x.forzado ? '' : await motivoSinAuto(c, x.fila.conversacion_id, x.ultimaPersona);
  const estado: SalidaRow['estado'] = motivo ? 'borrador' : 'pendiente';

  // Lo que la IA iba a mandar antes y todavía no salió queda reemplazado.
  await db
    .from('siguelo_ia_salida')
    .update({ estado: 'cancelado', motivo: 'Reemplazada por una respuesta nueva', cerrado_en: new Date().toISOString() })
    .eq('conversacion_id', x.fila.conversacion_id)
    .in('origen', ['respuesta', 'respuesta_rapida', 'grupo', 'qr', 'bot'])
    .in('estado', ['borrador', 'pendiente']);

  const min = Math.min(c.ia.espera_min_seg, c.ia.espera_max_seg);
  const max = Math.max(c.ia.espera_min_seg, c.ia.espera_max_seg);
  // A pedido: sale ya (sin la espera "humana" ni el horario de la IA).
  const vence = x.forzado ? new Date().toISOString() : new Date(ajustar(Date.now() + (min + Math.random() * (max - min)) * 1000, { zona: c.zona, desde: c.ia.desde, hasta: c.ia.hasta })).toISOString();
  const lote = randomUUID();
  const base = {
    empresa_id: c.ia.empresa_id,
    conversacion_id: x.fila.conversacion_id,
    contacto_id: x.contacto?.id ?? null,
    linea_id: x.fila.linea_id,
    telefono: x.fila.telefono,
    vence,
    estado,
    motivo: motivo && motivo !== 'modo para aprobar' ? motivo : null,
    lote,
    base_cliente: x.fila.ultimo_cliente,
    // A pedido sale aunque el cliente o una persona escriban mientras tanto.
    ...(x.forzado ? { aprobado: true } : {}),
  };
  const filas: Partial<SalidaRow>[] = [];
  if (texto) filas.push({ ...base, origen: 'respuesta', tipo: 'texto', contenido: texto, orden: 0, referencia: espera ? 'espera' : null });
  const tipoDe = (t: string) => (['texto', 'imagen', 'pdf', 'documento', 'audio'].includes(t) ? t : 'texto') as SalidaRow['tipo'];
  for (const rr of respuestas) {
    // El primer mensaje y los que siguen, en orden (todos cuentan como esa respuesta rápida).
    const mensajes = [{ tipo: rr.tipo, contenido: rr.contenido, media_url: rr.media_url }, ...(Array.isArray(rr.partes) ? rr.partes : [])];
    for (const m of mensajes) {
      if (!m.media_url && !String(m.contenido || '').trim()) continue;
      filas.push({ ...base, origen: 'respuesta_rapida', referencia: rr.id, tipo: m.media_url ? tipoDe(m.tipo) : 'texto', contenido: m.contenido || '', media_url: m.media_url, orden: filas.length });
    }
  }
  if (grupo) filas.push({ ...base, origen: 'grupo', referencia: grupo.id, contenido: `Aquí tienes el link para unirte a "${grupo.nombre}":\n${grupo.link}`, orden: filas.length });
  if (curso) filas.push({ ...base, origen: 'qr', referencia: curso.id, tipo: 'imagen', media_url: curso.qr_url, contenido: `QR para pagar ${curso.nombre}: ${formatoMonto(curso.precio, curso.moneda)}`, orden: filas.length });
  if (bot) filas.push({ ...base, origen: 'bot', referencia: bot.id, contenido: `Activa "${bot.nombre}" del bot`, orden: filas.length });
  if (reunion?.enlace) filas.push({ ...base, origen: 'respuesta', referencia: 'reunion', contenido: `📅 Tu reunión: ${reunion.texto}\n🔗 Link para conectarte: ${reunion.enlace}`, orden: filas.length });
  if (mapa) filas.push({ ...base, origen: 'respuesta', referencia: 'ubicacion', tipo: 'ubicacion', contenido: empaquetar(mapa.sucursal ? `${mapa.nombre} (${mapa.sucursal})` : mapa.nombre, mapa.direccion, mapa.ubicacion!.trim()), orden: filas.length });
  if (otro && lineaOtro) {
    // Sale por el número del otro negocio, un rato después de la respuesta.
    filas.push({
      ...base,
      conversacion_id: null,
      linea_id: lineaOtro,
      origen: 'pase',
      referencia: otro.id,
      contenido: r.pase!.mensaje,
      orden: filas.length,
      lote: randomUUID(),
      vence: new Date(new Date(vence).getTime() + 30_000).toISOString(),
    });
    if (x.contacto) {
      await db.from('notas').insert({
        contacto_id: x.contacto.id,
        autor_id: null,
        texto: `🤝 Pase de ${x.negocio.nombre} a ${otro.nombre}${estado === 'borrador' ? ' (falta que lo apruebes en IA)' : ''}: ${r.pase!.nota || r.resumen}`,
      });
    }
  }
  // Todas juntas; lo que no se indica toma el valor por defecto de la columna (no NULL).
  const { error } = await db.from('siguelo_ia_salida').insert(filas.map((f) => ({ tipo: 'texto' as const, ...f })), { defaultToNull: false });
  if (error) {
    // Antes se perdía todo en silencio. Ahora se guarda una por una lo que se pueda (la ubicación,
    // si la base no la acepta, va como texto con el link) y el error queda anotado para que lo veas.
    await registrar(c.ia.empresa_id, x.contacto?.id ?? null, 'ia_error', `IA: no se pudo guardar la respuesta para ${x.nombre} (${error.message}). ¿Pegaste completo database/siguelo.sql en Supabase?`);
    let guardadas = 0;
    for (const f of filas) {
      const fila = f.tipo === 'ubicacion' ? { ...f, tipo: 'texto' as const, contenido: textoDeUbicacion(f.contenido ?? '') } : f;
      const { error: e } = await db.from('siguelo_ia_salida').insert(fila);
      if (!e) guardadas++;
      else console.error('IA: no se pudo guardar una parte de la respuesta:', e.message);
    }
    if (!guardadas) return `no le respondió: no se pudo guardar la respuesta (${error.message})`;
  }
  if (espera && estado === 'pendiente') x.lectura.espera_enviada = new Date().toISOString();
  const que = [texto && `"${recortarTexto(texto, 80)}"`, ...respuestas.map((rr) => `"${rr.titulo}"`), grupo && `link de "${grupo.nombre}"`, curso && `QR de "${curso.nombre}"`, bot && `activa "${bot.nombre}" del bot`, reunion?.enlace && 'link de la reunión', mapa && `ubicación de ${mapa.nombre}`, otro && `pase a ${otro.nombre}`]
    .filter(Boolean)
    .join(' + ');
  return estado === 'pendiente' ? `respondiendo: ${que}` : `respuesta lista para que la apruebes${base.motivo ? ` (${base.motivo})` : ''}: ${que}`;
}

// Aplica lo que decidió la IA. Devuelve lo que hizo (para el registro).
async function aplicar(x: Contexto, r: ResultadoIA): Promise<string[]> {
  const { c } = x;
  const hechos: string[] = [];
  const ac = c.ia.acciones;
  const actual = x.etapas.find((e) => e.id === x.contacto?.etapa_id);
  // Si una palabra o una frase tuya acaba de moverlo (Fase 4), la IA no lo cambia.
  const { data: seg } = x.contacto ? await db.from('siguelo_seguimientos').select('deshacer').eq('contacto_id', x.contacto.id).maybeSingle() : { data: null };
  const movidoReciente = !!seg?.deshacer && Date.now() - seg.deshacer.ts < 10 * MIN;
  if (x.contacto && actual?.tipo !== 'perdida' && !movidoReciente) {
    if (r.no_quiere_mas && ac.no_quiere_mas) {
      const destino = x.etapas.find((e) => e.tipo === 'perdida');
      if (destino) {
        await cambiarEtapa(c.ia.empresa_id, x.contacto.id, destino);
        x.contacto.etapa_id = destino.id;
        hechos.push(`pasó a "${destino.nombre}" (no quiere más mensajes)`);
      }
    } else if (ac.mover_etapa && r.etapa && r.etapa !== x.contacto.etapa_id) {
      const destino = x.etapas.find((e) => e.id === r.etapa);
      if (destino && destino.tipo !== 'perdida') {
        await cambiarEtapa(c.ia.empresa_id, x.contacto.id, destino);
        x.contacto.etapa_id = destino.id;
        hechos.push(`pasó a "${destino.nombre}"`);
      }
    }
  }
  // Si no sabe o no puede responder, siempre queda para que lo veas y te avisa (aunque la IA no escriba el motivo).
  const noSabe = r.necesita_al_dueno || (r.no_pudo && x.clienteUltimo);
  const motivo = r.motivo || (noSabe ? `No supo qué responderle${r.resumen ? `: ${r.resumen}` : ''}` : '');
  if ((noSabe || r.aviso) && motivo) {
    x.lectura.atencion = { tipo: r.aviso || 'pregunta', motivo, ts: Date.now(), hecho: null };
    hechos.push(`para que lo veas: ${motivo}`);
    const tipoAviso = r.aviso || (noSabe ? 'pregunta' : null);
    if (tipoAviso && (await encolarAviso(x, tipoAviso, motivo))) hechos.push('aviso a tu WhatsApp');
  }
  // El cliente confirmó un horario de reunión: queda la cita (con recordatorios) y la actividad en tu Agenda.
  if (r.reunion) {
    const hueco = x.huecos.find((h) => String(h.inicio) === r.reunion);
    const cfg = x.negocio.reuniones;
    if (hueco && cfg && x.contacto) {
      const hecho = await agendarReunion(c.ia.empresa_id, x.contacto.id, hueco, x.nombre, cfg.enlace?.trim() || undefined);
      const texto = textoReunion(hueco.inicio, c.zona);
      if (hecho.ok) {
        x.reunion = { texto, enlace: cfg.enlace?.trim() || '' };
        hechos.push(`${hecho.reprogramada ? 'cambió su reunión para' : 'agendó una reunión virtual'} el ${texto}`);
        await avisarReunion(x, texto, hecho.reprogramada, r);
      } else hechos.push(`no se pudo agendar la reunión del ${texto}: ${hecho.mensaje}`);
    }
  }
  const rta = await gestionarRespuesta(x, r);
  if (rta) hechos.push(rta);
  return hechos;
}

// Te avisa a tu WhatsApp de la reunión agendada, con lo que necesitas para prepararla.
async function avisarReunion(x: Contexto, cuando: string, reprogramada: boolean, r: ResultadoIA): Promise<void> {
  const av = x.c.ia.avisos;
  const tel = telefonoAvisosDe(av?.telefono, x.negocio);
  if (!av?.activo || tel.length < 7) return;
  const numero = digitos(x.fila.telefono.split('@')[0]);
  const cfg = x.negocio.reuniones;
  const filas = [
    `📅 *${reprogramada ? 'Reunión cambiada' : 'Reunión agendada'}*: *${x.nombre}*${numero ? ` (+${numero})` : ''} — ${x.negocio.nombre}: el ${cuando} (${cfg ? duracionDe(cfg) : 30} min). Quedó en tu Agenda y le llegan sus recordatorios.`,
    r.resumen && `   📝 ${r.resumen}`,
    r.interes && `   🎯 Le interesa: ${r.interes}`,
    x.preguntaCliente && `   💬 Lo último que dijo: "${recortarTexto(x.preguntaCliente, 200)}"`,
    cfg?.enlace?.trim() && `   🔗 ${cfg.enlace.trim()}`,
  ].filter(Boolean);
  await db.from('siguelo_ia_salida').insert({
    empresa_id: x.c.ia.empresa_id,
    contacto_id: x.contacto?.id ?? null,
    linea_id: av.linea_id || x.fila.linea_id,
    telefono: tel,
    origen: 'aviso',
    referencia: 'reunion',
    contenido: `• ${filas.join('\n')}`,
    vence: new Date().toISOString(),
  });
}

// Lee una conversación. ok: false si falló la IA; hecho: lo que hizo (o por qué no respondió).
type Leido = { ok: boolean; hecho: string };
async function leer(c: Config, fila: PorLeerRow, forzado = false, atrasado = false): Promise<Leido> {
  const empresaId = c.ia.empresa_id;
  const { data: previa } = await db.from('siguelo_ia_lecturas').select('*').eq('conversacion_id', fila.conversacion_id).maybeSingle();
  const lectura: LecturaRow = previa ?? {
    conversacion_id: fila.conversacion_id,
    empresa_id: empresaId,
    contacto_id: fila.contacto_id,
    linea_id: fila.linea_id,
    leido_hasta: null,
    fallos: 0,
    reintentar_en: null,
    resumen: null,
    interes: null,
    atencion: null,
    sin_respuestas: false,
    avisado: {},
    espera_enviada: null,
    actualizado_en: new Date().toISOString(),
  };
  const guardar = async (cambios: Partial<LecturaRow>) => {
    const fila2 = { ...lectura, ...cambios, contacto_id: fila.contacto_id ?? lectura.contacto_id, linea_id: fila.linea_id, actualizado_en: new Date().toISOString() };
    const { error } = await db.from('siguelo_ia_lecturas').upsert(fila2, { onConflict: 'conversacion_id' });
    if (error) console.error('IA: no se pudo guardar la lectura:', error.message);
  };
  const leido = { leido_hasta: fila.ultimo_cliente, fallos: 0, reintentar_en: null };

  const negocio = await negocioDeLinea(fila.linea_id);
  const quienEs = `+${fila.telefono.split('@')[0]}`;
  // Cuando no responde, queda anotado por qué (se ve en IA → Resumen).
  const sinResponder = async (motivo: string): Promise<Leido> => {
    await guardar(leido);
    await registrar(empresaId, fila.contacto_id, 'ia', `IA no le respondió a ${quienEs}: ${motivo}.`);
    return { ok: true, hecho: `no le respondió: ${motivo}` };
  };
  // Sin ficha de negocio no hay con qué responder; tampoco a tu número personal.
  // Tu número personal: no se le responde, pero lo que escribes puede ser la respuesta a una pregunta (R12).
  const numerosTuyos = await numerosDeAvisos(empresaId, c.ia.avisos?.telefono);
  // Si el chat está guardado con el ID interno de WhatsApp (LID), se busca el número real del que escribe:
  // así se reconoce al encargado aunque WhatsApp no haya mandado su número.
  const telReal = await telefonoReal(fila.linea_id, fila.telefono);
  if (numerosTuyos.some((n) => esNumeroPersonal(telReal, n))) {
    await leerDueno(c, fila.conversacion_id, fila.linea_id, lectura.leido_hasta, digitos(telReal.split('@')[0])).catch((err) => console.error('IA: no se pudo leer tu respuesta:', (err as Error).message));
    await guardar(leido);
    return { ok: true, hecho: 'es tu número de avisos: a ese la IA no le responde' };
  }
  if (!negocio) {
    const { data: l } = await db.from('lineas_whatsapp').select('nombre').eq('id', fila.linea_id).maybeSingle();
    return sinResponder(`el número "${l?.nombre ?? '?'}" no está en ningún negocio (Administrar → Negocios → elige sus números)`);
  }
  if (!forzado) {
    if (!negocio.ia_activa) return sinResponder(`en el negocio "${negocio.nombre}" está apagado "La IA responde en los números de este negocio"`);
    // Si está mandando un comprobante o sus datos de inscripción (Fase 5), de eso se encarga pagos/;
    // si un flujo del bot espera su respuesta, contesta el bot.
    if (await pagoEnCurso(fila.conversacion_id)) return sinResponder('tiene un pago o inscripción en curso (de eso se encargan los pagos)');
    if (await flujoEsperando(fila.conversacion_id)) return sinResponder('un flujo del bot está esperando su respuesta (contesta el bot)');
    // El bot de bienvenida acaba de responder su primer mensaje: no se le agrega otro encima. Cuando el
    // cliente vuelva a escribir (después de la bienvenida), la IA sigue la conversación.
    if (!atrasado && (await bienvenidaDespues(fila.conversacion_id, fila.ultimo_cliente))) return sinResponder('el bot de bienvenida le acaba de responder; la IA sigue cuando el cliente vuelva a escribir');
  }

  const [{ data: contacto }, { data: mensajes }, enviadas] = await Promise.all([
    fila.contacto_id ? db.from('contactos').select('id, nombre, etapa_id, etapa_actualizada_en').eq('id', fila.contacto_id).maybeSingle() : Promise.resolve({ data: null }),
    db.from('mensajes').select('id, remitente, agente_id, tipo, contenido, media_url, creado_en, whatsapp_id, estado_entrega').eq('conversacion_id', fila.conversacion_id).order('creado_en', { ascending: false }).limit(30),
    referenciasEnviadas(fila.contacto_id, fila.conversacion_id),
  ]);
  const lista = (mensajes || []).reverse();
  // Las notas de voz del cliente se pasan a texto antes de leer.
  await transcribirAudios(c.clave, empresaId, fila.contacto_id, lista);
  // Los automáticos (seguimiento e IA) se marcan como tales para la IA.
  const ids = lista.filter((m) => m.remitente === 'agente').map((m) => m.id);
  const [{ data: deCola }, { data: deIa }, { data: deMasivo }] = ids.length
    ? await Promise.all([
        db.from('siguelo_cola').select('mensaje_id').in('mensaje_id', ids),
        db.from('siguelo_ia_salida').select('mensaje_id').in('mensaje_id', ids),
        db.from('siguelo_masivo_envios').select('mensaje_id').in('mensaje_id', ids),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const automaticos = new Set([...(deCola || []), ...(deIa || []), ...(deMasivo || [])].map((x) => x.mensaje_id));
  // Lo que mandó el bot (o cualquier envío del CRM sin una persona) en estos minutos también es automático:
  // así la bienvenida del bot no hace que la IA deje sin respuesta la pregunta del cliente.
  for (const m of lista) if (m.remitente === 'agente' && !m.agente_id && m.whatsapp_id && fueEnviadoPorCRM(m.whatsapp_id)) automaticos.add(m.id);
  const conversacion: LineaConversacion[] = lista.map((m) => ({
    quien: m.remitente === 'cliente' ? 'cliente' : automaticos.has(m.id) ? 'automatico' : 'nosotros',
    texto: textoParaIA(m),
    cuando: formatear(m.creado_en, c.zona),
  }));
  const ultimaPersona = ms([...lista].reverse().find((m) => m.remitente === 'agente' && m.agente_id)?.creado_en);

  const [etapas, respuestas, otros, cursos, bots, club, aprendido, aula, familia] = await Promise.all([
    etapasDelEmbudo(empresaId, negocio.embudo_id),
    respuestasDisponibles(empresaId, negocio.id, enviadas),
    otrosNegocios(empresaId, negocio.id),
    cursosDisponibles(empresaId, negocio.id, fila.conversacion_id),
    botsDisponibles(empresaId, fila.linea_id, fila.conversacion_id),
    datosClubParaIA(empresaId, negocio.club_sucursal_id, fechaDe(Date.now(), c.zona)),
    aprendidoDe(empresaId, negocio.id),
    datosAulaParaIA(empresaId, negocio.id),
    negocio.club_sucursal_id ? configClub(empresaId).then((cfg) => familiaParaIA(cfg, fila.telefono)) : Promise.resolve(''),
  ]);
  const nombre = contacto?.nombre?.trim() || fila.telefono.split('@')[0];
  const { data: consultando } = await db
    .from('siguelo_ia_preguntas')
    .select('id, codigo, pregunta')
    .eq('conversacion_id', fila.conversacion_id)
    .eq('estado', 'esperando')
    // Solo una pregunta de verdad (lo que no sabía). Un aviso (se inscribió, pagó, está molesto) también trae
    // código, pero no es "lo estoy consultando": antes la IA le decía "sigo consultándolo" a quien solo avisó.
    .eq('aprender', true)
    .gte('creado_en', new Date(Date.now() - 24 * HORA).toISOString())
    .order('creado_en', { ascending: false })
    .limit(1)
    .maybeSingle();
  // Reuniones virtuales: los horarios libres y la que ya tiene este cliente.
  const cfgReuniones = reunionesActivas(negocio.reuniones) ? negocio.reuniones : null;
  const [huecos, yaTiene] = cfgReuniones ? await Promise.all([huecosLibres(empresaId, cfgReuniones, c.zona), reunionDe(contacto?.id ?? null)]) : [[], null];
  const datos: DatosContexto = {
    ia: c.ia,
    ahora: formatear(new Date().toISOString(), c.zona),
    negocio,
    etapas: etapas.map((e) => ({ id: e.id, nombre: e.nombre, tipo: e.tipo })),
    etapaActual: contacto?.etapa_id ?? null,
    nombreCliente: contacto?.nombre || '',
    conversacion,
    respuestasRapidas: respuestas.map((r) => ({ id: r.id, titulo: r.titulo, tipo: r.tipo, contenido: contenidoCompleto(r), cuando: r.cuando })),
    otrosNegocios: otros,
    grupos: (negocio.grupos || []).filter((g) => g.link && !g.padres && !enviadas.has(g.id)),
    cursos: await conPlanes(cursos),
    bots,
    club,
    familia,
    aula,
    aprendido: textoAprendido(aprendido),
    reuniones: cfgReuniones
      ? { duracion: duracionDe(cfgReuniones), conEnlace: !!cfgReuniones.enlace?.trim(), huecos: huecos.map((h) => ({ id: String(h.inicio), dia: h.dia, hora: h.hora })), actual: yaTiene ? textoReunion(yaTiene.inicio, c.zona) : null }
      : undefined,
    // Solo lo que preguntó (no lo que escribió después): si no, la IA cree que todo es parte de la consulta y se calla.
    consultando: consultando?.pregunta ? String(consultando.pregunta).split('\nDespués escribió:')[0] : null,
  };
  const conRespuesta = forzado || c.ia.modo !== 'apagado';
  const { mensajes: prompt, ids: mapa } = armarMensajes(datos, conRespuesta);
  if (forzado) prompt.push({ role: 'system', content: PEDIDO_FORZADO });
  const res = await llamar(c, prompt);
  if (!res.ok && forzado) {
    await registrar(empresaId, fila.contacto_id, 'ia_error', `IA: no se pudo leer a ${nombre}: ${res.mensaje}`);
    return { ok: false, hecho: res.mensaje };
  }
  if (!res.ok) {
    const fallos = lectura.fallos + 1;
    // Tras 3 fallos seguidos se deja (el próximo mensaje del cliente lo vuelve a intentar).
    const rendirse = fallos >= 3 || !!res.cupo;
    await guardar({
      fallos: rendirse ? 0 : fallos,
      reintentar_en: rendirse ? null : new Date(Date.now() + Math.min(60, 5 * fallos) * MIN).toISOString(),
      ...(rendirse ? { leido_hasta: fila.ultimo_cliente } : {}),
    });
    await registrar(empresaId, fila.contacto_id, 'ia_error', `IA: no se pudo leer a ${nombre}: ${res.mensaje}`);
    return { ok: false, hecho: res.mensaje };
  }
  const r = validarResultado(res.json, mapa, conRespuesta);
  const x: Contexto = {
    c,
    fila,
    lectura,
    negocio,
    nombre,
    contacto: contacto ? { ...contacto } : null,
    etapas,
    respuestas,
    otros,
    cursos,
    bots,
    // El cliente fue el último en escribir, sin contar los mensajes automáticos (bot, seguimiento, IA).
    // Lo nuestro que no se entregó no cuenta como respuesta.
    clienteUltimo: [...lista].reverse().find((m) => m.remitente === 'cliente' || (!automaticos.has(m.id) && m.estado_entrega !== 'error'))?.remitente === 'cliente',
    preguntaCliente: (() => {
      // Sus últimos mensajes seguidos (después de nuestra última respuesta).
      const ultimos: string[] = [];
      for (const m of [...lista].reverse()) {
        if (m.remitente !== 'cliente') break;
        if ((m.tipo === 'texto' || m.tipo === 'audio') && m.contenido?.trim()) ultimos.unshift(m.tipo === 'audio' ? `(audio) ${m.contenido.trim()}` : m.contenido.trim());
      }
      return cortar(ultimos.join(' / '), 500);
    })(),
    ultimaPersona,
    forzado,
    atrasado,
    huecos,
    reunion: null,
    consultando: consultando ? { id: consultando.id, codigo: Number(consultando.codigo), pregunta: String(consultando.pregunta || '') } : null,
  };
  const hechos = await aplicar(x, r);
  await guardar({ ...leido, resumen: r.resumen || lectura.resumen, interes: r.interes || lectura.interes, atencion: lectura.atencion, avisado: lectura.avisado, espera_enviada: lectura.espera_enviada });
  await registrar(empresaId, fila.contacto_id, 'ia', `IA leyó a ${nombre} (${negocio.nombre})${forzado ? ' a pedido (botón "Responder con IA")' : ''}: ${r.resumen || 'sin resumen'}${hechos.length ? ` · ${hechos.join(' · ')}` : ''}`);
  const respuesta = hechos.find((h) => h.startsWith('respondiendo') || h.startsWith('respuesta lista') || h.startsWith('no le respondió'));
  return { ok: true, hecho: respuesta || hechos.join(' · ') || r.resumen || 'la IA leyó el chat' };
}

// Lo que se le agrega a la IA cuando una persona pulsa "Responder con IA".
const PEDIDO_FORZADO = `IMPORTANTE: una persona del equipo pidió que le respondas AHORA a este cliente, aunque el último mensaje sea de hace rato, sea corto o ya se le haya escrito después. Responde a lo que el cliente necesita según la conversación ("puede_responder": true), con texto y/o la respuesta rápida, ubicación, grupo, QR o regla del bot que corresponda. Si escribió algo corto ("ok", "gracias", un emoji), contéstale con amabilidad y ofrécele ayuda o el siguiente paso. Solo si de verdad falta un dato de la ficha, "necesita_al_dueno": true.`;

// El botón "Responder con IA" de la bandeja: lee esa conversación ahora y responde sí o sí.
export async function responderConversacion(c: Config, conversacionId: string, atrasado = false): Promise<{ ok: boolean; mensaje: string }> {
  const { data: cv } = await db.from('conversaciones').select('id, linea_id, contacto_telefono').eq('id', conversacionId).maybeSingle();
  if (!cv) return { ok: false, mensaje: 'No se encontró esa conversación.' };
  const [{ data: contacto }, { data: ultimo }] = await Promise.all([
    db.from('contactos').select('id').eq('empresa_id', c.ia.empresa_id).eq('telefono', cv.contacto_telefono).maybeSingle(),
    db.from('mensajes').select('creado_en').eq('conversacion_id', cv.id).eq('remitente', 'cliente').order('creado_en', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (!ultimo) return { ok: false, mensaje: 'Este cliente todavía no escribió nada: no hay a qué responderle.' };
  // atrasado: lo lee como una lectura normal (con todos sus frenos), solo sin el límite de 2 horas.
  const r = await leer(c, { conversacion_id: cv.id, linea_id: cv.linea_id, telefono: cv.contacto_telefono, contacto_id: contacto?.id ?? null, ultimo_cliente: ultimo.creado_en }, !atrasado, atrasado);
  if (!r.ok) return { ok: false, mensaje: `La IA no pudo leer el chat: ${r.hecho}` };
  // "Ponerse al día" lo revisó y no le respondió (Venta perdida, IA apagada en el chat, nada que contestar…):
  // no vuelve a aparecer en la lista, salvo que el cliente escriba otra vez.
  if (atrasado && r.hecho.startsWith('no le respondió')) {
    const { data: lec } = await db.from('siguelo_ia_lecturas').select('avisado').eq('conversacion_id', cv.id).maybeSingle();
    if (lec) await db.from('siguelo_ia_lecturas').update({ avisado: { ...(lec.avisado || {}), al_dia: ms(ultimo.creado_en) } }).eq('conversacion_id', cv.id);
  }
  return { ok: r.hecho.startsWith('respondiendo'), mensaje: r.hecho };
}

// Las conversaciones con mensajes nuevos del cliente (de un número, o de todos). Sin la sección 51
// del SQL no se puede pedir por número: se piden todas y se filtran aquí.
export async function pendientesPorLeer(c: Config, quietoSeg = QUIETO_SEG, lineaId: string | null = null): Promise<PorLeerRow[]> {
  const base = { p_empresa: c.ia.empresa_id, p_quieto_seg: quietoSeg };
  let { data, error } = await db.rpc('siguelo_ia_por_leer', lineaId ? { ...base, p_linea: lineaId } : base);
  if (error && lineaId) ({ data, error } = await db.rpc('siguelo_ia_por_leer', base));
  if (error) return [];
  return (data || []).filter((f) => !lineaId || f.linea_id === lineaId);
}

// Lee esas conversaciones, una por una.
export async function leerFilas(c: Config, filas: PorLeerRow[], maximo = 5): Promise<void> {
  for (const fila of filas.slice(0, maximo)) {
    const { ok } = await leer(c, fila);
    if (!ok) break; // si OpenAI falla, no insiste con los demás en esta vuelta
  }
}

// Una vuelta: lee las conversaciones que tienen mensajes nuevos del cliente (de un número, o de todos).
export async function leerPendientes(c: Config, maximo = 5, quietoSeg = QUIETO_SEG, lineaId: string | null = null): Promise<void> {
  await leerFilas(c, await pendientesPorLeer(c, quietoSeg, lineaId), maximo);
}

// Para "Probar" en la pantalla IA: lee una conversación inventada sin tocar nada.
export async function probarMensaje(c: Config, negocioId: string, texto: string) {
  const { data: negocio } = await db.from('siguelo_negocios').select('*').eq('id', negocioId).maybeSingle();
  if (!negocio) return { ok: false as const, mensaje: 'Elige un negocio.' };
  const ahora = new Date().toISOString();
  const { data: lineaDelNegocio } = await db.from('siguelo_lineas').select('linea_id').eq('negocio_id', negocio.id).limit(1).maybeSingle();
  const [etapas, respuestas, otros, cursos, bots, club, aula] = await Promise.all([
    etapasDelEmbudo(c.ia.empresa_id, negocio.embudo_id),
    respuestasDisponibles(c.ia.empresa_id, negocio.id, new Set()),
    otrosNegocios(c.ia.empresa_id, negocio.id),
    cursosConQR(c.ia.empresa_id, negocio.id),
    lineaDelNegocio ? botsDisponibles(c.ia.empresa_id, lineaDelNegocio.linea_id, '00000000-0000-0000-0000-000000000000') : Promise.resolve([]),
    datosClubParaIA(c.ia.empresa_id, negocio.club_sucursal_id, fechaDe(Date.now(), c.zona)),
    datosAulaParaIA(c.ia.empresa_id, negocio.id),
  ]);
  const datos: DatosContexto = {
    ia: c.ia,
    ahora: formatear(ahora, c.zona),
    negocio,
    etapas: etapas.map((e) => ({ id: e.id, nombre: e.nombre, tipo: e.tipo })),
    etapaActual: etapas.find((e) => e.tipo === 'normal')?.id ?? null,
    nombreCliente: 'Cliente de prueba',
    conversacion: [
      { quien: 'cliente', texto: 'Hola, quiero información', cuando: formatear(new Date(Date.now() - 10 * MIN).toISOString(), c.zona) },
      { quien: 'cliente', texto, cuando: formatear(ahora, c.zona) },
    ],
    respuestasRapidas: respuestas.map((r) => ({ id: r.id, titulo: r.titulo, tipo: r.tipo, contenido: contenidoCompleto(r), cuando: r.cuando })),
    otrosNegocios: otros,
    grupos: (negocio.grupos || []).filter((g) => g.link && !g.padres),
    cursos: cursosCortos(cursos),
    bots,
    club,
    aula,
  };
  const { mensajes, ids } = armarMensajes(datos, true);
  const res = await llamar(c, mensajes);
  if (!res.ok) return { ok: false as const, mensaje: res.mensaje };
  const r = validarResultado(res.json, ids, true);
  return {
    ok: true as const,
    resultado: {
      ...r,
      respuesta: r.respuesta && c.ia.firma.trim() ? `${r.respuesta}\n${c.ia.firma.trim()}` : r.respuesta,
      etapa: etapas.find((e) => e.id === r.etapa)?.nombre ?? null,
      respuestas_rapidas: respuestas.filter((rr) => r.respuestas_rapidas.includes(rr.id)).map((rr) => rr.titulo),
      grupo: negocio.grupos.find((g) => g.id === r.grupo)?.nombre ?? null,
      pase: r.pase ? { ...r.pase, negocio: otros.find((n) => n.id === r.pase!.negocio_id)?.nombre ?? '' } : null,
      qr: cursos.find((k) => k.id === r.qr)?.nombre ?? null,
      bot: bots.find((b) => b.id === r.bot)?.nombre ?? null,
      ubicacion: r.ubicacion === AQUI ? negocio.nombre : (otros.find((n) => n.id === r.ubicacion)?.nombre ?? null),
    },
  };
}
