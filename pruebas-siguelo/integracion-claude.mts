// Prueba de la conexión con Claude (server/src/siguelo/claude): un servidor MCP en /mcp con la clave del
// CRM. Se levanta el servidor de verdad (express) y se le habla como Claude: conectarse, ver números,
// contar, crear un masivo (queda en pausa), empezarlo, editarlo, ver y responder una pregunta pendiente.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { pg, prepararBase } from './mock-db.mjs';
import { enviados } from './mock-sesiones.mjs';
import { redirigidos } from './hooks.mjs';

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/siguelo/', import.meta.url).href;
const { claudeRouter } = await import(R + 'claude/rutas.ts');
const { claveNueva, huellaDe } = await import(R + 'claude/claves.ts');
const { olvidarNegocios } = await import(R + 'negocios.ts');
assert.ok(redirigidos.includes('db') && redirigidos.includes('sesiones'));

let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };

await prepararBase();
const uno = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows[0];
const empresa = (await uno(`insert into empresas (nombre) values ('Club') returning id`)).id;
const L1 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Quillacollo', '59171111111', 'activo') returning id`, [empresa])).id;
const L2 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Cercado', '59172222222', 'activo') returning id`, [empresa])).id;
const [DUENO, GERENTE, VENDEDOR] = ['01', '02', '03'].map((n) => `00000000-0000-0000-0000-0000000000${n}`);
await pg.query(`insert into usuarios (id, empresa_id, nombre, rol) values ($1, $4, 'Dueño', 'dueno'), ($2, $4, 'Gerente Cercado', 'supervisor'), ($3, $4, 'Vendedor', 'vendedor')`, [DUENO, GERENTE, VENDEDOR, empresa]);
await pg.query(`insert into siguelo_accesos (usuario_id, empresa_id, principal, todas_lineas) values ($1, $2, true, true)`, [DUENO, empresa]);
await pg.query(`insert into siguelo_accesos (usuario_id, empresa_id, jefe_id, todas_lineas, lineas) values ($1, $2, $3, false, $4)`, [GERENTE, empresa, DUENO, [L2]]);
const etapa = async (tipo: string, offset = 0) => (await uno(`select id, nombre from etapas_venta where empresa_id = $1 and tipo = $2 order by orden offset $3 limit 1`, [empresa, tipo, offset]));
const primera = await etapa('normal');
const segunda = await etapa('normal', 1);
const perdida = await etapa('perdida');
const chat = async (linea: string, tel: string, nombre: string, etapaId: string) => {
  await pg.query(`insert into contactos (empresa_id, telefono, nombre, etapa_id) values ($1, $2, $3, $4)`, [empresa, tel, nombre, etapaId]);
  const cv = (await uno(`insert into conversaciones (linea_id, contacto_telefono, contacto_nombre) values ($1, $2, $3) returning id`, [linea, tel, nombre])).id;
  await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido) values ($1, 'cliente', 'texto', 'Hola')`, [cv]);
  return cv;
};
await chat(L1, '59170000001', 'Ana', primera.id);
await chat(L1, '59170000002', 'Beto', segunda.id);
await chat(L1, '59170000003', 'Caro', perdida.id);
const cvDani = await chat(L2, '59170000004', 'Dani', primera.id);
olvidarNegocios();

const clave = async (usuario: string) => {
  const c = claveNueva();
  await pg.query(`insert into siguelo_claves_claude (empresa_id, usuario_id, nombre, huella, pista) values ($1, $2, 'Claude', $3, $4)`, [empresa, usuario, huellaDe(c), c.slice(-4)]);
  return c;
};
const claveDueno = await clave(DUENO);

// El servidor de verdad, en un puerto libre.
const app = express();
app.use(express.json());
app.use(claudeRouter);
const servidor = app.listen(0);
await new Promise((r) => servidor.once('listening', r));
const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

// La OpenAI falsa (para responder una pregunta pendiente).
const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: string, init: any) => {
  if (!String(url).startsWith('https://api.openai.com/')) return fetchReal(url, init);
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ respuesta: '¡Hola Dani! Sí, hay clases los sábados a las 10:00 😊' }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200 });
}) as typeof fetch;

let id = 0;
const rpc = async (metodo: string, params: unknown = {}, opciones: { clave?: string | null; ruta?: string } = {}) => {
  const c = opciones.clave === undefined ? claveDueno : opciones.clave;
  const r = await fetch(base + (opciones.ruta ?? '/mcp'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(c ? { Authorization: `Bearer ${c}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: metodo, params }),
  });
  return { status: r.status, cuerpo: r.status === 202 ? null : await r.json() };
};
const herramienta = async (nombre: string, args: Record<string, unknown> = {}, c?: string) => {
  const r = await rpc('tools/call', { name: nombre, arguments: args }, { clave: c });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  const res = r.cuerpo.result;
  const texto = res.content[0].text as string;
  let datos: any = null;
  if (!res.isError) try { datos = JSON.parse(texto); } catch { datos = texto; }
  return { error: !!res.isError, texto, datos };
};

// ---------- 1. Conectarse ----------
const sinClave = await rpc('initialize', {}, { clave: null });
assert.equal(sinClave.status, 401);
assert.match(sinClave.cuerpo.error.message, /Mi empresa → Conectar con Claude/);
assert.equal((await rpc('initialize', {}, { clave: 'sgl_inventada_inventada_inventada' })).status, 401);
const ini = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } });
assert.equal(ini.status, 200);
assert.equal(ini.cuerpo.result.protocolVersion, '2025-06-18');
assert.deepEqual(ini.cuerpo.result.serverInfo.name, 'siguelocrm');
assert.ok(ini.cuerpo.result.capabilities.tools);
assert.match(ini.cuerpo.result.instructions, /Nunca lo empieces por tu cuenta/);
const viejo = await rpc('initialize', { protocolVersion: '1999-01-01' });
assert.equal(viejo.cuerpo.result.protocolVersion, '2025-06-18', 'una versión que no conoce: la que sí');
const notif = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${claveDueno}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
assert.equal(notif.status, 202, 'las notificaciones no llevan respuesta');
assert.equal((await fetch(base + '/mcp', { headers: { Authorization: `Bearer ${claveDueno}` } })).status, 405, 'GET no se usa');
assert.equal((await rpc('ping')).cuerpo.result && true, true);
assert.equal((await rpc('resources/list')).cuerpo.error.code, -32601);
// La clave también al final de la dirección (si Claude no deja poner encabezados).
assert.equal((await rpc('ping', {}, { clave: null, ruta: `/mcp/${claveDueno}` })).status, 200);
const lista = await rpc('tools/list');
const nombres = lista.cuerpo.result.tools.map((t: any) => t.name);
for (const n of ['ver_numeros', 'contar_destinatarios', 'crear_masivo', 'cambiar_masivo', 'ver_masivos', 'editar_masivo', 'mandar_prueba', 'ver_pendientes', 'responder_pendiente', 'leer_niveles']) assert.ok(nombres.includes(n), n);
assert.ok(lista.cuerpo.result.tools.every((t: any) => t.inputSchema?.type === 'object' && t.description && !('ejecutar' in t)));
// Un vendedor no puede; una clave desactivada tampoco.
assert.match((await rpc('initialize', {}, { clave: await clave(VENDEDOR) })).cuerpo.error.message, /dueño o gerente/);
const vieja = await clave(DUENO);
await pg.query(`update siguelo_claves_claude set activa = false where huella = $1`, [huellaDe(vieja)]);
assert.equal((await rpc('ping', {}, { clave: vieja })).status, 401);
paso('se conecta con la clave del CRM (encabezado o dirección); sin clave, inventada, desactivada o de un vendedor, no');

// ---------- 2. Ver números y contar ----------
const nums = await herramienta('ver_numeros');
assert.deepEqual(nums.datos.numeros.map((n: any) => n.nombre), ['Cercado', 'Quillacollo']);
assert.ok(nums.datos.etapas.some((e: string) => e.includes('(perdida')));
const claveGerente = await clave(GERENTE);
assert.deepEqual((await herramienta('ver_numeros', {}, claveGerente)).datos.numeros.map((n: any) => n.nombre), ['Cercado'], 'el gerente solo ve sus números');
const r1 = await herramienta('contar_destinatarios', { numero: 'quillacollo' });
assert.equal(r1.datos.total, 2, 'Ana y Beto (Caro está en Venta perdida)');
const r2 = await herramienta('contar_destinatarios', { numero: '71111111', filtro: { excluir_etapas: [segunda.nombre] } });
assert.equal(r2.datos.total, 1, 'por teléfono y "a todos menos" una etapa (por nombre)');
const r3 = await herramienta('contar_destinatarios', { numero: 'Quillacollo', filtro: { etapas: ['No existe'] } });
assert.ok(r3.error && /No encuentro la etapa "No existe"/.test(r3.texto), 'avisa qué etapas hay');
const r4 = await herramienta('contar_destinatarios', { numero: 'El Alto' });
assert.ok(r4.error && /No encuentro el número "El Alto". Tus números: Cercado, Quillacollo/.test(r4.texto));
const r5 = await herramienta('contar_destinatarios', { numero: 'Quillacollo' }, claveGerente);
assert.ok(r5.error, 'el gerente no puede usar un número que no es suyo');
const r6 = await herramienta('contar_destinatarios', { numero: 'Quillacollo', filtro: { niveles: ['decidiendo'] } });
assert.equal(r6.datos.chats_sin_leer, 3, 'los 3 chats de ese número');
assert.match(r6.datos.aviso, /usa leer_niveles/);
paso('ve sus números y etapas; cuenta por nombre o teléfono, con etapas por nombre; avisa lo que no existe y los chats sin leer');

// ---------- 3. Crear un masivo: queda en pausa hasta que confirmes ----------
const creado = await herramienta('crear_masivo', { numero: 'Quillacollo', nombre: 'Vacaciones', textos: ['Hola {nombre}, ¡vacaciones útiles! 🏆', '{nombre}, abrimos inscripciones 🙌'], filtro: { excluir_etapas: [segunda.nombre] }, maximo_diario: 50 });
assert.ok(!creado.error, creado.texto);
assert.equal(creado.datos.estado, 'en pausa');
let m = await uno(`select * from siguelo_masivos where id = $1`, [creado.datos.id]);
assert.equal(m.estado, 'pausado', 'no sale nada hasta que confirmes');
assert.match(m.motivo, /espera tu confirmación/);
assert.equal(m.maximo_diario, 50);
assert.deepEqual(m.filtro.excluir_etapas, [segunda.id]);
const sinTexto = await herramienta('crear_masivo', { numero: 'Quillacollo', nombre: 'X', textos: [] });
assert.ok(sinTexto.error && /Escribe el mensaje/.test(sinTexto.texto), 'las mismas validaciones de la página');
const vistos = await herramienta('ver_masivos');
assert.equal(vistos.datos[0].estado, 'pausado');
assert.equal(vistos.datos[0].numero, 'Quillacollo');
assert.deepEqual((await herramienta('ver_masivos', {}, claveGerente)).datos, [], 'el gerente no ve los de otro número');
const edit = await herramienta('editar_masivo', { id: m.id, textos: ['Hola {nombre}, ¡nuevas vacaciones útiles! 🏆'], hora_fin: '19:00' });
assert.ok(!edit.error, edit.texto);
m = await uno(`select * from siguelo_masivos where id = $1`, [m.id]);
assert.deepEqual([m.textos, m.hora_fin], [['Hola {nombre}, ¡nuevas vacaciones útiles! 🏆'], '19:00']);
const empezar = await herramienta('cambiar_masivo', { id: m.id, accion: 'empezar' });
assert.equal(empezar.datos.ahora, 'en marcha');
m = await uno(`select * from siguelo_masivos where id = $1`, [m.id]);
assert.equal(m.estado, 'enviando');
assert.equal(m.motivo, null);
assert.ok((await herramienta('cambiar_masivo', { id: m.id, accion: 'empezar' })).error, 'no se empieza dos veces');
assert.equal((await herramienta('cambiar_masivo', { id: m.id, accion: 'pausar' })).datos.ahora, 'en pausa');
assert.ok((await herramienta('cambiar_masivo', { id: m.id, accion: 'pausar' }, claveGerente)).error, 'el gerente no toca los de otro número');
paso('crea el masivo EN PAUSA (con las mismas validaciones), lo edita y solo sale al "empezar"; pausar; permisos por número');

// ---------- 4. Prueba del mensaje ----------
const antes = enviados.length;
const prueba = await herramienta('mandar_prueba', { numero: 'Quillacollo', telefono: '79999999', textos: ['Hola {nombre} 🏆'] });
assert.ok(!prueba.error, prueba.texto);
assert.equal(enviados.length, antes + 1);
assert.ok(enviados.at(-1)!.jid.startsWith('59179999999'));
paso('manda una prueba del mensaje a tu teléfono');

// ---------- 5. Preguntas pendientes ----------
await pg.query(
  `insert into siguelo_ia (empresa_id, activa, modo, avisos) values ($1, true, 'automatico', $2::jsonb)`,
  [empresa, JSON.stringify({ activo: true, telefono: '59179999999', linea_id: L1, tipos: { pregunta: true }, max_dia: 30, juntar_min: 0 })],
);
await pg.query(`insert into siguelo_ia_clave (empresa_id, clave) values ($1, 'sk-prueba')`, [empresa]);
await pg.query(
  `insert into siguelo_ia_preguntas (empresa_id, codigo, conversacion_id, linea_id, telefono, nombre, pregunta, estado) values ($1, 12, $2, $3, '59170000004', 'Dani', '¿Hay clases los sábados?', 'esperando')`,
  [empresa, cvDani, L2],
);
await pg.query(
  `insert into siguelo_ia_preguntas (empresa_id, codigo, conversacion_id, linea_id, telefono, nombre, pregunta, estado, aprender) values ($1, 13, $2, $3, '59170000004', 'Dani', 'Ya lo inscribí, gracias', 'esperando', false)`,
  [empresa, cvDani, L2],
);
const pend = await herramienta('ver_pendientes');
assert.deepEqual(pend.datos.preguntas.map((p: any) => [p.codigo, p.cliente, p.numero]), [['R12', 'Dani', 'Cercado']]);
assert.deepEqual(pend.datos.avisos.map((p: any) => p.codigo), ['R13'], 'un aviso (se inscribió) va aparte de las preguntas');
assert.equal((await herramienta('ver_pendientes', { numero: 'Quillacollo' })).datos.total_preguntas, 0);
assert.deepEqual([pend.datos.total_preguntas, pend.datos.total_avisos, pend.datos.preguntas_por_numero], [1, 1, { Cercado: 1 }], 'dice cuántas hay de verdad y de qué número');
const resp = await herramienta('responder_pendiente', { codigo: 'R12', respuesta: 'Sí, sábados a las 10:00' });
assert.ok(!resp.error, resp.texto);
assert.equal(resp.datos.le_llega, '¡Hola Dani! Sí, hay clases los sábados a las 10:00 😊');
const q = await uno(`select estado, respuesta from siguelo_ia_preguntas where codigo = 12`);
assert.deepEqual([q.estado, q.respuesta], ['respondida', 'Sí, sábados a las 10:00']);
const sale = await uno(`select estado, aprobado, conversacion_id from siguelo_ia_salida where referencia = 'dueno:12'`);
assert.deepEqual([sale.estado, sale.aprobado, sale.conversacion_id], ['pendiente', true, cvDani], 'le escribe al cliente');
assert.ok(await uno(`select 1 from siguelo_aprendido where respuesta = 'Sí, sábados a las 10:00'`), 'lo aprende');
const otraVez = await herramienta('responder_pendiente', { codigo: '12', respuesta: 'Sí' });
assert.ok(otraVez.error && /ya estaba respondida/.test(otraVez.texto), 'no le escribe dos veces');
paso('ve las preguntas pendientes y responde una: le escribe al cliente, lo aprende y no la repite');

// ---------- 6. Configuración ----------
await pg.query(`update siguelo_ia set acciones = acciones || '{"mover_etapa": false, "no_quiere_mas": false}'::jsonb where empresa_id = $1`, [empresa]);
const conf = await herramienta('ver_configuracion');
assert.ok(!conf.error, conf.texto);
assert.match(conf.texto, /SEGUIMIENTO:/);
assert.match(conf.texto, /CONTACTOS EN CADA ETAPA:/);
assert.match(conf.texto, /mueve de etapa según la conversación NO/);
const accionesConf = [
  { tipo: 'seguimiento', stop: { activo: true, palabras: ['stop', 'baja'], respuesta: 'Listo, no te escribimos más 🙏' } },
  { tipo: 'ia', acciones: { mover_etapa: true, no_quiere_mas: true } },
];
const vista = await herramienta('cambiar_configuracion', { acciones: accionesConf });
assert.equal(vista.datos.aplicado, false);
assert.ok(vista.datos.cambiaria.some((x: string) => /stop activo con "stop", "baja"/.test(x)), JSON.stringify(vista.datos));
assert.ok(vista.datos.cambiaria.some((x: string) => /mover de etapa/.test(x)));
assert.equal((await uno(`select stop from siguelo_ajustes where empresa_id = $1`, [empresa]))?.stop?.activo ?? false, false, 'sin aplicar no cambia nada');
const mal = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'secuencia', etapa: 'e99' }], aplicar: true });
assert.equal(mal.datos.aplicado, false);
assert.match(mal.datos.problemas[0], /no encontré la etapa/);
const hecho = await herramienta('cambiar_configuracion', { acciones: accionesConf, aplicar: true });
assert.equal(hecho.datos.aplicado, true, JSON.stringify(hecho.datos));
assert.ok(hecho.datos.resultado.every((x: string) => x.startsWith('✓')), JSON.stringify(hecho.datos));
const aj = await uno(`select stop from siguelo_ajustes where empresa_id = $1`, [empresa]);
assert.deepEqual([aj.stop.activo, aj.stop.palabras, aj.stop.respuesta], [true, ['stop', 'baja'], 'Listo, no te escribimos más 🙏']);
const iaFila = await uno(`select acciones from siguelo_ia where empresa_id = $1`, [empresa]);
assert.deepEqual([iaFila.acciones.mover_etapa, iaFila.acciones.no_quiere_mas], [true, true]);
paso('ve toda la configuración y la cambia solo con "aplicar" (stop y que la IA mueva de etapa)');

// ---------- 7. Freno ----------
const { dentroDelLimite } = await import(R + 'claude/claves.ts');
let dentro = 0;
for (let i = 0; i < 130; i++) if (dentroDelLimite('una-clave', 1_000_000 + i)) dentro++;
assert.equal(dentro, 120);
assert.equal(dentroDelLimite('una-clave', 1_000_000 + 61_000), true, 'al minuto vuelve a dejar');
paso('freno: como mucho 120 pedidos por minuto por clave');

globalThis.fetch = fetchReal;
servidor.close();
console.log(`\n${ok} pasos OK`);
process.exit(0);
