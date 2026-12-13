// Prueba de punta a punta de la IA (Fase 3) con Postgres en memoria, WhatsApp
// falso y una OpenAI falsa que contesta según la conversación.
import assert from 'node:assert/strict';
import { pg, reloj, prepararBase, db } from './mock-db.mjs';
import { enviados, linea as whatsappFalso } from './mock-sesiones.mjs';
import { redirigidos } from './hooks.mjs';

// Nunca contra el Supabase real: si la redirección fallara, esto apunta a ninguna parte.
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/siguelo/', import.meta.url).href;
const { leerPendientes, responderConversacion } = await import(R + 'ia/lector.ts');
const { procesarSalida } = await import(R + 'ia/salida.ts');
const { olvidarCache, empresasConIA } = await import(R + 'ia/config.ts');
const { olvidarNegocios } = await import(R + 'negocios.ts');
assert.ok(redirigidos.includes('db') && redirigidos.includes('sesiones'));

// ---------- OpenAI falsa ----------
type Llamada = { sistema: string; usuario: string; extra?: string };
const llamadas: Llamada[] = [];
let responder: (l: Llamada) => any = () => ({ resumen: 'x' });
let fallar = 0;
const fetchReal = globalThis.fetch;
// Notas de voz falsas: el archivo y lo que "dice".
const audios: Record<string, string> = {};
const modelosAudio: string[] = [];
let sinModeloNuevo = false;
globalThis.fetch = (async (url: string, init: any) => {
  if (String(url).startsWith('https://media.prueba/')) {
    const nombre = String(url).split('/').pop()!;
    return nombre in audios ? new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/ogg' } }) : new Response('no', { status: 404 });
  }
  if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') {
    const form = init.body as FormData;
    const modelo = String(form.get('model'));
    modelosAudio.push(modelo);
    if (sinModeloNuevo && modelo !== 'whisper-1') return new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404 });
    const archivo = form.get('file') as File;
    assert.equal(archivo.name, 'nota.ogg');
    assert.ok(archivo.size > 0);
    const texto = Object.values(audios).shift() ?? '';
    return new Response(JSON.stringify({ text: texto }), { status: 200 });
  }
  if (!String(url).startsWith('https://api.openai.com/')) return fetchReal(url, init);
  if (fallar > 0) {
    fallar--;
    return new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429 });
  }
  // Ningún medio emoji (OpenAI responde 400 "failed to parse JSON value").
  if (/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i.test(init.body)) throw new Error('medio emoji enviado a OpenAI');
  const cuerpo = JSON.parse(init.body);
  const l = { sistema: cuerpo.messages[0].content, usuario: cuerpo.messages[1].content, extra: cuerpo.messages.slice(2).map((m: any) => m.content).join('\n') };
  llamadas.push(l);
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(responder(l)) } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }), { status: 200 });
}) as typeof fetch;
// Busca el id corto que la IA ve para un título ("r1", "n2"...).
const idDe = (l: Llamada, prefijo: string, texto: string) => new RegExp(`- (${prefijo}\\d+): [^\\n]*${texto}`).exec(l.sistema)?.[1] ?? null;

const MIN = 60_000;
reloj.ahora = Date.now() - 60 * MIN; // todo pasa "hace una hora": Postgres ve los mensajes como viejos
const iso = (t: number) => new Date(t).toISOString();
const avanzar = (msx: number) => { reloj.ahora += msx; };
let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };

await prepararBase();
const uno = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows[0];
const empresa = (await uno(`insert into empresas (nombre) values ('Prueba') returning id`)).id;
const etapas = (await pg.query<any>(`select id, nombre, tipo from etapas_venta where empresa_id = $1 order by orden`, [empresa])).rows;
const [primer, negociacion, , perdida] = etapas;
const linea = async (nombre: string) => (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, $2, '591', 'activo') returning id`, [empresa, nombre])).id;
const L1 = await linea('Quillacollo');
const L2 = await linea('Cercado');
const L3 = await linea('Academia');
const negocio = async (campos: Record<string, unknown>) => {
  const cols = Object.keys(campos);
  return (await uno(`insert into siguelo_negocios (empresa_id, ${cols.join(', ')}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) returning id`, [empresa, ...Object.values(campos)])).id;
};
const nQuilla = await negocio({ nombre: 'Tienda Quillacollo', sucursal: 'Quillacollo', direccion: 'Av. Blanco Galindo km 13', horario: 'de 8 a 19', zonas: 'Quillacollo, Tiquipaya', info_ia: 'Vendemos repuestos de motos. Cadena: 120 Bs.' });
const nCercado = await negocio({ nombre: 'Tienda Cercado', sucursal: 'Cercado', direccion: 'Calle Jordán 123', zonas: 'Cercado, Sarco', info_ia: 'Repuestos.' });
const nAcademia = await negocio({ nombre: 'Academia', info_ia: 'Cursos de mecánica.', grupos: JSON.stringify([{ id: 'g-curso', nombre: 'Curso gratis de mecánica', link: 'https://chat.whatsapp.com/ABC', cuando: 'si le interesa aprender' }]) });
await pg.query(`update siguelo_negocios set grupos = grupos::text::jsonb where id = $1`, [nAcademia]);
await pg.query(`insert into siguelo_lineas (linea_id, empresa_id, negocio_id) values ($1, $4, $5), ($2, $4, $6), ($3, $4, $7)`, [L1, L2, L3, empresa, nQuilla, nCercado, nAcademia]);
const rUbic = (await uno(`insert into respuestas_rapidas (empresa_id, titulo, contenido, tipo, media_url) values ($1, 'Ubicación', 'Así llegas', 'imagen', 'https://x/ubic.jpg') returning id`, [empresa])).id;
await uno(`insert into respuestas_rapidas (empresa_id, titulo, contenido, tipo) values ($1, 'Precios', 'Lista de precios: …', 'texto') returning id`, [empresa]);
const rSoloCercado = (await uno(`insert into respuestas_rapidas (empresa_id, titulo, contenido, tipo) values ($1, 'Mapa Cercado', 'Mapa', 'texto') returning id`, [empresa])).id;
await pg.query(`insert into siguelo_respuesta_negocio (respuesta_id, negocio_id) values ($1, $2), ($3, $4)`, [rUbic, nQuilla, rSoloCercado, nCercado]);
await pg.query(
  `insert into siguelo_ia (empresa_id, activa, modo, desde, hasta, espera_min_seg, espera_max_seg, avisos)
   values ($1, true, 'automatico', '00:00', '23:59', 0, 0, $2::jsonb)`,
  [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: null, tipos: { pregunta: true, compro: true }, max_dia: 30, juntar_min: 0 })],
);
await pg.query(`insert into siguelo_ia_clave (empresa_id, clave) values ($1, 'sk-prueba')`, [empresa]);
const usuario = '00000000-0000-0000-0000-000000000001';
await pg.query(`insert into usuarios (id, empresa_id, nombre, rol) values ($1, $2, 'Dueño', 'dueno')`, [usuario, empresa]);

const chat = async (lineaId: string, tel: string, nombre: string) => {
  const conv = (await uno(`insert into conversaciones (linea_id, contacto_telefono, contacto_nombre, estado, creado_en) values ($1, $2, $3, 'abierto', $4) returning id`, [lineaId, tel, nombre, iso(reloj.ahora)])).id;
  const contacto = (await uno(`insert into contactos (empresa_id, telefono, nombre) values ($1, $2, $3) returning id, etapa_id`, [empresa, tel, nombre]));
  return { conv, contacto };
};
const escribe = (conv: string, texto: string, remitente = 'cliente', agente: string | null = null) =>
  pg.query(`insert into mensajes (conversacion_id, remitente, agente_id, contenido, creado_en) values ($1, $2, $3, $4, $5)`, [conv, remitente, agente, texto, iso(reloj.ahora)]);
const config = async () => {
  olvidarCache();
  olvidarNegocios();
  const [c] = await empresasConIA();
  return c;
};
const salida = async () => {
  for (let i = 0; i < 10; i++) {
    const antes = enviados.length;
    await procesarSalida(await config());
    avanzar(10_000);
    if (enviados.length === antes && i > 1) break;
  }
};
const items = async (conv: string) => (await pg.query<any>(`select origen, estado, motivo, contenido, tipo, linea_id from siguelo_ia_salida where conversacion_id = $1 order by creado_en, orden`, [conv])).rows;

// ---------- 1. Responde con la ficha y manda una respuesta rápida ----------
const ana = await chat(L1, '59170000001', 'Ana');
await escribe(ana.conv, 'Hola, ¿dónde están ubicados?');
avanzar(MIN);
responder = (l) => ({ resumen: 'Pregunta la ubicación', puede_responder: true, respuesta: 'Hola Ana, estamos en la Av. Blanco Galindo km 13 😊', respuestas_rapidas: [idDe(l, 'r', '"Ubicación"')] });
await leerPendientes(await config());
const l1 = llamadas.at(-1)!;
assert.match(l1.sistema, /Av\. Blanco Galindo km 13/);
assert.match(l1.sistema, /Cadena: 120 Bs\./, 'la información para la IA de su negocio');
assert.match(l1.sistema, /"Ubicación"/);
assert.doesNotMatch(l1.sistema, /Mapa Cercado/, 'no ve las respuestas rápidas de otro negocio');
assert.match(l1.sistema, /Tienda Cercado \(sucursal Cercado\).*atiende: Cercado, Sarco/, 've las otras sucursales con sus zonas');
assert.match(l1.usuario, /Cliente: Hola, ¿dónde están ubicados\?/);
paso('la IA lee la conversación con la ficha, las zonas de las otras sucursales y solo las respuestas rápidas de su negocio');
await salida();
const aAna = enviados.filter((e) => e.jid.startsWith('59170000001'));
assert.equal(aAna.length, 2);
assert.equal(aAna[0].texto, 'Hola Ana, estamos en la Av. Blanco Galindo km 13 😊');
assert.equal(aAna[1].imagen, 'https://x/ubic.jpg', 'después la foto de la ubicación');
assert.equal((await uno(`select count(*)::int n from mensajes where conversacion_id = $1 and remitente = 'agente'`, [ana.conv])).n, 2, 'quedan en el chat');
assert.equal((await uno(`select count(*)::int n from siguelo_registro where tipo = 'ia_error' and texto like '%no se pudo guardar%'`)).n, 0, 'texto + respuesta rápida se guardan juntos sin error (Supabase deja en NULL lo que falta)');
paso('responde sola y manda la foto de la respuesta rápida, en orden');

// ---------- 2. Una respuesta rápida se manda una sola vez a cada cliente ----------
await escribe(ana.conv, '¿Y cuánto cuesta la cadena?');
avanzar(MIN);
responder = (l) => {
  assert.doesNotMatch(l.sistema, /"Ubicación"/, 'ya la recibió: no está en la lista');
  return { resumen: 'Pregunta precio', puede_responder: true, respuesta: 'La cadena cuesta 120 Bs.', respuestas_rapidas: ['r9'] };
};
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000001')).length, 3, 'solo el texto (un id inventado se ignora)');
paso('cada respuesta rápida se manda una sola vez al mismo cliente');

// ---------- 3. Si el cliente vuelve a escribir antes del envío, la respuesta se cancela ----------
await pg.query(`update siguelo_ia set espera_min_seg = 120, espera_max_seg = 120`);
await escribe(ana.conv, 'Hola de nuevo');
avanzar(MIN);
responder = () => ({ resumen: 'Saluda', puede_responder: true, respuesta: '¡Hola! ¿En qué te ayudo?' });
await leerPendientes(await config());
await escribe(ana.conv, 'Quería saber si tienen frenos');
avanzar(3 * MIN);
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000001')).length, 3, 'no se mandó la respuesta vieja');
assert.match((await items(ana.conv)).at(-1).motivo, /escribió otra vez/);
paso('si el cliente vuelve a escribir antes de que salga la respuesta, se cancela y la IA vuelve a leer');
await pg.query(`update siguelo_ia set espera_min_seg = 0, espera_max_seg = 0`);
responder = () => ({ resumen: 'Pregunta por frenos', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta si hay frenos (no está en la ficha)', aviso: 'pregunta' });
await leerPendientes(await config());
await salida();
const aviso = enviados.find((e) => e.jid.startsWith('59179999999'));
assert.ok(aviso, 'aviso a tu WhatsApp');
assert.match(aviso!.texto, /🔔 \*SígueloCRM\*\n• \*Ana\* \(\+59170000001\) — Tienda Quillacollo: Pregunta si hay frenos/);
const lecturaAna = await uno(`select atencion from siguelo_ia_lecturas where conversacion_id = $1`, [ana.conv]);
assert.equal(lecturaAna.atencion.motivo, 'Pregunta si hay frenos (no está en la ficha)');
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000001')).length, 3, 'no inventa: no le responde');
paso('lo que no está en la ficha no lo inventa: queda para que lo veas y te avisa a tu WhatsApp');

// ---------- 4. Modo para aprobar ----------
await pg.query(`update siguelo_ia set modo = 'borrador'`);
const beto = await chat(L1, '59170000002', 'Beto');
await escribe(beto.conv, 'Hola, ¿abren el sábado?');
avanzar(MIN);
responder = () => ({ resumen: 'Pregunta horario', puede_responder: true, respuesta: 'Sí, abrimos de 8 a 19.' });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000002')).length, 0, 'no sale sola');
assert.equal((await items(beto.conv))[0].estado, 'borrador');
await pg.query(`update siguelo_ia_salida set estado = 'pendiente', aprobado = true, vence = $2 where conversacion_id = $1`, [beto.conv, iso(reloj.ahora)]);
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000002')).at(-1)?.texto, 'Sí, abrimos de 8 a 19.');
paso('en modo "para aprobar" la respuesta espera y sale cuando la apruebas');
await pg.query(`update siguelo_ia set modo = 'automatico'`);

// ---------- 5. Mueve de etapa y "no quiere más" ----------
const caro = await chat(L1, '59170000003', 'Caro');
await escribe(caro.conv, 'Me interesa, ¿me reservan una cadena?');
avanzar(MIN);
responder = (l) => ({ resumen: 'Quiere reservar', positivo: true, etapa: idDe(l, 'e', '"En Negociación"'), puede_responder: true, respuesta: 'Claro, te la reservo.' });
await leerPendientes(await config());
assert.equal((await uno(`select etapa_id from contactos where id = $1`, [caro.contacto.id])).etapa_id, negociacion.id);
await salida();
await escribe(caro.conv, 'Mejor no, ya no me escriban');
avanzar(MIN);
responder = () => ({ resumen: 'No quiere más', no_quiere_mas: true, puede_responder: true, respuesta: 'Ok' });
await leerPendientes(await config());
assert.equal((await uno(`select etapa_id from contactos where id = $1`, [caro.contacto.id])).etapa_id, perdida.id);
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000003')).length, 1, 'solo la primera respuesta: al que no quiere más no se le responde');
paso('mueve de etapa y al que no quiere más mensajes lo pasa a "perdida" sin responderle');

// ---------- 6. Pase a otra sucursal (con su consentimiento) ----------
const dani = await chat(L1, '59170000004', 'Dani');
await escribe(dani.conv, 'Vivo en Sarco, ¿hay algo más cerca?');
await escribe(dani.conv, 'Sí, que me escriban de Cercado por favor');
avanzar(MIN);
responder = (l) => ({
  resumen: 'Quiere atención en Cercado',
  puede_responder: true,
  respuesta: 'Listo Dani, en un momento te escriben de nuestra sucursal Cercado.',
  pase: { negocio_id: idDe(l, 'n', 'Tienda Cercado'), mensaje: 'Hola Dani, te escribimos de la sucursal Cercado (Calle Jordán 123). ¿En qué te ayudamos?', nota: 'Vive en Sarco, quiere repuestos' },
});
await leerPendientes(await config());
avanzar(40_000);
await salida();
const aDani = enviados.filter((e) => e.jid.startsWith('59170000004'));
assert.equal(aDani.length, 2);
assert.equal(aDani[0].linea, L1);
assert.equal(aDani[1].linea, L2, 'el segundo mensaje sale por el número de Cercado');
assert.match(aDani[1].texto, /sucursal Cercado/);
assert.ok(await uno(`select id from conversaciones where linea_id = $1 and contacto_telefono = '59170000004'`, [L2]), 'se abre su chat en Cercado');
assert.match((await uno(`select texto from notas where contacto_id = $1`, [dani.contacto.id])).texto, /Pase de Tienda Quillacollo a Tienda Cercado: Vive en Sarco/);
paso('pase a otra sucursal: le escribe ese número, con una nota para el equipo');

// ---------- 7. Invitación a un grupo (solo el link, una vez) ----------
const eli = await chat(L3, '59170000005', 'Eli');
await escribe(eli.conv, 'Sí, me quiero unir al curso gratis');
avanzar(MIN);
responder = (l) => ({ resumen: 'Acepta el grupo', puede_responder: true, respuesta: '¡Genial! Te paso el link.', grupo: idDe(l, 'g', '"Curso gratis de mecánica"') });
await leerPendientes(await config());
await salida();
const aEli = enviados.filter((e) => e.jid.startsWith('59170000005'));
assert.equal(aEli.length, 2);
assert.match(aEli[1].texto, /Curso gratis de mecánica[\s\S]*https:\/\/chat\.whatsapp\.com\/ABC/);
await escribe(eli.conv, 'Gracias');
avanzar(MIN);
responder = (l) => {
  assert.doesNotMatch(l.sistema, /Curso gratis de mecánica/, 'ya recibió el link');
  return { resumen: 'Agradece', puede_responder: true, respuesta: '¡De nada!' };
};
await leerPendientes(await config());
paso('invita a un grupo mandando solo el link, una sola vez');

// ---------- 8. Lo que la IA no lee ----------
const antesLlamadas = llamadas.length;
const yo = await chat(L1, '59179999999', 'Yo');
await escribe(yo.conv, 'Hola, soy el dueño');
await pg.query(`update siguelo_negocios set ia_activa = false where id = $1`, [nCercado]);
const fede = await chat(L2, '59170000006', 'Fede');
await escribe(fede.conv, 'Hola');
avanzar(MIN);
const enviadosAntesDueno = enviados.length;
await leerPendientes(await config());
// Tu "Hola, soy el dueño" sin código: a lo sumo se revisa si responde una pregunta que esperaba (no la responde).
// Ahora lo que le escribes sin código va al asistente (te responde a ti): nunca se te trata como cliente.
assert.ok(llamadas.slice(antesLlamadas).every((l) => /el dueño te dijo qué responderle|Eres el asistente de SígueloCRM/.test(l.sistema)), 'ni tu número personal ni un negocio con la IA apagada');
assert.equal(enviados.length, enviadosAntesDueno, 'un saludo tuyo no se le manda a ningún cliente');
paso('no lee tu WhatsApp personal ni los negocios donde apagaste la IA');

// ---------- 9. Si OpenAI falla, reintenta y después lo deja ----------
await pg.query(`update siguelo_negocios set ia_activa = true where id = $1`, [nCercado]);
fallar = 1;
await escribe(fede.conv, '¿Tienen cascos?');
avanzar(MIN);
await leerPendientes(await config());
const conFallo = await uno(`select fallos, reintentar_en from siguelo_ia_lecturas where conversacion_id = $1`, [fede.conv]);
assert.equal(conFallo.fallos, 1);
assert.ok(conFallo.reintentar_en, 'reintenta más tarde');
assert.ok(await uno(`select id from siguelo_registro where tipo = 'ia_error' and texto like '%no tiene saldo disponible%'`), 'queda anotado por qué');
paso('si OpenAI falla, lo anota y reintenta más tarde');

// ---------- 10. Freno de consultas por día ----------
await pg.query(`update siguelo_ia set max_consultas_dia = 0`);
await pg.query(`update siguelo_ia_lecturas set reintentar_en = null where conversacion_id = $1`, [fede.conv]);
const antes2 = llamadas.length;
await leerPendientes(await config());
assert.equal(llamadas.length, antes2);
paso('respeta el máximo de consultas a la IA por día');

// ---------- 11. "Cuándo la usa la IA": respuestas rápidas y reglas del bot ----------
await pg.query(`update siguelo_ia set max_consultas_dia = 500, modo = 'automatico', espera_min_seg = 0, espera_max_seg = 0`);
const { botActivados } = await import('./mock-bot.mjs');
const rQR = (await uno(`insert into respuestas_rapidas (empresa_id, titulo, contenido, tipo, media_url) values ($1, 'QR inscripción', 'Escanea para pagar', 'imagen', 'https://x/qr.jpg') returning id`, [empresa])).id;
await pg.query(`insert into siguelo_cuando_ia (empresa_id, tipo, item_id, cuando) values ($1, 'respuesta', $2, 'cuando el cliente quiere inscribirse')`, [empresa, rQR]);
const regla = (await uno(`insert into respuestas_automaticas (empresa_id, palabra_clave, nombre, tipo, pasos) values ($1, 'cursos', 'Info de cursos', 'rapida', $2::jsonb) returning id`, [empresa, JSON.stringify([{ tipo: 'texto', contenido: 'Tenemos estos cursos…' }])])).id;
await pg.query(`insert into siguelo_cuando_ia (empresa_id, tipo, item_id, cuando) values ($1, 'bot', $2, 'cuando pide información de los cursos')`, [empresa, regla]);
const gabi = await chat(L1, '59170000020', 'Gabi');
await escribe(gabi.conv, 'Hola, ¿qué cursos tienen? Quiero inscribir a mi hijo');
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /"QR inscripción" \(imagen\) Escanea para pagar — MÁNDALA CUANDO: cuando el cliente quiere inscribirse/);
  const bot = /- (b\d+): "Info de cursos" — ACTÍVALO CUANDO: cuando pide información de los cursos/.exec(l.sistema)?.[1];
  assert.ok(bot, 've la regla del bot que puede activar');
  return { resumen: 'Quiere info e inscribir', puede_responder: true, respuesta: 'Te paso la información 😊', respuestas_rapidas: [idDe(l, 'r', '"QR inscripción"')], bot };
};
await leerPendientes(await config());
await salida();
const aGabi = enviados.filter((e) => e.jid.startsWith('59170000020'));
assert.equal(aGabi[0]?.texto, 'Te paso la información 😊');
assert.equal(aGabi.find((e) => e.imagen)?.imagen, 'https://x/qr.jpg');
assert.equal(botActivados.length, 1);
assert.equal(botActivados[0].tipo, 'pasos');
assert.equal(botActivados[0].conversacionId, gabi.conv);
paso('la IA manda la respuesta rápida y activa la regla del bot en la situación que escribiste');

await pg.query(`insert into bot_sesiones (conversacion_id, regla_id, nodo_id, linea_id, telefono, actualizado_en) values ($1, $2, 'n1', $3, '59170000020', $4)`, [gabi.conv, regla, L1, iso(reloj.ahora)]);
await escribe(gabi.conv, 'La opción 2');
avanzar(MIN);
const antesFlujo = llamadas.length;
await leerPendientes(await config());
assert.equal(llamadas.length, antesFlujo, 'contesta el flujo del bot, no la IA');
paso('mientras un flujo del bot espera la respuesta del cliente, la IA no se mete');

// ---------- Ubicación en el mapa (pin), también de otra sucursal y todas las veces que la pida ----------
const { coordenadasDe } = await import(R + 'ia/ubicacion.ts');
assert.deepEqual(coordenadasDe('https://www.google.com/maps/place/Club/@-17.3901,-66.2789,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-17.39012!4d-66.27654'), { lat: -17.39012, lng: -66.27654 }, 'el lugar exacto de un link de Google Maps');
assert.deepEqual(coordenadasDe('https://maps.google.com/?q=-17.3935,-66.1570'), { lat: -17.3935, lng: -66.157 });
assert.deepEqual(coordenadasDe('-17.3935, -66.1570'), { lat: -17.3935, lng: -66.157 });
assert.equal(coordenadasDe('https://maps.app.goo.gl/AbCd123'), null, 'un link corto se resuelve al enviar');
await pg.query(`update siguelo_negocios set ubicacion = $1 where id = $2`, ['https://maps.google.com/?q=-17.3935,-66.1570', nQuilla]);
await pg.query(`update siguelo_negocios set ubicacion = $1 where id = $2`, ['-17.3897, -66.1568', nCercado]);
const hugo = await chat(L1, '59170000030', 'Hugo');
for (const [pregunta, sucursal] of [['¿Me mandas la ubicación?', 'ESTE negocio'], ['¿Y me pasas la ubicación otra vez?', 'ESTE negocio'], ['¿Y la de Cercado?', 'Tienda Cercado']] as const) {
  await escribe(hugo.conv, pregunta);
  avanzar(MIN);
  responder = (l) => {
    assert.match(l.sistema, /UBICACIONES EN EL MAPA QUE PUEDES MANDAR/);
    const u = new RegExp(`- (u\\d+): ${sucursal.replace(/[()]/g, '\\$&')}`).exec(l.sistema)?.[1];
    assert.ok(u, `ve la ubicación de ${sucursal}`);
    return { resumen: 'Pide la ubicación', puede_responder: true, respuesta: 'Te paso la ubicación 📍', ubicacion: u };
  };
  await leerPendientes(await config());
  await salida();
}
const pines = enviados.filter((e) => e.jid.startsWith('59170000030') && e.ubicacion).map((e) => e.ubicacion);
assert.equal(pines.length, 3, 'manda el pin cada vez que la pide');
assert.deepEqual([pines[0].degreesLatitude, pines[0].degreesLongitude, pines[0].name, pines[0].address], [-17.3935, -66.157, 'Tienda Quillacollo (Quillacollo)', 'Av. Blanco Galindo km 13']);
assert.deepEqual([pines[2].degreesLatitude, pines[2].name], [-17.3897, 'Tienda Cercado (Cercado)'], 'y la de otra sucursal');
const enChat = await uno(`select contenido from mensajes where conversacion_id = $1 and contenido like '📍%' order by creado_en desc limit 1`, [hugo.conv]);
assert.match(enChat.contenido, /📍 Ubicación de Tienda Cercado \(Cercado\) \(Calle Jordán 123\): https:\/\/maps\.google\.com\/\?q=-17\.3897,-66\.1568/);
paso('manda el pin del mapa (también de otra sucursal y todas las veces que la pida), y en el chat queda el link');

// ---------- Si no sabe: te avisa y queda anotado por qué no respondió ----------
await pg.query(`update siguelo_ia set si_no_sabe = 'avisar' where empresa_id = $1`, [empresa]);
const ines = await chat(L1, '59170000031', 'Inés');
await escribe(ines.conv, '¿Tienen estacionamiento para camiones?');
avanzar(MIN);
const avisosAntes = enviados.filter((e) => e.jid.startsWith('59179999999')).length;
responder = () => ({ resumen: 'Pregunta por estacionamiento', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta si hay estacionamiento para camiones', aviso: null });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000031')).length, 0);
assert.ok(enviados.filter((e) => e.jid.startsWith('59179999999')).length > avisosAntes, 'aunque la IA no lo marque como aviso, te llega a tu WhatsApp');
const nota = await uno(`select texto from siguelo_registro where contacto_id = $1 order by creado_en desc limit 1`, [ines.contacto.id]);
assert.match(nota.texto, /no le respondió porque no tiene esa información en la ficha \(en Ajustes está "No responde y te avisa"\)/);
paso('si no sabe la respuesta, te avisa a tu WhatsApp y queda anotado por qué no le respondió');

// ---------- Avisos: número sin código de país, tu mismo número y el aviso de prueba ----------
const { enviarAvisoPrueba, numeroPersonal } = await import(R + 'ia/salida.ts');
assert.equal(numeroPersonal('7999-9999'), '59179999999', '8 dígitos: se agrega 591');
assert.equal(numeroPersonal('+591 79999999'), '59179999999');
let prueba = await enviarAvisoPrueba(empresa, '79999998', null);
assert.ok(prueba.ok, (prueba as any).mensaje);
assert.match(enviados.at(-1)!.jid, /^59179999998@/);
assert.match(enviados.at(-1)!.texto, /aviso de prueba/);
await pg.query(`update lineas_whatsapp set numero = '59175555555' where empresa_id = $1`, [empresa]);
prueba = await enviarAvisoPrueba(empresa, '75555555', null);
assert.equal(prueba.ok, false);
assert.match((prueba as any).mensaje, /es el mismo número que tienes conectado al CRM/);
await pg.query(`update siguelo_ia set avisos = jsonb_set(avisos, '{telefono}', '"75555555"') where empresa_id = $1`, [empresa]);
const juan = await chat(L1, '59170000032', 'Juan');
await escribe(juan.conv, '¿Hacen envíos a Oruro?');
avanzar(MIN);
responder = () => ({ resumen: 'Pregunta envíos', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta si hacen envíos a Oruro', aviso: 'pregunta' });
await leerPendientes(await config());
await salida();
const fallido = await uno(`select estado, motivo from siguelo_ia_salida where origen = 'aviso' and contacto_id = $1`, [juan.contacto.id]);
assert.equal(fallido.estado, 'error');
const notaAviso = await uno(`select texto from siguelo_registro where tipo = 'ia_error' order by creado_en desc limit 1`);
assert.match(notaAviso.texto, /no te llegó un aviso porque tu número personal es el mismo número/);
await pg.query(`update lineas_whatsapp set numero = '591' where empresa_id = $1`, [empresa]);
paso('avisos: agrega el 591, detecta si pusiste el mismo número del CRM (y lo anota) y el aviso de prueba llega');

// ---------- El bot contesta primero (bienvenida): la IA igual responde la pregunta ----------
const { marcarEnviadoPorCRM } = await import(new URL('../server/src/whatsapp/mensajes-enviados-por-crm.ts', import.meta.url).href);
const lalo = await chat(L1, '59170000033', 'Lalo');
await escribe(lalo.conv, '¿Cuánto cuesta la cadena?');
avanzar(1_000);
marcarEnviadoPorCRM('WID-BOT-1');
await pg.query(`insert into mensajes (conversacion_id, remitente, agente_id, contenido, whatsapp_id, creado_en) values ($1, 'agente', null, '¡Bienvenido a Tienda Quillacollo! 👋', 'WID-BOT-1', $2)`, [lalo.conv, iso(reloj.ahora)]);
avanzar(MIN);
responder = (l) => {
  assert.match(l.usuario, /Nosotros \(mensaje automático\): ¡Bienvenido/, 'la IA sabe que la bienvenida fue automática');
  return { resumen: 'Pregunta precio', puede_responder: true, respuesta: 'La cadena cuesta 120 Bs 😊' };
};
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000033')).at(-1)?.texto, 'La cadena cuesta 120 Bs 😊');
paso('si otro envío automático del bot (no la bienvenida) contesta primero, la IA igual responde la pregunta del cliente');

// ---------- El bot de BIENVENIDA (primer mensaje) ya respondió: la IA no agrega otro mensaje encima ----------
const { marcarBienvenida } = await import(new URL('../server/src/whatsapp/mensajes-enviados-por-crm.ts', import.meta.url).href);
const deTel = (t: string) => enviados.filter((e) => e.jid.startsWith(t)).map((e) => e.texto);
const valeria = await chat(L1, '59170000043', 'Vale');
await escribe(valeria.conv, '¡Hola! Quiero más información');
marcarBienvenida(valeria.conv); // el bot eligió la bienvenida (puede tener demora antes de mandarla)
avanzar(1_000);
await pg.query(`insert into mensajes (conversacion_id, remitente, agente_id, contenido, creado_en) values ($1, 'agente', null, 'Hola, gracias por escribir a Infinity Chess ♟️ ¿Qué edad tiene tu hijo?', $2)`, [valeria.conv, iso(reloj.ahora)]);
marcarBienvenida(valeria.conv); // último paso de la bienvenida
avanzar(MIN);
responder = () => ({ resumen: 'Quiere información', puede_responder: true, respuesta: '¡Hola! Soy Sofía, ¿qué curso te interesa?' });
await leerPendientes(await config());
await salida();
assert.equal(deTel('59170000043').length, 0, 'la IA no manda nada encima de la bienvenida');
const porQueBienvenida = await uno(`select texto from siguelo_registro where texto like '%bienvenida%' order by creado_en desc limit 1`);
assert.ok(porQueBienvenida, 'queda anotado por qué no respondió');
// El cliente contesta la pregunta de la bienvenida: la IA sigue la conversación.
await escribe(valeria.conv, 'Tiene 8 años');
avanzar(MIN);
responder = () => ({ resumen: 'Hijo de 8 años', puede_responder: true, respuesta: '¡Genial! Para 8 años tenemos el curso inicial 😊' });
await leerPendientes(await config());
await salida();
assert.equal(deTel('59170000043').at(-1), '¡Genial! Para 8 años tenemos el curso inicial 😊');
// Después de un reinicio del servidor (sin lo que tenía en memoria): lo guardado de la bienvenida (sección 49).
const tito = await chat(L1, '59170000044', 'Tito');
await escribe(tito.conv, 'Hola, info por favor');
avanzar(1_000);
const mBienv = (await uno(`insert into mensajes (conversacion_id, remitente, agente_id, contenido, creado_en) values ($1, 'agente', null, 'Hola, gracias por escribir ♟️', $2) returning id`, [tito.conv, iso(reloj.ahora)])).id;
await pg.query(`insert into siguelo_mensaje_origen (mensaje_id, origen, detalle) values ($1, 'bot', 'bienvenida')`, [mBienv]);
avanzar(MIN);
responder = () => ({ resumen: 'Pide info', puede_responder: true, respuesta: 'Soy Sofía 😊' });
await leerPendientes(await config());
await salida();
assert.equal(deTel('59170000044').length, 0, 'tampoco después de un reinicio');
// Con "Responder con IA" (lo pides tú) responde igual.
const forz = await responderConversacion(await config(), tito.conv);
assert.ok(forz.ok, forz.mensaje);
await salida();
assert.equal(deTel('59170000044').at(-1), 'Soy Sofía 😊');
paso('si el bot de bienvenida ya respondió el primer mensaje, la IA no agrega otro encima; sigue cuando el cliente contesta');

// ---------- Cuando no responde, queda anotado por qué ----------
const L4 = await linea('Sin negocio');
const mia = await chat(L4, '59170000034', 'Mía');
await escribe(mia.conv, 'Hola');
avanzar(MIN);
const antesNada = llamadas.length;
await leerPendientes(await config());
assert.equal(llamadas.length, antesNada, 'sin negocio no gasta una consulta');
const porQue = await uno(`select texto from siguelo_registro where contacto_id = $1 order by creado_en desc limit 1`, [mia.contacto.id]);
assert.match(porQue.texto, /IA no le respondió a \+59170000034: el número "Sin negocio" no está en ningún negocio/);
paso('cuando no responde (número sin negocio, IA apagada, tu número…), queda anotado por qué');

// ---------- "¿Por qué no responde?" ----------
const { estadoIA } = await import(R + 'ia/estado.ts');
await pg.query(`update siguelo_ia set modo = 'borrador', espera_min_seg = 20, espera_max_seg = 60 where empresa_id = $1`, [empresa]);
let est = await estadoIA(empresa);
assert.equal(est.listo, false);
assert.ok(est.general.some((r: any) => !r.ok && /Para aprobar/.test(r.titulo)));
assert.ok(est.general.some((r: any) => r.aviso && /Espera 20 a 60 segundos/.test(r.titulo)));
const sinNeg = est.numeros.find((n: any) => n.nombre === 'Sin negocio')!;
assert.ok(sinNeg.revisiones.some((r: any) => !r.ok && /No está en ningún negocio/.test(r.titulo)));
const quilla = est.numeros.find((n: any) => n.nombre === 'Quillacollo')!;
assert.equal(quilla.negocio, 'Tienda Quillacollo');
assert.ok(quilla.revisiones.some((r: any) => !r.ok && /casi no tiene información/.test(r.titulo)), 'la ficha de prueba es corta');
await pg.query(`update siguelo_ia set modo = 'automatico', espera_min_seg = 0, espera_max_seg = 0 where empresa_id = $1`, [empresa]);
est = await estadoIA(empresa);
await pg.query(`update siguelo_negocios set info_ia = $1 where id = $2`, ['Vendemos repuestos de motos: cadenas (120 Bs), frenos, llantas y aceite. Atendemos de lunes a sábado de 8 a 19.', nQuilla]);
assert.ok(est.general.some((r: any) => !r.ok && /Hubo un error hace poco/.test(r.titulo)), 'muestra el último error (de las pruebas de arriba)');
await pg.query(`delete from siguelo_registro where tipo = 'ia_error'`);
est = await estadoIA(empresa);
assert.ok(est.numeros.find((n: any) => n.nombre === 'Quillacollo')!.revisiones.every((r: any) => r.ok));
assert.equal(est.listo, true);
paso('"¿Por qué no responde?" revisa el modo, el horario, la espera y cada número (conectado, negocio, información)');

// Un número vinculado que todavía no tiene sesión (el CRM se acaba de actualizar y los reconecta de a uno):
// "Reconectándose", no "No está conectado" (en Conexiones dice "Conectado" y confundía).
{
  const ses = await import(new URL('./mock-sesiones.mjs', import.meta.url).href);
  const fsx = await import('node:fs');
  const pathx = await import('node:path');
  ses.linea.apagadas = [L1];
  const revQuilla = async () => (await estadoIA(empresa)).numeros.find((n: any) => n.nombre === 'Quillacollo')!.revisiones[0].titulo;
  assert.equal(await revQuilla(), 'No está conectado a WhatsApp', 'sin sesión guardada: hay que reconectarlo a mano');
  const dir = ses.carpetaAuth(L1);
  fsx.mkdirSync(dir, { recursive: true });
  fsx.writeFileSync(pathx.join(dir, 'creds.json'), JSON.stringify({ me: { id: '59171111111:1@s.whatsapp.net' } }));
  assert.equal(await revQuilla(), 'Reconectándose a WhatsApp', 'vinculado, esperando su turno para reconectarse');
  fsx.rmSync(dir, { recursive: true, force: true });
  ses.linea.apagadas = [];
}
paso('"¿Por qué no responde?": un número vinculado que todavía no volvió (después de actualizar el CRM) dice "Reconectándose"');

// ---------- La IA dice que no puede responder (ej. "¿dónde queda?" sin dirección): nunca queda en silencio ----------
await pg.query(`update siguelo_ia set si_no_sabe = 'espera', texto_espera = 'Déjame consultarlo y te respondo en un momento 🙏', avisos = jsonb_set(avisos, '{telefono}', '"59179999999"') where empresa_id = $1`, [empresa]);
const nora = await chat(L1, '59170000035', 'Nora');
await escribe(nora.conv, 'Sí, ¿dónde queda?');
avanzar(MIN);
const avisosNora = enviados.filter((e) => e.jid.startsWith('59179999999')).length;
responder = () => ({ resumen: 'Pregunta la ubicación', puede_responder: false, respuesta: '', necesita_al_dueno: false });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000035')).at(-1)?.texto, 'Déjame consultarlo y te respondo en un momento 🙏', 'el cliente recibe el "déjame consultarlo"');
assert.ok(enviados.filter((e) => e.jid.startsWith('59179999999')).length > avisosNora, 'y te avisa');
paso('si la IA dice que no puede responder (aunque no lo marque como "necesita al dueño"), manda el "déjame consultarlo" y te avisa');

// ---------- Si la base no acepta la ubicación (SQL sin pegar), igual responde: texto + link, y lo anota ----------
await pg.query(`alter table siguelo_ia_salida drop constraint siguelo_ia_salida_tipo_check`);
await pg.query(`alter table siguelo_ia_salida add constraint siguelo_ia_salida_tipo_check check (tipo in ('texto', 'imagen', 'pdf', 'documento', 'audio')) not valid`);
const oto = await chat(L1, '59170000036', 'Otto');
await escribe(oto.conv, '¿Dónde queda?');
avanzar(MIN);
responder = (l) => ({ resumen: 'Pregunta la ubicación', puede_responder: true, respuesta: 'Estamos en la Av. Blanco Galindo km 13 📍', ubicacion: /- (u\d+): ESTE negocio/.exec(l.sistema)?.[1] });
await leerPendientes(await config());
await salida();
const aOtto = enviados.filter((e) => e.jid.startsWith('59170000036'));
assert.equal(aOtto[0]?.texto, 'Estamos en la Av. Blanco Galindo km 13 📍', 'la respuesta sale igual');
assert.match(aOtto[1]?.texto ?? '', /📍 Tienda Quillacollo \(Quillacollo\) — Av\. Blanco Galindo km 13\nhttps:\/\/maps\.google\.com\/\?q=-17\.3935,-66\.157/, 'y la ubicación como link');
assert.match((await uno(`select texto from siguelo_registro where tipo = 'ia_error' order by creado_en desc limit 1`)).texto, /no se pudo guardar la respuesta para Otto/);
const { estadoIA: estadoOtra } = await import(R + 'ia/estado.ts');
assert.ok((await estadoOtra(empresa)).general.some((r: any) => !r.ok && /le falta la última versión/.test(r.titulo)), 'el panel avisa que falta pegar el SQL');
await pg.query(`alter table siguelo_ia_salida drop constraint siguelo_ia_salida_tipo_check`);
await pg.query(`alter table siguelo_ia_salida add constraint siguelo_ia_salida_tipo_check check (tipo in ('texto', 'imagen', 'pdf', 'documento', 'audio', 'ubicacion'))`);
assert.ok((await estadoOtra(empresa)).general.some((r: any) => r.ok && /Base de datos al día/.test(r.titulo)));
paso('si la base no acepta la ubicación, igual le responde (texto y link), lo anota y el panel pide pegar el SQL');

// ---------- Te pregunta por WhatsApp (R12), le respondes, se lo dice al cliente y lo aprende para los demás ----------
await pg.query(`update siguelo_ia set modo = 'automatico', si_no_sabe = 'espera', avisos = $2::jsonb where empresa_id = $1`, [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: null, tipos: { pregunta: true, compro: true }, max_dia: 30, juntar_min: 5 })]);
const pia = await chat(L1, '59170000037', 'Pía');
await escribe(pia.conv, '¿Tienen estacionamiento?');
avanzar(MIN);
responder = () => ({ resumen: 'Pregunta por estacionamiento', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta si hay estacionamiento' });
await leerPendientes(await config());
await salida();
const avisoR = enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto;
const codigo = /R(\d+) tu respuesta/.exec(avisoR)?.[1];
assert.ok(codigo, `el aviso trae el código para responder: ${avisoR}`);
assert.match(avisoR, /Pía.*Pregunta si hay estacionamiento/s);
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000037')).at(-1)?.texto, 'Déjame consultarlo y te respondo en un momento 🙏');
// Le respondes desde tu WhatsApp personal, al mismo número del CRM.
const dueno = yo;
await escribe(dueno.conv, `R${codigo} Sí, tenemos estacionamiento gratis atrás del local`);
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /el dueño te dijo qué responderle/);
  assert.match(l.usuario, /Lo que preguntó el cliente: ¿Tienen estacionamiento\?\nRespuesta del dueño: Sí, tenemos estacionamiento gratis atrás del local/);
  return { respuesta: '¡Sí! Tenemos estacionamiento gratis atrás del local 🚗' };
};
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000037')).at(-1)?.texto, '¡Sí! Tenemos estacionamiento gratis atrás del local 🚗', 'el cliente recibe tu respuesta');
assert.match(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto, new RegExp(`✅ R${codigo}: le respondí a \\*Pía\\*.*Lo aprendí`));
const aprendida = await uno(`select pregunta, respuesta, negocio_id from siguelo_aprendido where respuesta like '%estacionamiento gratis%'`);
assert.equal(aprendida.negocio_id, nQuilla);
assert.equal(aprendida.pregunta, '¿Tienen estacionamiento?');
// Otro cliente pregunta lo mismo: la IA ya lo sabe.
const quique = await chat(L1, '59170000038', 'Quique');
await escribe(quique.conv, 'Hola, ¿hay parqueo?');
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /RESPUESTAS QUE YA DIO EL DUEÑO[\s\S]*estacionamiento gratis atrás del local/, 'lo aprendido va a la IA para los demás clientes');
  return { resumen: 'Pregunta por parqueo', puede_responder: true, respuesta: 'Sí, hay estacionamiento gratis atrás del local 🚗' };
};
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000038')).at(-1)?.texto, 'Sí, hay estacionamiento gratis atrás del local 🚗');
// Sin código y con varias preguntas esperando: te pide el código.
await escribe(dueno.conv, 'Sí, abrimos los domingos');
avanzar(MIN);
await leerPendientes(await config());
await salida();
assert.match(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto, /preguntas esperando: respóndeme con el código/);
await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
// Sin código: si hay una sola pregunta esperando, se usa igual.
const rosa = await chat(L1, '59170000039', 'Rosa');
await escribe(rosa.conv, '¿Aceptan tarjeta?');
avanzar(MIN);
responder = () => ({ resumen: 'Pregunta por tarjeta', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta si aceptan tarjeta' });
await leerPendientes(await config());
await salida();
await escribe(dueno.conv, 'Sí, aceptamos tarjeta y QR');
avanzar(MIN);
responder = () => ({ es_respuesta: true, respuesta: 'Sí, aceptamos tarjeta y QR 😊' });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000039')).at(-1)?.texto, 'Sí, aceptamos tarjeta y QR 😊');
paso('te pregunta por WhatsApp con un código; tu respuesta le llega al cliente y la aprende para responderle a los demás');

// ---------- El código que ya se respondió (o que no existe): te lo dice, no se queda callado ----------
await escribe(dueno.conv, `R${codigo} Sí, también hay parqueo para motos`);
avanzar(MIN);
await leerPendientes(await config());
await salida();
assert.match(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto, new RegExp(`R${codigo} ya estaba respondida.*Pía`), 'te avisa que ya estaba respondida');
await escribe(dueno.conv, 'R99999 hola');
avanzar(MIN);
await leerPendientes(await config());
await salida();
assert.match(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto, /No encuentro la pregunta R99999/);
paso('si respondes un código que ya se respondió (o que no existe), te lo dice');

// ---------- El encargado escribe desde el ID interno de WhatsApp (LID): igual se lo reconoce ----------
const { olvidarDestinos } = await import(new URL('../server/src/whatsapp/destino.ts', import.meta.url).href);
olvidarDestinos();
whatsappFalso.lidPn = { '278683399024999': '59179999999' };
const encargadoLid = await chat(L1, '278683399024999', 'Encargado');
const nicolas = await chat(L1, '59170000045', 'Nico');
await escribe(nicolas.conv, '¿Tienen clases de robótica?');
avanzar(MIN);
responder = () => ({ resumen: 'Pregunta robótica', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta por robótica', aviso: 'pregunta' });
await leerPendientes(await config());
await salida();
const codNico = /R(\d+) tu respuesta/.exec(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto)?.[1];
assert.ok(codNico);
await escribe(encargadoLid.conv, `R${codNico} Sí, los sábados a las 10`);
avanzar(MIN);
responder = () => ({ respuesta: '¡Justo me confirmaron! Sí, hay robótica los sábados a las 10 🤖' });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000045')).at(-1)?.texto, '¡Justo me confirmaron! Sí, hay robótica los sábados a las 10 🤖', 'la respuesta del encargado le llega al cliente');
assert.match(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto, new RegExp(`✅ R${codNico}: le respondí a \\*Nico\\*`), 'y al encargado le llega la confirmación a su número real');
whatsappFalso.lidPn = {};
paso('el encargado que escribe desde el ID interno de WhatsApp se reconoce igual (su respuesta sale y le confirma)');

// ---------- "Déjame consultarlo" + mientras tanto sigue la conversación; tu respuesta retoma la pregunta ----------
await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
const lu = await chat(L1, '59170000040', 'Lu');
await escribe(lu.conv, '¿Tienen clases los domingos?');
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /"seguir"/, 'la IA sabe que puede seguir la conversación');
  return { resumen: 'Pregunta por los domingos', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta si hay clases los domingos', aviso: 'pregunta', seguir: 'Mientras tanto, ¿quieres que te pase los horarios de la semana?' };
};
await leerPendientes(await config());
await salida();
const deLu = () => enviados.filter((e) => e.jid.startsWith('59170000040')).map((e) => e.texto);
assert.equal(deLu().at(-1), 'Déjame consultarlo y te respondo en un momento 🙏 Mientras tanto, ¿quieres que te pase los horarios de la semana?', 'déjame consultarlo, y la conversación sigue');
const codigoLu = /R(\d+) tu respuesta/.exec(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!.texto)?.[1];
assert.ok(codigoLu);
// Lu sigue la conversación: la IA le responde normal.
await escribe(lu.conv, 'Sí, pásame los horarios');
avanzar(MIN);
responder = () => ({ resumen: 'Pide horarios', puede_responder: true, respuesta: 'Lunes a viernes de 15:00 a 19:00 ⏰' });
await leerPendientes(await config());
await salida();
assert.equal(deLu().at(-1), 'Lunes a viernes de 15:00 a 19:00 ⏰');
// Otra pregunta que no sabe, al rato: no repite el "déjame consultarlo", pero no la deja sin nada.
await escribe(lu.conv, '¿Y hay descuento por hermanos?');
avanzar(MIN);
// El "déjame consultarlo" salió hace menos de 2 minutos.
await pg.query(`update siguelo_ia_lecturas set espera_enviada = $2 where conversacion_id = $1`, [lu.conv, new Date(Date.now() - 30_000).toISOString()]);
responder = () => ({ resumen: 'Pregunta descuento', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta por descuento de hermanos', aviso: 'pregunta', seguir: 'Mientras tanto, ¿para cuántos niños sería?' });
await leerPendientes(await config());
await salida();
assert.equal(deLu().at(-1), 'Mientras tanto, ¿para cuántos niños sería?', 'sin repetir el "déjame consultarlo" de hace un momento');
// Respondes con el código: la IA retoma la pregunta y tiene en cuenta lo que se habló mientras tanto.
await escribe(dueno.conv, `R${codigoLu} Sí, los domingos de 10 a 12`);
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /Justo me confirmaron/, 'retoma la pregunta con naturalidad');
  assert.match(l.usuario, /Lo que preguntó el cliente: ¿Tienen clases los domingos\?/);
  assert.match(l.usuario, /Lo último de la conversación[\s\S]*Cliente: Sí, pásame los horarios[\s\S]*Cliente: ¿Y hay descuento por hermanos\?/, 'con lo que se habló mientras tanto');
  return { respuesta: '¡Justo me confirmaron lo de los domingos! Sí, hay clases de 10 a 12 😊' };
};
await leerPendientes(await config());
await salida();
assert.equal(deLu().at(-1), '¡Justo me confirmaron lo de los domingos! Sí, hay clases de 10 a 12 😊');
paso('"déjame consultarlo" + "mientras tanto…" para seguir la conversación; al responderle tú, la IA retoma la pregunta');


// ---------- La secretaria de la sucursal: el cliente que pide algo puntual puede llamarla y no queda esperando ----------
await pg.query(`update siguelo_negocios set secretaria_telefono = '59171112222', secretaria_nombre = 'Ana' where id = $1`, [nQuilla]);
olvidarNegocios();
const cSec1 = await chat(L1, '59170007801', 'Mía');
await escribe(cSec1.conv, 'Quiero coordinar una clase especial para el cumpleaños de mi hijo el sábado');
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /Secretaria o encargado de la sucursal \(para llamar o coordinar directo\): Ana al 71112222/, 'la IA tiene el número de la secretaria en la ficha');
  assert.match(l.sistema, /algo muy específico[\s\S]*número de la secretaria/, 'y sabe cuándo darlo');
  return { resumen: 'Clase especial de cumpleaños', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Quiere una clase especial el sábado', aviso: 'pregunta', seguir: '' };
};
await leerPendientes(await config());
await salida();
const deSec1 = () => enviados.filter((e) => e.jid.startsWith('59170007801')).map((e) => e.texto);
assert.equal(
  deSec1().at(-1),
  'Déjame consultarlo y te respondo en un momento 🙏\n\n📞 Si prefieres coordinarlo directo, puedes llamar o escribir a Ana, la secretaria de Quillacollo, al 71112222.',
  'con el "déjame consultarlo" va el número de la secretaria',
);
assert.match(enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)?.texto ?? '', /Quiere una clase especial/, 'y a ti igual te llega el aviso');
// Si la IA ya le dio el número en su respuesta, no se repite.
const cSec2 = await chat(L1, '59170007802', 'Teo');
await escribe(cSec2.conv, '¿Puedo hablar con alguien para un caso especial de mi hija?');
avanzar(MIN);
responder = () => ({ resumen: 'Caso especial', puede_responder: true, respuesta: 'Claro, puedes llamar a Ana, nuestra secretaria, al 71112222 📞', necesita_al_dueno: false });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170007802')).at(-1)?.texto, 'Claro, puedes llamar a Ana, nuestra secretaria, al 71112222 📞');
// Dos secretarias (turno mañana y turno tarde): van las dos.
await pg.query(`update siguelo_negocios set secretarias = $2 where id = $1`, [nQuilla, JSON.stringify([{ nombre: 'Grecia (turno mañana)', telefono: '59160605088' }, { nombre: 'Nilda (turno tarde)', telefono: '75924514' }])]);
olvidarNegocios();
const cSec4 = await chat(L1, '59170007804', 'Rosa');
await escribe(cSec4.conv, 'Necesito cambiar el horario de mi hija solo por esta semana');
avanzar(MIN);
responder = (l) => {
  assert.match(l.sistema, /Secretaria o encargado de la sucursal \(para llamar o coordinar directo\): Grecia \(turno mañana\) al 60605088 o Nilda \(turno tarde\) al 75924514/);
  return { resumen: 'Cambio de horario', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Quiere cambiar el horario esta semana', aviso: 'pregunta', seguir: '' };
};
await leerPendientes(await config());
await salida();
assert.equal(
  enviados.filter((e) => e.jid.startsWith('59170007804')).at(-1)?.texto,
  'Déjame consultarlo y te respondo en un momento 🙏\n\n📞 Si prefieres coordinarlo directo, puedes llamar o escribir a la secretaria de Quillacollo: Grecia (turno mañana) al 60605088 o Nilda (turno tarde) al 75924514.',
);
await pg.query(`update siguelo_negocios set secretarias = '[]'::jsonb where id = $1`, [nQuilla]);
// Sin número de secretaria, el "déjame consultarlo" queda como siempre (ya se probó arriba) y la ficha no la menciona.
await pg.query(`update siguelo_negocios set secretaria_telefono = null, secretaria_nombre = null where id = $1`, [nQuilla]);
olvidarNegocios();
const cSec3 = await chat(L1, '59170007803', 'Ugo');
await escribe(cSec3.conv, '¿Hacen clases a domicilio?');
avanzar(MIN);
responder = (l) => {
  assert.doesNotMatch(l.sistema, /Secretaria o encargado de la sucursal|número de la secretaria/);
  return { resumen: 'Clases a domicilio', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta por clases a domicilio', aviso: 'pregunta', seguir: '' };
};
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170007803')).at(-1)?.texto, 'Déjame consultarlo y te respondo en un momento 🙏');
paso('el número de la secretaria de la sucursal va con el "déjame consultarlo" y la IA lo da cuando piden algo puntual');

// ---------- Cada negocio con su número de avisos; todo aviso trae código (y solo las preguntas se aprenden) ----------
await pg.query(`update siguelo_negocios set avisos_telefono = '59178888888' where id = $1`, [nQuilla]);
await pg.query(`update siguelo_ia set avisos = jsonb_set(avisos, '{tipos}', '{"pregunta": true, "humano": true, "molesto": true, "compro": true}'::jsonb) where empresa_id = $1`, [empresa]);
const sole = await chat(L1, '59170000042', 'Sole');
await escribe(sole.conv, 'Quiero hablar con una persona, por favor');
avanzar(MIN);
responder = () => ({ resumen: 'Pide hablar con una persona', puede_responder: true, respuesta: 'Claro, en un momento te atiende alguien del equipo 🙌', aviso: 'humano', motivo: 'Pide hablar con una persona' });
await leerPendientes(await config());
await salida();
const alEncargado = enviados.filter((e) => e.jid.startsWith('59178888888')).at(-1)?.texto ?? '';
assert.match(alEncargado, /Sole.*Pide hablar con una persona/s, 'el aviso de Quillacollo llega al número de avisos de Quillacollo');
const codHumano = /Para contestarle desde aquí: \*R(\d+) tu mensaje\*/.exec(alEncargado)?.[1];
assert.ok(codHumano, `un aviso que no es pregunta también trae su código: ${alEncargado}`);
// El encargado responde desde su número: le llega a Sole y no queda en "Lo que aprendió".
const encargado = await chat(L1, '59178888888', 'Encargado');
await escribe(encargado.conv, `R${codHumano} Hola Sole, soy Marta de Quillacollo, ¿en qué te ayudo?`);
avanzar(MIN);
const llamadasAntesEnc = llamadas.length;
responder = () => ({ respuesta: 'Hola Sole, soy Marta de Quillacollo, ¿en qué te ayudo? 😊' });
const aprendidasAntes = (await uno(`select count(*)::int n from siguelo_aprendido`)).n;
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000042')).at(-1)?.texto, 'Hola Sole, soy Marta de Quillacollo, ¿en qué te ayudo? 😊');
assert.ok(llamadas.slice(llamadasAntesEnc).every((l) => !/Lees la conversación con un cliente/.test(l.sistema)), 'al encargado no le responde como a un cliente');
assert.equal((await uno(`select count(*)::int n from siguelo_aprendido`)).n, aprendidasAntes, 'un "quiere hablar con una persona" no se aprende');
assert.match(enviados.filter((e) => e.jid.startsWith('59178888888')).at(-1)!.texto, new RegExp(`✅ R${codHumano}: le respondí a \\*Sole\\*`), 'la confirmación va al número que respondió');
await pg.query(`update siguelo_negocios set avisos_telefono = null where id = $1`, [nQuilla]);
paso('cada negocio puede tener su número de avisos; todo aviso trae código y solo las preguntas se aprenden');

// ---------- Botón "Responder con IA" de la bandeja: responde sí o sí, al momento ----------
const antesIA = await uno(`select modo, espera_min_seg, espera_max_seg from siguelo_ia where empresa_id = $1`, [empresa]);
await pg.query(`update siguelo_ia set modo = 'borrador', espera_min_seg = 120, espera_max_seg = 120 where empresa_id = $1`, [empresa]);
const leo = await chat(L2, '59170000055', 'Leo');
await escribe(leo.conv, 'Hola, ¿tienen frenos para moto?');
avanzar(3 * 60 * MIN);
await escribe(leo.conv, 'Ahorita te confirmo', 'agente', usuario);
avanzar(MIN);
responder = (l) => (/pidió que le respondas AHORA/.test(l.extra || '') ? { resumen: 'Pregunta por frenos', puede_responder: true, respuesta: 'Sí, Leo, tenemos frenos para moto 👍' } : { resumen: 'Pregunta por frenos', puede_responder: false });
const forzada = await responderConversacion(await config(), leo.conv);
assert.equal(forzada.ok, true, forzada.mensaje);
assert.match(forzada.mensaje, /^respondiendo: "Sí, Leo, tenemos frenos/);
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000055')).at(-1)?.texto, 'Sí, Leo, tenemos frenos para moto 👍', 'sale al momento aunque esté "para aprobar", el mensaje sea de hace 3 h y una persona haya escrito después');
assert.match((await uno(`select texto from siguelo_registro where contacto_id = $1 and tipo = 'ia' order by creado_en desc limit 1`, [leo.contacto.id])).texto, /a pedido/);
// Si no sabe, manda el "déjame consultarlo" y te avisa; sin mensajes del cliente no hay a qué responder.
await escribe(leo.conv, '¿Y hacen envíos a Oruro?');
avanzar(MIN);
responder = () => ({ resumen: 'Pregunta por envíos', puede_responder: false, necesita_al_dueno: true, motivo: 'Pregunta si hacen envíos a Oruro' });
const noSabe = await responderConversacion(await config(), leo.conv);
assert.equal(noSabe.ok, true, noSabe.mensaje);
await salida();
assert.match(enviados.filter((e) => e.jid.startsWith('59170000055')).at(-1)?.texto ?? '', /consult/i, 'manda el "déjame consultarlo"');
const vacio = await chat(L2, '59170000056', 'Nadie');
assert.equal((await responderConversacion(await config(), vacio.conv)).ok, false);
await pg.query(`update siguelo_ia set modo = $2, espera_min_seg = $3, espera_max_seg = $4 where empresa_id = $1`, [empresa, antesIA.modo, antesIA.espera_min_seg, antesIA.espera_max_seg]);
paso('"Responder con IA": responde al momento aunque sola no lo hubiera hecho (para aprobar, mensaje viejo, ya escribió una persona)');

// ---------- Notas de voz: la IA las pasa a texto y las responde ----------
const vale = await chat(L1, '59170000061', 'Vale');
audios['nota1.ogg'] = 'Hola, ¿hasta qué hora atienden hoy? 😊';
sinModeloNuevo = true;
await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, media_url, creado_en) values ($1, 'cliente', 'audio', '', 'https://media.prueba/nota1.ogg', $2)`, [vale.conv, iso(reloj.ahora)]);
avanzar(MIN);
responder = (l) => (/\[nota de voz\] Hola, ¿hasta qué hora atienden hoy\? 😊/.test(l.usuario) ? { resumen: 'Pregunta el horario', puede_responder: true, respuesta: 'Hola Vale, hoy atendemos de 8 a 19 😊' } : { resumen: 'Mandó un audio', puede_responder: false });
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000061')).at(-1)?.texto, 'Hola Vale, hoy atendemos de 8 a 19 😊', 'responde lo que dijo en el audio');
assert.equal((await uno(`select contenido from mensajes where conversacion_id = $1 and tipo = 'audio'`, [vale.conv])).contenido, 'Hola, ¿hasta qué hora atienden hoy? 😊', 'la transcripción queda en el chat');
assert.deepEqual(modelosAudio.slice(-2), ['gpt-4o-mini-transcribe', 'whisper-1'], 'si la cuenta no tiene el modelo nuevo, usa whisper-1');
// Ya transcrito no se vuelve a mandar a OpenAI; si no se puede escuchar, la IA le pide que lo escriba.
const transcripcionesAntes = modelosAudio.length;
sinModeloNuevo = false;
await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, media_url, creado_en) values ($1, 'cliente', 'audio', '', 'https://media.prueba/perdido.ogg', $2)`, [vale.conv, iso(reloj.ahora)]);
avanzar(MIN);
responder = (l) => {
  assert.match(l.usuario, /\[nota de voz\] Hola, ¿hasta qué hora/);
  assert.match(l.usuario, /\[nota de voz que no se pudo escuchar\]/);
  return { resumen: 'Audio que no se escucha', puede_responder: true, respuesta: 'Perdona, no pude escuchar tu audio, ¿me lo escribes? 🙏' };
};
await leerPendientes(await config());
await salida();
assert.equal(modelosAudio.length, transcripcionesAntes, 'el audio ya transcrito no se transcribe otra vez (y el que no se pudo bajar no llega a OpenAI)');
assert.match((await uno(`select texto from siguelo_registro where contacto_id = $1 and tipo = 'ia_error' order by creado_en desc limit 1`, [vale.contacto.id])).texto, /no se pudo escuchar una nota de voz/);
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000061')).at(-1)?.texto, 'Perdona, no pude escuchar tu audio, ¿me lo escribes? 🙏');
paso('notas de voz: la IA las pasa a texto, las responde y la transcripción queda en el chat');

// ---------- Respuesta rápida con varios mensajes (como un flujo): salen todos, en orden ----------
await uno(`insert into respuestas_rapidas (empresa_id, titulo, contenido, tipo, partes) values ($1, 'Horarios completos', 'Estos son nuestros horarios:', 'texto', $2::jsonb) returning id`, [empresa, JSON.stringify([{ tipo: 'texto', contenido: 'Sábados de 10:00 a 12:00', media_url: null }, { tipo: 'imagen', contenido: 'Mapa de horarios', media_url: 'https://x/horarios.jpg' }])]);
const nico = await chat(L1, '59170000071', 'Nico');
await escribe(nico.conv, '¿Qué horarios tienen?');
avanzar(MIN);
let vistoRapidas = '';
responder = (l) => {
  vistoRapidas = l.sistema;
  return { resumen: 'Pide horarios', puede_responder: true, respuesta: '¡Hola Nico! Te paso los horarios 👇', respuestas_rapidas: [idDe(l, 'r', '"Horarios completos"')] };
};
await leerPendientes(await config());
await salida();
assert.match(vistoRapidas, /"Horarios completos".*Estos son nuestros horarios: \/ Sábados de 10:00 a 12:00 \/ \[imagen\] Mapa de horarios/, 'la IA sabe todo lo que dice');
const aNico = enviados.filter((e) => e.jid.startsWith('59170000071'));
assert.deepEqual(aNico.map((e) => e.imagen ?? e.texto), ['¡Hola Nico! Te paso los horarios 👇', 'Estos son nuestros horarios:', 'Sábados de 10:00 a 12:00', 'https://x/horarios.jpg']);
assert.equal(aNico[3].texto, 'Mapa de horarios', 'la imagen con su texto');
paso('una respuesta rápida con varios mensajes (texto, texto e imagen) sale completa y en orden');

// ---------- Desde tu WhatsApp le preguntas al asistente por tus datos (a cualquier número) ----------
let vistoAsistente = '';
responder = (l) => {
  if (!/Eres el asistente de SígueloCRM/.test(l.sistema)) return { resumen: 'x' };
  vistoAsistente = l.sistema;
  if (/RESULTADOS DE TUS CONSULTAS/.test(l.extra || '')) {
    const res = JSON.parse((l.extra || '').split('\n').find((x) => x.startsWith('[')) || '[]');
    return { respuesta: `Esta semana escribieron *${res[0].resultado.escribieron}* personas en todas las sedes.`, acciones: [] };
  }
  return { respuesta: '', acciones: [], consultas: [{ tipo: 'resumen', negocio: null }] };
};
const antesDatos = enviados.length;
await escribe(yo.conv, '¿Cuántas personas escribieron esta semana en todas las sedes?');
avanzar(MIN);
await leerPendientes(await config());
await salida();
const alDueno = enviados.slice(antesDatos).filter((e) => e.jid.startsWith('59179999999'));
assert.equal(alDueno.length, 1, 'una sola respuesta');
assert.match(alDueno[0].texto, /^🤖 Esta semana escribieron \*\d+\* personas en todas las sedes\.$/);
assert.equal(alDueno[0].linea, L1, 'te responde por el mismo número al que le escribiste (Quillacollo)');
assert.match(vistoAsistente, /Te escribe por WhatsApp desde su celular/);
const antesGracias = enviados.length;
await escribe(yo.conv, 'Gracias 👍');
avanzar(MIN);
await leerPendientes(await config());
await salida();
assert.equal(enviados.length, antesGracias, 'a un "gracias" no le responde');
// El número de avisos de un encargado de sucursal no ve los datos de todas.
await pg.query(`update siguelo_negocios set avisos_telefono = '59178888888' where id = $1`, [nQuilla]);
olvidarNegocios();
await escribe(encargado.conv, '¿Cuántos escribieron hoy en todas las sedes?');
avanzar(MIN);
await leerPendientes(await config());
await salida();
assert.match(enviados.filter((e) => e.jid.startsWith('59178888888')).at(-1)!.texto, /solo se responden al número principal de avisos/);
await pg.query(`update siguelo_negocios set avisos_telefono = null where id = $1`, [nQuilla]);
paso('desde tu WhatsApp le preguntas al asistente por tus datos (a cualquier número) y te responde ahí; solo a tu número principal');

// ---------- Ponerse al día: lo que llegó con el número desconectado o restringido ----------
const { chatsSinRespuesta } = await import(R + 'ia/alDia.ts');
const gina = await chat(L2, '59170000077', 'Gina');
await escribe(gina.conv, 'Hola, ¿tienen cadenas?');
await pg.query(`update conversaciones set ultima_actividad = $2 where id = $1`, [gina.conv, iso(reloj.ahora)]);
avanzar(3 * 60 * MIN); // el número vuelve 3 horas después
responder = () => ({ resumen: 'Pregunta por cadenas', puede_responder: true, respuesta: 'Hola Gina, sí tenemos cadenas: 120 Bs. Perdona la demora 🙏' });
const antesGina = enviados.length;
await leerPendientes(await config());
await salida();
assert.equal(enviados.filter((e) => e.jid.startsWith('59170000077')).length, 0, 'sola, la IA no responde un mensaje de hace más de 2 horas');
const sinResp = await chatsSinRespuesta(empresa, L2);
assert.ok(sinResp.some((x: any) => x.conversacion_id === gina.conv), 'Gina aparece entre los que quedaron sin respuesta');
assert.ok(sinResp.every((x: any) => x.linea_id === L2), 'solo los del número elegido');
const rGina = await responderConversacion(await config(), gina.conv, true);
assert.match(rGina.mensaje, /^(respondiendo|respuesta lista)/, rGina.mensaje);
await salida();
assert.match(enviados.slice(antesGina).find((e) => e.jid.startsWith('59170000077'))!.texto, /Perdona la demora/);
assert.ok(!(await chatsSinRespuesta(empresa, L2)).some((x: any) => x.conversacion_id === gina.conv), 'ya respondido: deja de aparecer');
// Los frenos de siempre siguen: un chat con la IA apagada no se responde aunque esté pendiente.
const hilda = await chat(L2, '59170000078', 'Hilda');
await escribe(hilda.conv, '¿Precio?');
await pg.query(`insert into siguelo_ia_lecturas (conversacion_id, empresa_id, linea_id, sin_respuestas) values ($1, $2, $3, true)`, [hilda.conv, empresa, L2]);
avanzar(3 * 60 * MIN);
const rHilda = await responderConversacion(await config(), hilda.conv, true);
assert.match(rHilda.mensaje, /apagaste la IA en este chat/);
// Lo que no hay que responder no vuelve a aparecer la próxima vez que revisas.
const listados = async () => (await chatsSinRespuesta(empresa, L2)).map((x: any) => x.conversacion_id);
assert.ok(!(await listados()).includes(hilda.conv), 'con la IA apagada en ese chat: no aparece');
const pao = await chat(L2, '59170000079', 'Pao');
await pg.query(`update contactos set etapa_id = $2 where id = $1`, [pao.contacto.id, perdida.id]);
await escribe(pao.conv, '¿Siguen con el curso?');
const rita = await chat(L2, '59170000080', 'Rita');
await escribe(rita.conv, 'Ok gracias');
avanzar(3 * 60 * MIN);
assert.ok(!(await listados()).includes(pao.conv), 'en "Venta perdida": no aparece');
assert.ok((await listados()).includes(rita.conv));
responder = () => ({ resumen: 'Agradece', puede_responder: true, respuesta: '' });
const rRita = await responderConversacion(await config(), rita.conv, true);
assert.match(rRita.mensaje, /no le respondió: la IA no vio nada que contestar/);
assert.ok(!(await listados()).includes(rita.conv), 'ya lo revisó sin responder: no vuelve a aparecer');
avanzar(MIN);
await escribe(rita.conv, '¿Y el precio del curso?');
avanzar(3 * 60 * MIN);
assert.ok((await listados()).includes(rita.conv), 'si vuelve a escribir, aparece otra vez');
paso('ponerse al día: responde lo que quedó sin respuesta (más de 2 horas), con los demás frenos de siempre; lo que no hay que responder no vuelve a aparecer');

// Con masivos, un número toca cientos de chats en 4 días (le escribimos nosotros y el cliente no contestó).
// "Revisar" tiene que encontrar rápido y bien los pocos donde el cliente sí escribió después.
{
  const L4 = await linea('Masivos');
  const t0 = iso(reloj.ahora);
  await pg.query(
    `insert into conversaciones (linea_id, contacto_telefono, contacto_nombre, estado, creado_en, ultima_actividad)
     select $1, '5917100' || lpad(g::text, 4, '0'), 'Masivo ' || g, 'abierto', $2, $2 from generate_series(1, 400) g`,
    [L4, t0],
  );
  await pg.query(`insert into mensajes (conversacion_id, remitente, contenido, creado_en) select id, 'agente', 'Promo febrero gratis', $2 from conversaciones where linea_id = $1`, [L4, t0]);
  const idDeMasivo = async (n: number) => (await uno(`select id from conversaciones where linea_id = $1 and contacto_nombre = $2`, [L4, `Masivo ${n}`])).id;
  avanzar(MIN);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 250]) await escribe(await idDeMasivo(n), 'Me interesa, ¿horarios?');
  // Uno que escribió mucho (más de 1000 mensajes: Supabase los da por páginas).
  await pg.query(`insert into mensajes (conversacion_id, remitente, contenido, creado_en) select $1, 'cliente', 'msg ' || g, $2 from generate_series(1, 1100) g`, [await idDeMasivo(8), iso(reloj.ahora)]);
  avanzar(MIN);
  await escribe(await idDeMasivo(6), 'Hola, te paso los horarios', 'agente'); // ya le respondimos
  await pg.query(`insert into mensajes (conversacion_id, remitente, contenido, creado_en, estado_entrega) values ($1, 'agente', 'No salió', $2, 'error')`, [await idDeMasivo(7), iso(reloj.ahora)]); // no le llegó: sigue esperando
  avanzar(3 * 60 * MIN);
  const lista = await chatsSinRespuesta(empresa, L4);
  const nombres = lista.map((x: any) => x.nombre).sort();
  assert.deepEqual(nombres, ['Masivo 1', 'Masivo 2', 'Masivo 250', 'Masivo 3', 'Masivo 4', 'Masivo 5', 'Masivo 7', 'Masivo 8'], 'solo los que escribieron después del masivo y no les respondimos');
  assert.ok(lista.every((x: any) => x.linea_id === L4 && x.telefono.startsWith('5917100')), 'con su número y su teléfono');
  // Más días para atrás: uno que escribió hace 10 días solo aparece al pedir 15; y por qué quedan fuera otros.
  const { revisarSinRespuesta } = await import(R + 'ia/alDia.ts');
  const viejo = await idDeMasivo(300);
  await pg.query(`insert into mensajes (conversacion_id, remitente, contenido, creado_en) values ($1, 'cliente', '¿Hay cupos?', $2)`, [viejo, iso(reloj.ahora - 10 * 24 * 60 * MIN)]);
  await pg.query(`update conversaciones set ultima_actividad = $2 where id = $1`, [viejo, iso(reloj.ahora - 10 * 24 * 60 * MIN)]);
  await pg.query(`delete from mensajes where conversacion_id = $1 and remitente = 'agente'`, [viejo]);
  assert.ok(!(await chatsSinRespuesta(empresa, L4)).some((x: any) => x.conversacion_id === viejo), 'con 4 días no aparece');
  assert.ok((await chatsSinRespuesta(empresa, L4, 15)).some((x: any) => x.conversacion_id === viejo), 'con 15 días sí');
  await pg.query(`insert into siguelo_ia_lecturas (conversacion_id, empresa_id, linea_id, sin_respuestas) values ($1, $2, $3, true)`, [await idDeMasivo(1), empresa, L4]);
  const rev = await revisarSinRespuesta(empresa, L4, 99);
  assert.equal(rev.chats.length, 8, 'más de 30 días se toma como 30; Masivo 1 queda fuera (IA apagada) y entra el de hace 10 días');
  assert.deepEqual(rev.apartados[L4], { perdida: 0, apagada: 1, revisados: 0, en_camino: 0 }, 'dice por qué quedó fuera');
  // Se limpia para que no cuente en las pruebas que siguen.
  await pg.query(`delete from conversaciones where linea_id = $1`, [L4]);
  await pg.query(`delete from lineas_whatsapp where id = $1`, [L4]);
}
paso('ponerse al día con cientos de chats de un masivo: encuentra solo los que escribieron después (rápido); se puede ir hasta 30 días atrás y dice por qué otros quedan fuera');

// "Todos": cada número con su propia fila, a la vez (uno con muchos no deja a otro para el final).
const { ponerseAlDia, progresoAlDia, PAUSA_AL_DIA_MS } = await import(R + 'index.ts');
PAUSA_AL_DIA_MS.min = 0;
PAUSA_AL_DIA_MS.max = 0;
const deQuilla = await chat(L1, '59170000081', 'Iván');
const deCercado = await chat(L2, '59170000082', 'Juana');
for (const x of [deQuilla, deCercado]) {
  await escribe(x.conv, 'Hola, ¿siguen atendiendo?');
  await pg.query(`update conversaciones set ultima_actividad = $2 where id = $1`, [x.conv, iso(reloj.ahora)]);
}
avanzar(5 * 60 * MIN);
responder = () => ({ resumen: 'Pregunta si atienden', puede_responder: true, respuesta: 'Sí, atendemos. Perdona la demora 🙏' });
const rTodos = await ponerseAlDia(empresa, null);
assert.ok(rTodos.ok, rTodos.mensaje);
for (let i = 0; i < 200 && progresoAlDia(empresa).some((p: any) => p.activo); i++) await new Promise((r) => setTimeout(r, 50));
const filasAlDia = progresoAlDia(empresa);
assert.ok(filasAlDia.some((p: any) => p.linea_id === L1) && filasAlDia.some((p: any) => p.linea_id === L2), 'una fila por cada número');
await salida();
assert.ok(enviados.some((e) => e.jid.startsWith('59170000081')) && enviados.some((e) => e.jid.startsWith('59170000082')), 'responde en los dos números');
paso('ponerse al día con "Todos": cada número con su propia fila, a la vez');

// ---------- Ya le dijo que lo está consultando: no lo repite ni crea otro código; tu confirmación llega siempre ----------
const aMi = () => enviados.filter((e) => e.jid.startsWith("59179999999")).map((e) => String(e.texto));
const avisosConCupo = (max: number) =>
  pg.query(`update siguelo_ia set modo = 'automatico', si_no_sabe = 'espera', avisos = $2::jsonb where empresa_id = $1`, [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: null, tipos: { pregunta: true }, max_dia: max, juntar_min: 0 })]);
await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
await avisosConCupo(30);
{
  const tito = await chat(L1, '59170000091', 'Tito');
  const deTito = () => enviados.filter((e) => e.jid.startsWith('59170000091')).map((e) => e.texto);
  const noSabe = { resumen: 'Lectoescritura para inicial', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta por lectoescritura para inicial', aviso: 'pregunta' };
  await escribe(tito.conv, '¿Tienen lectoescritura para inicial?');
  avanzar(MIN);
  responder = () => noSabe;
  await leerPendientes(await config());
  await salida();
  assert.equal(deTito().length, 1, 'el "déjame consultarlo"');
  const codTito = String((await uno(`select codigo from siguelo_ia_preguntas where conversacion_id = $1`, [tito.conv])).codigo);
  assert.ok(aMi().some((t) => t.includes('Tito') && t.includes(`R${codTito} tu respuesta`)), 'te llega la pregunta con su código');
  // El cliente vuelve a escribir al rato: no se le repite el "déjame consultarlo" ni se crea otro código.
  avanzar(11 * MIN);
  await escribe(tito.conv, '¿Me confirma por favor? Es para mi hija de 5 años');
  avanzar(MIN);
  responder = (l) => {
    assert.match(l.usuario, /YA LE DIJISTE QUE LO ESTÁS CONSULTANDO[^\n]*lectoescritura/, 'la IA sabe que ya se lo dijo');
    return noSabe;
  };
  await leerPendientes(await config());
  await salida();
  assert.equal(deTito().length, 1, 'no le repite "déjame consultarlo"');
  const suyas = (await pg.query<any>(`select codigo, pregunta from siguelo_ia_preguntas where conversacion_id = $1`, [tito.conv])).rows;
  assert.equal(suyas.length, 1, 'no crea otro código');
  assert.match(suyas[0].pregunta, /lectoescritura para inicial\?\nDespués escribió: ¿Me confirma por favor\? Es para mi hija de 5 años/);
  assert.match(aMi().at(-1)!, new RegExp(`Tito.*sigue esperando tu respuesta[\\s\\S]*hija de 5 años[\\s\\S]*R${codTito} tu respuesta`), 'te recuerda la misma pregunta, con el mismo código');
  // Mientras espera tu respuesta, la conversación sigue: lo demás lo responde normalmente.
  await escribe(tito.conv, 'Sí, pásame los horarios de ajedrez');
  avanzar(MIN);
  responder = (l) => {
    assert.match(l.usuario, /SIGUE LA CONVERSACIÓN/, 'la IA sabe que tiene que seguir conversando');
    assert.ok(!/Después escribió/.test(l.usuario), 'solo ve lo que preguntó, no todo lo que escribió después');
    return { resumen: 'Pide horarios', puede_responder: true, respuesta: 'Ajedrez es lunes y miércoles de 15:00 a 16:30 😊' };
  };
  await leerPendientes(await config());
  await salida();
  assert.equal(deTito().at(-1), 'Ajedrez es lunes y miércoles de 15:00 a 16:30 😊', 'le sigue respondiendo mientras esperas');
  // Si vuelve a insistir y la IA no tiene nada más que decirle: un "sigo consultándolo" (no lo deja sin respuesta).
  avanzar(16 * MIN);
  await escribe(tito.conv, '¿Y lo de lectoescritura?');
  avanzar(MIN);
  responder = () => noSabe;
  await leerPendientes(await config());
  await salida();
  assert.match(String(deTito().at(-1)), /^Sigo consultándolo 🙏/, 'no queda sin respuesta');
  const nTito = deTito().length;
  avanzar(2 * MIN);
  await escribe(tito.conv, '¿?');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  assert.equal(deTito().length, nTito, 'el "sigo consultándolo" no se repite en cada mensaje');
  // Se llegó al máximo de avisos del día: igual te llega la confirmación de tu respuesta.
  await avisosConCupo(1);
  await escribe(yo.conv, `R${codTito} Sí, desde los 4 años`);
  avanzar(MIN);
  responder = () => ({ respuesta: '¡Justo me confirmaron! Sí, hay lectoescritura desde los 4 años 😊' });
  await leerPendientes(await config());
  await salida();
  assert.equal(deTito().at(-1), '¡Justo me confirmaron! Sí, hay lectoescritura desde los 4 años 😊');
  assert.match(aMi().at(-1)!, new RegExp(`✅ R${codTito}: le respondí a \\*Tito\\*`), 'la confirmación llega aunque se llegó al máximo de avisos');
  // Un aviso nuevo sí respeta el máximo.
  const otro = await chat(L1, '59170000097', 'Otro');
  await escribe(otro.conv, '¿Tienen clases de canto?');
  avanzar(MIN);
  responder = () => ({ ...noSabe, motivo: 'Pregunta por canto' });
  const antes = aMi().length;
  await leerPendientes(await config());
  await salida();
  assert.equal(aMi().length, antes, 'el aviso nuevo no sale: se llegó al máximo del día');
  await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
  await avisosConCupo(30);
}
paso('si ya le dijo que lo está consultando, no se lo repite ni crea otro código (te recuerda el mismo), pero la conversación sigue; tu confirmación llega aunque se llegue al máximo de avisos');

// ---------- Un aviso (se inscribió) no es "lo estoy consultando" ----------
{
  await pg.query(`update siguelo_ia set avisos = $2::jsonb where empresa_id = $1`, [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: null, tipos: { pregunta: true, compro: true }, max_dia: 30, juntar_min: 0 })]);
  const ana = await chat(L1, '59170007792', 'Ana Inscrita');
  const deAna = () => enviados.filter((e) => e.jid.startsWith('59170007792')).map((e) => String(e.texto));
  await escribe(ana.conv, 'Ya lo inscribí, muchas gracias');
  avanzar(MIN);
  responder = () => ({ resumen: 'Ya se inscribió', puede_responder: true, respuesta: '¡Gracias a ti! 😊', aviso: 'compro', motivo: 'Dice que ya lo inscribió' });
  await leerPendientes(await config());
  await salida();
  const suya = await uno(`select aprender, estado from siguelo_ia_preguntas where conversacion_id = $1`, [ana.conv]);
  assert.deepEqual([suya.aprender, suya.estado], [false, 'esperando'], 'el aviso trae código para contestarle, pero no es una pregunta');
  await escribe(ana.conv, '¿A qué hora empieza mañana?');
  avanzar(MIN);
  responder = (l) => {
    assert.ok(!/YA LE DIJISTE QUE LO ESTÁS CONSULTANDO/.test(l.usuario), 'no cree que está consultando algo');
    return { resumen: 'Pregunta la hora', puede_responder: true, respuesta: 'Mañana empieza a las 15:00 😊' };
  };
  await leerPendientes(await config());
  await salida();
  assert.equal(deAna().at(-1), 'Mañana empieza a las 15:00 😊');
  await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
  await avisosConCupo(30);
}
paso('un aviso (se inscribió, pagó, está molesto) no deja a la IA "consultando": le sigue respondiendo normal');

// ---------- Le respondes directo desde el teléfono (o la Bandeja): su pregunta deja de estar pendiente ----------
{
  const { respondidaEnElChat } = await import(R + 'ia/preguntas.ts');
  const vale = await chat(L1, '59170000092', 'Vale');
  await escribe(vale.conv, '¿Hay clases en enero?');
  avanzar(MIN);
  responder = () => ({ resumen: 'Enero', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta por enero', aviso: 'pregunta' });
  await leerPendientes(await config());
  await salida();
  assert.equal((await uno(`select estado from siguelo_ia_preguntas where conversacion_id = $1`, [vale.conv])).estado, 'esperando');
  await escribe(vale.conv, 'Sí, en enero hay curso de vacaciones', 'agente');
  assert.equal(await respondidaEnElChat(vale.conv, 'telefono'), 1);
  const q = await uno(`select estado, respuesta from siguelo_ia_preguntas where conversacion_id = $1`, [vale.conv]);
  assert.equal(q.estado, 'respondida');
  assert.match(q.respuesta, /desde el teléfono/);
  assert.equal(await respondidaEnElChat(vale.conv, 'bandeja'), 0, 'nada más que cerrar');
  // Que el servidor lo llame al guardar lo que mandas desde el teléfono y desde la Bandeja.
  const fs = await import('node:fs');
  const fuente = (f: string) => fs.readFileSync(new URL(`../server/src/${f}`, import.meta.url), 'utf8');
  assert.match(fuente('whatsapp/mensajes-entrantes.ts'), /respondidaEnElChat\(conversacion\.id, 'telefono'\)/);
  assert.match(fuente('routes/enviar.ts'), /respondidaEnElChat\(conversacion\.id, 'bandeja'\)/);
}
paso('si le respondes directo desde el teléfono o la Bandeja, su pregunta deja de estar pendiente');

// ---------- "pendientes" desde tu WhatsApp: tus preguntas sin responder, en un solo mensaje ----------
{
  const zoe = await chat(L2, '59170000098', 'Zoe');
  const mia = await chat(L1, '59170000099', 'Mía');
  responder = () => ({ resumen: 'x', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'No sabe', aviso: 'pregunta' });
  for (const [x, t] of [[zoe, '¿Tienen clases para adultos?'], [mia, '¿Puedo pagar en cuotas?']] as const) {
    await escribe(x.conv, t);
    avanzar(MIN);
    await leerPendientes(await config());
    await salida();
  }
  const cod = async (conv: string) => (await uno(`select codigo from siguelo_ia_preguntas where conversacion_id = $1`, [conv])).codigo;
  const [cZoe, cMia] = [await cod(zoe.conv), await cod(mia.conv)];
  await escribe(yo.conv, 'pendientes');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  const lista = aMi().at(-1)!;
  assert.match(lista, /^📋 \*Preguntas por responder\* \(2\)/, `sin el encabezado de avisos: ${lista}`);
  assert.match(lista, new RegExp(`\\*R${cZoe}\\* · Zoe — Cercado[\\s\\S]*adultos`));
  assert.match(lista, new RegExp(`\\*R${cMia}\\* · Mía — Quillacollo[\\s\\S]*cuotas`));
  await escribe(yo.conv, 'Pendientes de Cercado');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  const soloCercado = aMi().at(-1)!;
  assert.match(soloCercado, /Preguntas por responder de "cercado"\* \(1\)/);
  assert.ok(soloCercado.includes(`R${cZoe}`) && !soloCercado.includes(`R${cMia}*`), 'solo las de Cercado');
  // Pedido como lo escribes ("dame todos los mensajes que tengo que responder del número de…") y con el nombre mal escrito.
  for (const [pedido, sucursal, si, no] of [
    ['Dame todos los mensajes que tengo que responder del número de Cercado', 'cercado', cZoe, cMia],
    ['pásame los pendientes de Quillacoyo', 'quillacollo', cMia, cZoe],
  ] as const) {
    await escribe(yo.conv, pedido);
    avanzar(MIN);
    await leerPendientes(await config());
    await salida();
    const l = aMi().at(-1)!;
    assert.match(l, new RegExp(`Preguntas por responder de "${sucursal}"\\* \\(1\\)`), `${pedido} → ${l}`);
    assert.ok(l.includes(`*R${si}*`) && !l.includes(`*R${no}*`), pedido);
  }
  // Como lo dirías: "¿cuáles son los mensajes que tengo que responder?" (con un saludo no filtra nada).
  // Aparte y más cortos, los avisos (uno por cliente); no aparece quien pasó a "perdida".
  const aviso = (codigo: number, conv: string, contacto: string, tel: string, nombre: string, texto: string, min: number) =>
    pg.query(`insert into siguelo_ia_preguntas (empresa_id, codigo, conversacion_id, contacto_id, linea_id, telefono, nombre, pregunta, aprender, creado_en) values ($1, $2, $3, $4, $5, $6, $7, $8, false, $9)`, [empresa, codigo, conv, contacto, L1, tel, nombre, texto, iso(reloj.ahora - min * MIN)]);
  const ivo = await chat(L1, '59170000171', 'Ivo');
  await aviso(9901, ivo.conv, ivo.contacto.id, '59170000171', 'Ivo', 'Mandó un comprobante para revisar', 30);
  await aviso(9902, ivo.conv, ivo.contacto.id, '59170000171', 'Ivo', 'Mandó otro comprobante', 5);
  const leo = await chat(L1, '59170000172', 'Leo');
  await pg.query(`insert into siguelo_ia_preguntas (empresa_id, codigo, conversacion_id, contacto_id, linea_id, telefono, nombre, pregunta, creado_en) values ($1, 9903, $2, $3, $4, '59170000172', 'Leo', '¿Hay descuento por hermanos?', $5)`, [empresa, leo.conv, leo.contacto.id, L1, iso(reloj.ahora)]);
  await pg.query(`update contactos set etapa_id = $2 where id = $1`, [leo.contacto.id, etapas.find((e: any) => e.tipo === 'perdida').id]);
  await escribe(yo.conv, 'Hola, ¿cuáles son los mensajes que tengo que responder?');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  const todas = aMi().at(-1)!;
  assert.match(todas, /^📋 \*Preguntas por responder\* \(2\)/, todas);
  assert.match(todas, /🔔 \*Avisos\* \(1, no hace falta responderlos\):\n\*R9902\* · Ivo — Quillacollo · hace \d+ min: Mandó otro comprobante/);
  assert.ok(!todas.includes('R9901*') && !todas.includes('R9903'), 'el aviso anterior del mismo cliente y el cliente perdido no aparecen');
  assert.match(todas, /1 aviso anterior del mismo cliente no se muestra/);
  await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
  await escribe(yo.conv, 'pendientes');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  assert.match(aMi().at(-1)!, /No tienes preguntas pendientes/);
}
paso('"pendientes" (o "pendientes de Cercado") desde tu WhatsApp: las preguntas sin responder en un solo mensaje, con sus códigos; aparte los avisos; sin los clientes perdidos; también "¿qué tengo que responder?"');

// ---------- Los avisos, siempre desde un solo número (IA → Ajustes → Avisos → "Desde qué número te escribe") ----------
{
  const wa = (await import(new URL('./mock-sesiones.mjs', import.meta.url).href)).linea; // el que usa el servidor
  await pg.query(`update siguelo_ia set avisos = $2::jsonb where empresa_id = $1`, [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: L1, tipos: { pregunta: true, compro: true }, max_dia: 30, juntar_min: 0 })]);
  responder = () => ({ resumen: 'x', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'No sabe', aviso: 'pregunta' });
  const alMio = () => enviados.filter((e) => e.jid.startsWith('59179999999')).at(-1)!;
  const ana = await chat(L2, '59170000181', 'Ana');
  await escribe(ana.conv, '¿Tienen estacionamiento?');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  assert.match(alMio().texto, /\*Ana\*/);
  assert.equal(alMio().linea, L1, 'el aviso de un cliente de Cercado te llega por Quillacollo');
  // Quillacollo desconectado: espera a que vuelva (no te escribe desde Cercado)...
  wa.apagadas = [L1];
  const antes = enviados.length;
  const beto = await chat(L2, '59170000182', 'Beto');
  await escribe(beto.conv, '¿Dan certificado?');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  assert.ok(!enviados.slice(antes).some((e) => e.jid.startsWith('59179999999')), 'con Quillacollo desconectado, el aviso espera');
  // ...y si sigue desconectado más de media hora, antes que perderlo sale de otro número.
  avanzar(31 * MIN);
  await salida();
  assert.match(alMio().texto, /\*Beto\*/);
  assert.equal(alMio().linea, L2);
  wa.apagadas = [];
  await pg.query(`update siguelo_ia_preguntas set estado = 'respondida'`);
  await pg.query(`update siguelo_ia set avisos = $2::jsonb where empresa_id = $1`, [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: null, tipos: { pregunta: true, compro: true }, max_dia: 30, juntar_min: 0 })]);
}
paso('con un número elegido para los avisos, todos te llegan desde ese número (si se desconecta, esperan; más de media hora, salen de otro)');

// ---------- "Mándale los horarios y la bienvenida al 7…": desde tu WhatsApp ----------
{
  const { botActivados } = await import('./mock-bot.mjs');
  await uno(`insert into respuestas_rapidas (empresa_id, titulo, contenido, tipo) values ($1, 'Horarios', 'Lunes a sábado de 8 a 18 ⏰', 'texto') returning id`, [empresa]);
  const bienvenida = (await uno(
    `insert into respuestas_automaticas (empresa_id, palabra_clave, nombre, tipo, pasos, disparador) values ($1, 'hola', 'Bienvenida', 'rapida', $2::jsonb, 'primer_mensaje') returning id`,
    [empresa, JSON.stringify([{ tipo: 'texto', contenido: '¡Hola! Bienvenido 👋' }])],
  )).id;
  const orden = (l: any) => {
    assert.match(l.sistema, /orden para mandarle algo a un cliente/);
    const r = /(r\d+): Horarios/.exec(l.sistema)?.[1];
    const b = /(b\d+): Bienvenida \(es la bienvenida\)/.exec(l.sistema)?.[1];
    assert.ok(r && b, 'la IA ve las respuestas rápidas y la bienvenida');
    return /bienvenida/i.test(l.usuario) ? { entendido: true, respuestas: [r], bot: b, texto: '', linea: '' } : { entendido: true, respuestas: [r], bot: '', texto: '', linea: '' };
  };
  responder = orden;
  await escribe(yo.conv, 'Mándale los horarios y la bienvenida al 70000093');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  assert.equal(enviados.filter((e) => e.jid.startsWith('59170000093')).at(-1)?.texto, 'Lunes a sábado de 8 a 18 ⏰', 'le llega la respuesta rápida (agrega el 591)');
  assert.ok(botActivados.some((b: any) => b.telefono === '59170000093'), 'y la bienvenida del bot');
  assert.match(aMi().at(-1)!, /^✅ Listo: le mando a \*\+59170000093\* desde \*Quillacollo\*: la respuesta rápida "Horarios", "Bienvenida" del bot/);
  // No se entiende qué mandar: te pregunta.
  responder = () => ({ entendido: false, duda: '¿Qué quieres que le mande al 70000094?' });
  await escribe(yo.conv, 'mándale eso al 70000094');
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  assert.match(aMi().at(-1)!, /🤔 ¿Qué quieres que le mande/);
  assert.ok(!enviados.some((e) => e.jid.startsWith('59170000094')), 'no le manda nada');
  // Respondiendo un código: "R12 mándale los horarios" sale por el número del cliente.
  const sol = await chat(L2, '59170000095', 'Sol');
  await escribe(sol.conv, '¿A qué hora abren?');
  avanzar(MIN);
  responder = () => ({ resumen: 'Horario', puede_responder: false, respuesta: '', necesita_al_dueno: true, motivo: 'Pregunta el horario', aviso: 'pregunta' });
  await leerPendientes(await config());
  await salida();
  const cSol = (await uno(`select codigo from siguelo_ia_preguntas where conversacion_id = $1`, [sol.conv])).codigo;
  responder = orden;
  await escribe(yo.conv, `R${cSol} mándale los horarios`);
  avanzar(MIN);
  await leerPendientes(await config());
  await salida();
  const aSol = enviados.filter((e) => e.jid.startsWith('59170000095')).at(-1)!;
  assert.equal(aSol.texto, 'Lunes a sábado de 8 a 18 ⏰');
  assert.equal(aSol.linea, L2, 'por el número de su chat (Cercado)');
  assert.equal((await uno(`select estado from siguelo_ia_preguntas where codigo = $1`, [cSol])).estado, 'respondida');
  assert.match(aMi().at(-1)!, /✅ Listo: le mando a \*Sol\* \(\+59170000095\) desde \*Cercado\*/);
  await pg.query(`delete from respuestas_automaticas where id = $1`, [bienvenida]);
}
paso('desde tu WhatsApp: "mándale los horarios y la bienvenida al 7…" (o "R12 mándale los horarios") se lo manda y te confirma');

// ---------- Qué se toma como una orden (y qué es una respuesta para el cliente) ----------
{
  const { esOrden, telefonoEn, pidePendientes, pideMandarAlgo } = await import(R + 'ia/ordenes.ts');
  assert.ok(esOrden('Mándale los horarios al 70000093'));
  assert.ok(esOrden('dile al 70000000 que mañana no hay clases'));
  assert.ok(esOrden('Envíale la bienvenida a 591 7123 4567'));
  assert.ok(!esOrden('dile que llame al 70000000'), 'el número después del "que" es para el cliente');
  assert.ok(!esOrden('puedes comunicarte directamente al 62985629'));
  assert.ok(!esOrden('Sí, abrimos los domingos'));
  assert.equal(telefonoEn('al 7000-0093'), '59170000093');
  assert.ok(pidePendientes('pendientes') && pidePendientes('Pendientes de Cercado') && pidePendientes('¿qué tengo pendiente?'));
  assert.ok(!pidePendientes('El pago quedó pendiente'));
  for (const t of ['¿Cuáles son los mensajes que tengo que responder?', 'qué dudas tengo que aclarar', 'Consultas', 'dudas pendientes', '¿Qué me falta responder?', 'preguntas sin responder', 'Dame todos los mensajes que tengo que responder del número de Club Infinity Chess Online', 'pásame los pendientes de Quillacollo', 'Mándame las preguntas sin responder'])
    assert.ok(pidePendientes(t), t);
  for (const t of ['R12 qué tengo que responder le dices que mañana', 'Sí, tenemos clases los sábados', 'dile que no hay que responder nada', 'Quiero que le digas que está pendiente su pago', 'dame un resumen de hoy'])
    assert.ok(!pidePendientes(t), t);
  assert.ok(pideMandarAlgo('mándale los horarios') && !pideMandarAlgo('le comento que sí hay cupo'));
}
paso('qué se toma como una orden ("mándale … al 7…", "pendientes") y qué es una respuesta para el cliente');

// ---------- Llamada perdida: le escribe por el chat ----------
{
  const { alLlamar, limitesLlamada, _olvidarLlamadas } = await import(R + 'llamadas.ts');
  limitesLlamada.esperaMs = 0;
  _olvidarLlamadas();
  const empresaDe = async () => empresa;
  const esperarUnPoco = async () => { for (let i = 0; i < 30; i++) await new Promise((ok) => setTimeout(ok, 10)); };
  const llama = async (id: string, estados: string[], from = '59170000096@s.whatsapp.net', callerPn?: string) => {
    for (const status of estados) alLlamar(L1, empresaDe, [{ id, from, callerPn, status }]);
    await esperarUnPoco();
    await salida();
  };
  const aEl = () => enviados.filter((e) => e.jid.startsWith('59170000096')).map((e) => e.texto);
  // Apagado (como viene): nada.
  await llama('c0', ['offer', 'timeout']);
  assert.equal(aEl().length, 0, 'apagado: no le escribe');
  await pg.query(`update siguelo_ia set acciones = acciones || $2::jsonb where empresa_id = $1`, [empresa, JSON.stringify({ llamadas: { activo: true, texto: 'Disculpa, ahora no pude contestar 🙏 ¿Cuál era tu consulta?' } })]);
  olvidarCache();
  // La contestaste: nada.
  await llama('c1', ['offer', 'accept', 'terminate']);
  assert.equal(aEl().length, 0, 'contestada: no le escribe');
  // Nadie contestó: le escribe.
  await llama('c2', ['offer', 'timeout']);
  assert.deepEqual(aEl(), ['Disculpa, ahora no pude contestar 🙏 ¿Cuál era tu consulta?']);
  // Vuelve a llamar enseguida (y la rechazas): no se le repite.
  await llama('c3', ['offer', 'reject']);
  assert.equal(aEl().length, 1, 'una vez cada 6 horas');
  // Con el ID interno de WhatsApp: se usa su número real.
  await llama('c4', ['offer', 'terminate'], '278683399000001@lid', '59170000097@s.whatsapp.net');
  assert.equal(enviados.filter((e) => e.jid.startsWith('59170000097')).at(-1)?.texto, 'Disculpa, ahora no pude contestar 🙏 ¿Cuál era tu consulta?');
  // Las llamadas de grupo no cuentan.
  alLlamar(L1, empresaDe, [{ id: 'g1', from: '59170000098@s.whatsapp.net', status: 'offer', isGroup: true }, { id: 'g1', from: '59170000098@s.whatsapp.net', status: 'timeout', isGroup: true }]);
  await esperarUnPoco();
  await salida();
  assert.ok(!enviados.some((e) => e.jid.startsWith('59170000098') && /no pude contestar/.test(String(e.texto))));
}
paso('llamada perdida: si nadie contesta le escribe (una vez cada 6 horas); si la contestas o está apagado, nada');

const uso = await uno(`select sum(consultas)::int c, sum(entrada)::int e from siguelo_ia_uso`);
console.log(`\n${ok} pasos OK · ${uso.c} consultas a la IA (${uso.e} tokens de entrada) · mensajes:`);
for (const e of enviados) console.log('  →', e.jid.split('@')[0], e.imagen ? `[foto ${e.imagen}]` : e.ubicacion ? `[ubicación ${e.ubicacion.name}]` : JSON.stringify(e.texto).slice(0, 110));
