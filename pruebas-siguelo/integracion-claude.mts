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
  if (String(init?.body).includes('Lees chats de WhatsApp de un club de ajedrez'))
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ c1: { dijo: true, alumno: 'Dani Jr', nivel: 'Intermedio', horario: '18:00', nota: '' } }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200 });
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
// Hasta 2000 por día por número (antes el tope era 1000).
assert.ok(!(await herramienta('editar_masivo', { id: m.id, maximo_diario: 1200 })).error);
assert.equal((await uno(`select maximo_diario from siguelo_masivos where id = $1`, [m.id])).maximo_diario, 1200);
await herramienta('editar_masivo', { id: m.id, maximo_diario: 5000 });
assert.equal((await uno(`select maximo_diario from siguelo_masivos where id = $1`, [m.id])).maximo_diario, 2000, 'más de 2000 queda en 2000');
// En pausa desde que se creó (todavía no mandó nada): se puede cambiar cuándo empieza.
assert.ok(!(await herramienta('editar_masivo', { id: m.id, empieza_en: '2030-01-06T08:00:00-04:00' })).error);
assert.equal(new Date((await uno(`select inicia_en from siguelo_masivos where id = $1`, [m.id])).inicia_en).toISOString(), '2030-01-06T12:00:00.000Z', 'cambia cuándo empieza');
assert.ok(!(await herramienta('editar_masivo', { id: m.id, empieza_en: new Date(Date.now() - 60_000).toISOString() })).error);
assert.ok(new Date((await uno(`select inicia_en from siguelo_masivos where id = $1`, [m.id])).inicia_en).getTime() < Date.now(), 'y puede empezar ya');
const empezar = await herramienta('cambiar_masivo', { id: m.id, accion: 'empezar' });
assert.equal(empezar.datos.ahora, 'en marcha');
m = await uno(`select * from siguelo_masivos where id = $1`, [m.id]);
assert.equal(m.estado, 'enviando');
assert.equal(m.motivo, null);
assert.ok((await herramienta('cambiar_masivo', { id: m.id, accion: 'empezar' })).error, 'no se empieza dos veces');
assert.equal((await herramienta('cambiar_masivo', { id: m.id, accion: 'pausar' })).datos.ahora, 'en pausa');
assert.ok((await herramienta('cambiar_masivo', { id: m.id, accion: 'pausar' }, claveGerente)).error, 'el gerente no toca los de otro número');
paso('crea el masivo EN PAUSA (con las mismas validaciones), lo edita (hasta 2000 por día) y solo sale al "empezar"; pausar; permisos por número');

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
assert.match(conf.texto, /REDES SOCIALES \(comentarios de Facebook e Instagram\):\n\(ninguna cuenta conectada: la IA no responde comentarios\)/);
{
  const cta = (await pg.query<any>(`insert into siguelo_redes_cuentas (empresa_id, red, externo_id, nombre, activo, negativos) values ($1, 'facebook', 'pg-prueba', 'Página Ficticia', true, 'ocultar') returning id`, [empresa])).rows[0].id;
  await pg.query(`insert into siguelo_redes_comentarios (empresa_id, cuenta_id, externo_id, texto, accion) values ($1, $2, 'c1', 'Precio?', 'respondido'), ($1, $2, 'c2', 'spam', 'oculto')`, [empresa, cta]);
  assert.match((await herramienta('ver_configuracion')).texto, /- Facebook "Página Ficticia": activa; la IA responde comentarios: sí; negativos: ocultar; negocio: ninguno; última revisión: nunca; comentarios en 7 días: 2 \((respondido 1, oculto 1|oculto 1, respondido 1)\)/);
  await pg.query(`update siguelo_redes_cuentas set activo = false where id = $1`, [cta]);
}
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

// Pausar el seguimiento de UN número (los demás siguen).
{
  const prop = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'seguimiento', numero: 'quillacollo', pausado: true }] });
  assert.equal(prop.datos.aplicado, false);
  assert.ok(prop.datos.cambiaria.some((x: string) => /Seguimiento del número "Quillacollo": ponerlo en pausa/.test(x)), JSON.stringify(prop.datos));
  const no = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'seguimiento', numero: 'Tarija', pausado: true }], aplicar: true });
  assert.equal(no.datos.aplicado, false);
  assert.match(no.datos.problemas[0], /no hay un número de WhatsApp llamado "Tarija"/);
  const si = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'seguimiento', numero: 'Quillacollo', pausado: true }], aplicar: true });
  assert.equal(si.datos.aplicado, true, JSON.stringify(si.datos));
  const fila = await uno(`select pausado, por_numero, stop from siguelo_ajustes where empresa_id = $1`, [empresa]);
  assert.equal(fila.pausado, false, 'el seguimiento general sigue');
  assert.equal(fila.por_numero[L1].pausado, true);
  assert.equal(fila.por_numero[L2], undefined, 'Cercado no se toca');
  assert.equal(fila.stop.activo, true, 'lo demás de los ajustes queda igual');
  assert.match((await herramienta('ver_configuracion')).texto, /por número: "Quillacollo": EN PAUSA/);
  const otra = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'seguimiento', numero: 'Cercado', maximo_diario: 50 }], aplicar: true });
  assert.equal(otra.datos.aplicado, true);
  const fila2 = await uno(`select por_numero from siguelo_ajustes where empresa_id = $1`, [empresa]);
  assert.deepEqual([fila2.por_numero[L1].pausado, fila2.por_numero[L2].maximo_diario], [true, 50], 'cambiar otro número no borra la pausa del primero');
}
paso('pausa el seguimiento de un solo número');

// La secretaria de una sucursal, desde Claude.
{
  await pg.query(`insert into siguelo_negocios (empresa_id, nombre, sucursal) values ($1, 'Club Quillacollo', 'Quillacollo')`, [empresa]);
  const n1 = /- (n\d+) "Club Quillacollo"/.exec((await herramienta('ver_configuracion')).texto)?.[1];
  assert.ok(n1, 'el negocio aparece en la configuración');
  const sec = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ficha', negocio: n1, secretaria_telefono: '71112222', secretaria_nombre: 'Ana' }], aplicar: true });
  assert.equal(sec.datos.aplicado, true, JSON.stringify(sec.datos));
  const fila = await uno(`select secretaria_telefono, secretaria_nombre, secretarias from siguelo_negocios where nombre = 'Club Quillacollo'`);
  assert.deepEqual([fila.secretaria_telefono, fila.secretaria_nombre, fila.secretarias], ['59171112222', 'Ana', [{ nombre: 'Ana', telefono: '59171112222' }]]);
  assert.match((await herramienta('ver_configuracion')).texto, /secretarias \(la IA da su número[^)]*\): Ana al 71112222/);
  // Una por turno.
  const dos = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ficha', negocio: n1, secretarias: [{ nombre: 'Grecia (turno mañana)', telefono: '60605088' }, { nombre: 'Nilda (turno tarde)', telefono: '75924514' }] }], aplicar: true });
  assert.equal(dos.datos.aplicado, true, JSON.stringify(dos.datos));
  assert.match((await herramienta('ver_configuracion')).texto, /Grecia \(turno mañana\) al 60605088 o Nilda \(turno tarde\) al 75924514/);
  const corto = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ficha', negocio: n1, secretaria_telefono: '123' }] });
  assert.match(corto.datos.problemas[0], /al menos 7 dígitos/);
  assert.equal((await uno(`select secretaria_nombre from siguelo_negocios where nombre = 'Club Quillacollo'`)).secretaria_nombre, 'Grecia (turno mañana)', 'la primera también queda en las columnas de antes');
}
paso('Claude pone el número de la secretaria de una sucursal');

// Las frases de los anuncios, desde Claude.
{
  const r = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'frases_anuncio', frases: [{ texto: 'Escríbenos RESERVA', red: 'Facebook Ads' }, { texto: 'Vengo de TikTok', red: 'TikTok Ads' }] }], aplicar: true });
  assert.equal(r.datos.aplicado, true, JSON.stringify(r.datos));
  assert.deepEqual((await uno(`select frases from siguelo_anuncio_ajustes where empresa_id = $1`, [empresa])).frases.map((f: any) => f.red), ['Facebook Ads', 'TikTok Ads']);
  assert.match((await herramienta('ver_configuracion')).texto, /FRASES DE LOS ANUNCIOS[^\n]*"Vengo de TikTok" \(TikTok Ads\)[^\n]*comunes \(siempre\): "Quiero más información"/);
}
paso('Claude guarda las frases de los anuncios');

// Desde qué número te llegan los avisos, desde Claude.
{
  await pg.query(`update siguelo_ia set avisos = avisos || '{"activo": true, "telefono": "59179999999", "linea_id": null}'::jsonb where empresa_id = $1`, [empresa]);
  const vista = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ia', avisos_desde: 'Quillacollo' }] });
  assert.match(vista.datos.cambiaria?.[0] ?? JSON.stringify(vista), /los avisos a tu WhatsApp salen siempre del número "Quillacollo"/);
  const r = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ia', avisos_desde: 'quilla' }], aplicar: true });
  assert.equal(r.datos.aplicado, true, JSON.stringify(r.datos));
  assert.equal((await uno(`select avisos->>'linea_id' as l from siguelo_ia where empresa_id = $1`, [empresa])).l, L1);
  assert.match((await herramienta('ver_configuracion')).texto, /avisos a tu WhatsApp: sí, al 59179999999, siempre desde el número "Quillacollo"/);
  const mal = await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ia', avisos_desde: 'Tarija' }] });
  assert.match(mal.datos.problemas[0], /no hay un número de WhatsApp llamado "Tarija"/);
  await herramienta('cambiar_configuracion', { acciones: [{ tipo: 'ia', avisos_desde: '' }], aplicar: true });
  assert.match((await herramienta('ver_configuracion')).texto, /desde el número del cliente/);
}
paso('Claude elige desde qué número te llegan los avisos');

// ---------- 7. Clientes y chats ----------
{
  const claveGerente = await clave(GERENTE);
  const ana = await herramienta('buscar_contacto', { buscar: 'ana' });
  assert.equal(ana.datos.encontrados, 1, ana.texto);
  assert.deepEqual([ana.datos.contactos[0].nombre, ana.datos.contactos[0].etapa, ana.datos.contactos[0].chats[0].numero], ['Ana', primera.nombre, 'Quillacollo']);
  assert.equal((await herramienta('buscar_contacto', { buscar: '70000004' })).datos.contactos[0].nombre, 'Dani', 'por teléfono');
  assert.equal((await herramienta('buscar_contacto', { buscar: 'Ana' }, claveGerente)).datos.encontrados, 0, 'el gerente de Cercado no ve los clientes de Quillacollo');
  const chatBeto = await herramienta('ver_chat', { contacto: 'Beto' });
  assert.deepEqual(chatBeto.datos.mensajes.map((m: any) => [m.de, m.texto]), [['cliente', 'Hola']]);
  assert.equal(chatBeto.datos.numero, 'Quillacollo');
  const antes = enviados.length;
  const m = await herramienta('mandar_mensaje', { contacto: 'Ana', texto: 'Hola Ana, ¿te paso los horarios?' });
  assert.ok(!m.error, m.texto);
  assert.equal(enviados.length, antes + 1);
  assert.ok(enviados.at(-1)!.jid.startsWith('59170000001'));
  const guardado = await uno(`select m.agente_id, m.contenido from mensajes m join conversaciones c on c.id = m.conversacion_id where c.contacto_telefono = '59170000001' and m.remitente = 'agente'`);
  assert.deepEqual([guardado.agente_id, guardado.contenido], [DUENO, 'Hola Ana, ¿te paso los horarios?'], 'queda en su chat, a nombre del usuario');
  assert.ok((await herramienta('mandar_mensaje', { contacto: 'Ana', texto: 'Hola' }, claveGerente)).error, 'el gerente no le puede escribir');
  const et = await herramienta('cambiar_etapa', { contacto: 'Ana', etapa: segunda.nombre });
  assert.equal(et.datos.a, segunda.nombre, et.texto);
  assert.equal((await uno(`select etapa_id from contactos where telefono = '59170000001'`)).etapa_id, segunda.id);
  assert.ok(!(await herramienta('agregar_nota', { contacto: 'Ana', nota: 'Quiere ajedrez avanzado' })).error);
  assert.equal((await uno(`select texto from notas`)).texto, 'Quiere ajedrez avanzado');
  assert.ok(!(await herramienta('ia_para_cliente', { contacto: 'Beto', responde: false })).error);
  assert.equal((await uno(`select l.sin_respuestas from siguelo_ia_lecturas l join conversaciones c on c.id = l.conversacion_id where c.contacto_telefono = '59170000002'`)).sin_respuestas, true);
}
paso('clientes: buscar (solo los de sus números), leer el chat, escribirle, cambiar de etapa, nota y apagar la IA para uno');

// ---------- 8. Pagos e inscritos ----------
{
  const curso = (await uno(`insert into siguelo_cursos (empresa_id, nombre, precio) values ($1, 'Curso Online de Ajedrez', 150) returning id`, [empresa])).id;
  const dani = (await uno(`select id from contactos where telefono = '59170000004'`)).id;
  const pago = (await uno(`insert into siguelo_pagos (empresa_id, contacto_id, conversacion_id, linea_id, telefono, estado, monto, motivo) values ($1, $2, $3, $4, '59170000004', 'revisar', 150, 'No se pudo leer la fecha') returning id`, [empresa, dani, cvDani, L2])).id;
  await pg.query(`insert into siguelo_pagos (empresa_id, contacto_id, linea_id, telefono, estado, monto, curso_id) values ($1, $2, $3, '59170000001', 'inscrito', 150, $4)`, [empresa, (await uno(`select id from contactos where telefono = '59170000001'`)).id, L1, curso]);
  const ver = await herramienta('ver_pagos');
  assert.deepEqual(ver.datos.pagos.map((p: any) => [p.cliente, p.motivo]), [['Dani', 'No se pudo leer la fecha']], ver.texto);
  const sinCurso = await herramienta('revisar_pago', { id: pago, accion: 'confirmar' });
  assert.ok(sinCurso.error && /de qué curso/.test(sinCurso.texto));
  assert.ok(!(await herramienta('revisar_pago', { id: pago, accion: 'confirmar', curso: 'online' })).error);
  const p = await uno(`select accion, curso_id from siguelo_pagos where id = $1`, [pago]);
  assert.deepEqual([p.accion, p.curso_id], ['confirmar', curso], 'lo mismo que el botón de la pantalla: el servidor lo hace en su vuelta');
  const ins = await herramienta('ver_inscritos', { desde: '2000-01-01', curso: 'online' });
  assert.deepEqual(ins.datos.por_curso, [{ curso: 'Curso Online de Ajedrez', inscritos: 1, sin_terminar: 0, monto: 'Bs 150' }], ins.texto);
  assert.deepEqual([ins.datos.lista[0].cliente, ins.datos.lista[0].telefono], ['Ana', '+59170000001'], 'con el teléfono desde el que pagó');
  const rev = await herramienta('revisar_inscritos', { curso: 'online', desde: '2000-01-01' });
  assert.ok(!rev.error, rev.texto);
  assert.equal(rev.datos.faltan_leer, 0);
  const deDani = rev.datos.chats.find((c: any) => c.cliente === 'Dani');
  assert.deepEqual([deDani?.dijo_que_se_inscribio, deDani?.nivel, deDani?.horario], [true, 'Intermedio', '18:00'], rev.texto);
  assert.equal((await herramienta('ver_cursos')).datos.cursos[0].precio, 'Bs 150');
}
paso('pagos: ver los que hay que atender, confirmar (pide el curso), inscritos por curso y revisar inscritos con la IA');

// ---------- 9. Reporte, respuestas rápidas y bot ----------
{
  const rep = await herramienta('ver_reporte', { desde: '2000-01-01' });
  assert.ok(!rep.error, rep.texto);
  assert.deepEqual(rep.datos.por_numero.map((x: any) => [x.numero, x.chats_nuevos]), [['Cercado', 1], ['Quillacollo', 3]], rep.texto);
  assert.equal(rep.datos.pagos_por_curso[0].confirmados, 1);
  const neg = (await uno(`insert into siguelo_negocios (empresa_id, nombre) values ($1, 'Sucursal Cercado') returning id`, [empresa])).id;
  const nueva = await herramienta('guardar_respuesta_rapida', { titulo: 'Horarios', texto: 'Ajedrez: lunes y miércoles 15:00', negocios: ['cercado'], cuando: 'cuando pregunte por horarios' });
  assert.equal(nueva.datos.accion, 'creada', nueva.texto);
  const rr = await uno(`select id, contenido from respuestas_rapidas where titulo = 'Horarios'`);
  assert.equal((await uno(`select negocio_id from siguelo_respuesta_negocio where respuesta_id = $1`, [rr.id])).negocio_id, neg);
  assert.equal((await uno(`select cuando from siguelo_cuando_ia where item_id = $1`, [rr.id])).cuando, 'cuando pregunte por horarios');
  assert.equal((await herramienta('guardar_respuesta_rapida', { id: rr.id, texto: 'Ajedrez: lunes, miércoles y viernes 15:00' })).datos.accion, 'editada');
  const lista = await herramienta('ver_respuestas_rapidas');
  assert.deepEqual([lista.datos.respuestas[0].texto, lista.datos.respuestas[0].negocios, lista.datos.respuestas[0].cuando_la_usa_la_ia], ['Ajedrez: lunes, miércoles y viernes 15:00', ['Sucursal Cercado'], 'cuando pregunte por horarios']);
  const regla = (await uno(`insert into respuestas_automaticas (empresa_id, palabra_clave, nombre) values ($1, 'precios', 'Precios') returning id`, [empresa])).id;
  assert.equal((await herramienta('ver_bot')).datos.reglas[0].activa, true);
  assert.ok(!(await herramienta('cambiar_bot', { id: regla, activa: false })).error);
  assert.equal((await uno(`select activo from respuestas_automaticas where id = $1`, [regla])).activo, false);
  const nombres = (await rpc('tools/list')).cuerpo.result.tools.map((t: any) => t.name);
  assert.ok(!nombres.some((n: string) => /borrar|eliminar/.test(n)), 'no hay herramientas para borrar');
}
paso('reporte por número, respuestas rápidas (crear, editar, para qué negocio y cuándo) y prender/apagar el bot; nada para borrar');

// ---------- 9b. Chats que quedaron sin respuesta ----------
{
  const { detenerAlDia, progresoAlDia } = await import(R + 'index.ts');
  const al = await herramienta('ver_al_dia', { contar: true });
  assert.ok(!al.error, al.texto);
  const conPendientes = al.datos.numeros.filter((n: any) => n.sin_respuesta > 0);
  assert.ok(conPendientes.length, JSON.stringify(al.datos));
  assert.equal((await herramienta('ver_al_dia')).datos.numeros[0].sin_respuesta, undefined, 'sin "contar" responde al instante, sin contar');
  const r = await herramienta('ponerse_al_dia');
  assert.ok(!r.error, r.texto);
  assert.match(r.datos.resultado, /^Empezó en todos los números/);
  for (let i = 0; i < 50 && !progresoAlDia(empresa).length; i++) await new Promise((x) => setTimeout(x, 20));
  const despues = await herramienta('ver_al_dia');
  assert.equal(despues.datos.respondiendo.length, conPendientes.length, JSON.stringify(despues.datos));
  detenerAlDia(empresa);
  assert.ok((await herramienta('ponerse_al_dia', { numero: 'No existe' })).error);
}
paso('ve cuántos chats quedaron sin respuesta en cada número y hace que la IA los responda (todos los números, empieza al instante)');

// ---------- 10. Freno ----------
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
