// Prueba de los mensajes masivos: a quiénes les llega (filtros), el ritmo
// (pausas, horario, tope por día), números sin WhatsApp, pausa sola por errores
// y que no arranquen el seguimiento como si los hubieras escrito tú.
import assert from 'node:assert/strict';
import { pg, reloj, prepararBase } from './mock-db.mjs';
import { enviados, linea } from './mock-sesiones.mjs';
import { redirigidos } from './hooks.mjs';

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/siguelo/', import.meta.url).href;
const { armarDestinatarios, procesarMasivos, leerLinea, _reiniciarRitmo } = await import(R + 'masivos/masivos.ts');
const { olvidarNegocios } = await import(R + 'negocios.ts');
assert.ok(redirigidos.includes('db') && redirigidos.includes('sesiones'));

const MIN = 60_000, HORA = 60 * MIN;
// 10:00 de la mañana en Bolivia (UTC-4).
const hoy = new Date();
reloj.ahora = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate(), 14, 0, 0);
const avanzar = (x: number) => { reloj.ahora += x; };
let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };

await prepararBase();
const uno = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows[0];
const filas = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows;
const empresa = (await uno(`insert into empresas (nombre) values ('Club') returning id`)).id;
const L1 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Quillacollo', '59171111111', 'activo') returning id`, [empresa])).id;
const L2 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Cercado', '59172222222', 'activo') returning id`, [empresa])).id;
const etapa = async (tipo: string) => (await uno(`select id from etapas_venta where empresa_id = $1 and tipo = $2 order by orden limit 1`, [empresa, tipo])).id;
const primera = await etapa('normal');
const perdida = await etapa('perdida');
// El seguimiento tiene mensajes en la primera etapa (para revisar que el masivo no cuente como "le escribiste").
await pg.query(`insert into siguelo_etapas (empresa_id, etapa_id) values ($1, $2)`, [empresa, primera]);

const contacto = async (tel: string, nombre: string, etapaId: string, lineaId: string | null) => {
  const id = (await uno(`insert into contactos (empresa_id, telefono, nombre, etapa_id) values ($1, $2, $3, $4) returning id`, [empresa, tel, nombre, etapaId])).id;
  if (lineaId) {
    const cv = (await uno(`insert into conversaciones (linea_id, contacto_telefono, contacto_nombre) values ($1, $2, $3) returning id`, [lineaId, tel, nombre])).id;
    await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, creado_en) values ($1, 'cliente', 'texto', 'Hola', $2)`, [cv, new Date(reloj.ahora - 5 * HORA).toISOString()]);
  }
  return id;
};
const ana = await contacto('59170000001', 'Ana Pérez', primera, L1);
const beto = await contacto('59170000002', 'Beto', primera, L1);
await contacto('59170000003', 'Caro', perdida, L1);
await contacto('59170000004', 'Dani', primera, L2);
const etiqueta = (await uno(`insert into etiquetas_whatsapp (linea_id, whatsapp_id, nombre) values ($1, '1', 'Clientes 2025') returning id`, [L1])).id;
await pg.query(`insert into contacto_etiquetas (contacto_id, etiqueta_id) values ($1, $2)`, [beto, etiqueta]);

// ---------- 1. A quiénes les llega ----------
const tels = (l: { telefono: string }[]) => l.map((d) => d.telefono).sort();
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'chats' })), ['59170000001', '59170000002'], 'los de este número, sin los de Venta Perdida');
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'chats', sin_perdidos: false })), ['59170000001', '59170000002', '59170000003']);
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'chats', etiquetas: [etiqueta] })), ['59170000002'], 'por etiqueta');
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'todos', etapas: [primera] })), ['59170000001', '59170000002', '59170000004'], 'todos los contactos de una etapa');
const lista = await armarDestinatarios(empresa, L1, { origen: 'lista', lista: ['70000009, Pepe Rojas', '123', '+591 7000-0001 Ana', '70000009'] });
assert.deepEqual(lista.map((d) => [d.telefono, d.nombre]), [['59170000009', 'Pepe Rojas'], ['59170000001', 'Ana']], 'lista pegada: agrega 591, quita repetidos y los que no son números');
assert.equal(leerLinea('hola'), null);
paso('a quiénes les llega: chats del número, todos, etapas, etiquetas, lista pegada y sin los de Venta Perdida');

// ---------- 2. Envía uno por vez, con pausa, y no cuenta como "le escribiste" ----------
olvidarNegocios();
const crear = async (nombre: string, destinatarios: { telefono: string; nombre: string | null; contacto_id: string | null }[], extra: Record<string, unknown> = {}) => {
  const m = (await uno(
    `insert into siguelo_masivos (empresa_id, nombre, linea_id, textos, total, pausa_min_seg, pausa_max_seg, maximo_diario, hora_inicio, hora_fin, armado_en)
     values ($1, $2, $3, $4, $5, $6, $7, $8, '08:00', '20:00', now()) returning id`,
    [empresa, nombre, L1, extra.textos ?? ['Hola {nombre}, ¡empiezan las vacaciones útiles en {sucursal}! 🏆', '{nombre}, abrimos inscripciones en {sucursal} 🙌'], destinatarios.length, 40, 60, extra.maximo ?? 150],
  )).id;
  let i = 0;
  for (const d of destinatarios) await pg.query(`insert into siguelo_masivo_envios (masivo_id, empresa_id, contacto_id, telefono, nombre, orden) values ($1, $2, $3, $4, $5, $6)`, [m, empresa, d.contacto_id, d.telefono, d.nombre, i++]);
  return m;
};
const vueltas = async (n: number, cada: number) => { for (let i = 0; i < n; i++) { await procesarMasivos(); avanzar(cada); } };
const masivo = async (id: string) => uno(`select * from siguelo_masivos where id = $1`, [id]);

const m1 = await crear('Vacaciones útiles', await armarDestinatarios(empresa, L1, { origen: 'chats' }));
await procesarMasivos();
assert.equal(enviados.length, 0, 'no sale apenas lo creas: primero una pausa');
avanzar(20_000);
await procesarMasivos();
assert.equal(enviados.length, 1);
await procesarMasivos();
avanzar(30_000);
await procesarMasivos();
assert.equal(enviados.length, 1, 'entre dos envíos hay una pausa al azar (40 a 60 s)');
avanzar(31_000);
await procesarMasivos();
assert.equal(enviados.length, 2);
await vueltas(3, 61_000);
const r1 = await masivo(m1);
assert.equal(r1.estado, 'terminado');
assert.equal(r1.enviados, 2);
const textos = enviados.map((e) => e.texto).join(' | ');
assert.match(textos, /Ana/); assert.match(textos, /Beto/); assert.match(textos, /Quillacollo/);
assert.doesNotMatch(textos, /\{/, 'sin variables sin llenar');
const guardados = await filas(`select m.contenido from mensajes m join conversaciones c on c.id = m.conversacion_id where m.remitente = 'agente' and c.linea_id = $1`, [L1]);
assert.equal(guardados.length, 2, 'cada envío queda en su chat de la Bandeja');
const act = await filas(`select telefono, ultimo_manual, ultimo_saliente from siguelo_actividad($1)`, [empresa]);
const deAna = act.find((a: any) => a.telefono === '59170000001');
assert.ok(deAna.ultimo_saliente && !deAna.ultimo_manual, 'el masivo no cuenta como un mensaje escrito por ti (no arranca reactivaciones)');
paso('envía uno por vez con pausa al azar, con {nombre} y {sucursal}, queda en la Bandeja y no arranca el seguimiento');

// ---------- 3. Horario y tope por día ----------
enviados.length = 0;
_reiniciarRitmo();
const gente = [0, 1, 2].map((i) => ({ telefono: `5917100000${i}`, nombre: `Persona ${i}`, contacto_id: null }));
// Tope 4 por día desde este número: hoy ya salieron 2 del masivo anterior (el tope suma todos los masivos del número).
const m2 = await crear('Promo', gente, { maximo: 4 });
reloj.ahora = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate(), 23, 30, 0); // 19:30 en Bolivia
await vueltas(4, 61_000);
assert.equal(enviados.length, 2, 'solo 4 por día desde este número, sumando los 2 del masivo anterior');
assert.equal((await masivo(m2)).motivo, 'tope');
reloj.ahora = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() + 1, 0, 10, 0); // 20:10 en Bolivia
await vueltas(3, 61_000);
assert.equal((await masivo(m2)).motivo, 'fuera', 'fuera del horario no envía');
assert.equal(enviados.length, 2);
reloj.ahora = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() + 1, 12, 5, 0); // 8:05 del día siguiente
await vueltas(3, 61_000);
assert.equal(enviados.length, 3, 'al día siguiente sigue');
assert.equal((await masivo(m2)).estado, 'terminado');
const nuevo = await uno(`select c.nombre, c.etapa_id from contactos c where telefono = '59171000000'`);
assert.equal(nuevo?.nombre, 'Persona 0', 'un número nuevo queda como contacto');
paso('respeta el horario y el tope por día (y sigue al día siguiente); los números nuevos quedan como contactos');

// ---------- 4. Sin WhatsApp y errores seguidos ----------
enviados.length = 0;
_reiniciarRitmo();
linea.sinWhatsapp = ['59172000000'];
const m3 = await crear('Aviso', [0, 1, 2, 3, 4].map((i) => ({ telefono: `5917200000${i}`, nombre: null, contacto_id: null })));
await vueltas(2, 61_000);
const sinWa = await uno(`select estado, motivo from siguelo_masivo_envios where masivo_id = $1 and telefono = '59172000000'`, [m3]);
assert.equal(sinWa.estado, 'error');
assert.match(sinWa.motivo, /no tiene WhatsApp/);
linea.falla = true;
await vueltas(5, 61_000);
const r3 = await masivo(m3);
assert.equal(r3.estado, 'pausado', 'tres errores seguidos: se pausa solo');
assert.match(r3.motivo, /errores de envío seguidos/);
linea.falla = false;
await pg.query(`update siguelo_masivos set estado = 'enviando', motivo = null where id = $1`, [m3]);
await vueltas(5, 61_000);
const fin = await filas(`select estado, count(*)::int n from siguelo_masivo_envios where masivo_id = $1 group by estado order by estado`, [m3]);
assert.deepEqual(fin.map((f: any) => `${f.estado}:${f.n}`), ['enviado:1', 'error:4']);
assert.equal(enviados[0].texto.startsWith('Hola, ') || enviados[0].texto.startsWith('Abrimos'), true, 'sin nombre, el saludo queda bien');
paso('salta los números sin WhatsApp y se pausa solo después de 3 errores seguidos');

// ---------- 5. Programado: la lista se arma al empezar (incluye a los que escribieron después) ----------
enviados.length = 0;
_reiniciarRitmo();
await pg.query(`update siguelo_masivos set estado = 'terminado'`);
const nuevoMasivo = async (nombre: string, filtro: unknown, textos: string[], extra: { inicia?: number; adaptar?: boolean } = {}) =>
  (await uno(
    `insert into siguelo_masivos (empresa_id, nombre, linea_id, textos, total, pausa_min_seg, pausa_max_seg, maximo_diario, hora_inicio, hora_fin, filtro, inicia_en, armado_en, adaptar)
     values ($1, $2, $3, $4, 0, 40, 60, 500, '00:00', '23:59', $5::jsonb, $6, null, $7) returning id`,
    [empresa, nombre, L1, textos, JSON.stringify(filtro), new Date(extra.inicia ?? reloj.ahora).toISOString(), !!extra.adaptar],
  )).id;
const tProg = reloj.ahora + 2 * HORA;
const mProg = await nuevoMasivo('Programado', { origen: 'chats' }, ['Hola {nombre}, abrimos inscripciones 🙌'], { inicia: tProg });
await vueltas(2, 61_000);
assert.equal((await masivo(mProg)).armado_en, null, 'todavía no empieza: no tiene lista');
await contacto('59170000050', 'Nueva', primera, L1); // escribe después de programarlo
reloj.ahora = tProg + 1000;
await procesarMasivos();
const rProg = await masivo(mProg);
assert.ok(rProg.armado_en, 'al empezar arma la lista');
const listaProg = (await pg.query<any>(`select telefono from siguelo_masivo_envios where masivo_id = $1`, [mProg])).rows.map((r: any) => r.telefono);
assert.ok(listaProg.includes('59170000050'), 'incluye a quien escribió después de programarlo');
assert.equal(rProg.total, listaProg.length);
await procesarMasivos();
assert.equal((await pg.query<any>(`select count(*)::int n from siguelo_masivo_envios where masivo_id = $1`, [mProg])).rows[0].n, listaProg.length, 'no se arma dos veces');
await pg.query(`update siguelo_masivos set estado = 'cancelado' where id = $1`, [mProg]);
paso('programado: la lista se arma al empezar, con todos los que correspondan en ese momento (también los nuevos)');

// ---------- 6. Solo los que mostraron interés (lo que anotó la IA) ----------
const lectura = (tel: string, contactoId: string, interes: string) =>
  pg.query(
    `insert into siguelo_ia_lecturas (conversacion_id, empresa_id, contacto_id, linea_id, interes)
     select c.id, $1, $2, $3, $4 from conversaciones c where c.contacto_telefono = $5 and c.linea_id = $3 limit 1`,
    [empresa, contactoId, L1, interes, tel],
  );
await lectura('59170000001', ana, 'Curso de ajedrez para su hijo de 9 años');
await lectura('59170000002', beto, 'Dibujo y pintura');
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'chats', intereses: ['Ajedrez'] })), ['59170000001'], 'por palabra (sin importar mayúsculas)');
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'chats', con_interes: true })), ['59170000001', '59170000002'], 'cualquier interés');
const { interesesComunes } = await import(R + 'masivos/masivos.ts');
assert.ok((await interesesComunes(empresa)).some((x: any) => /ajedrez/i.test(x.texto)), 'muestra los intereses para elegir');
paso('solo a los que mostraron interés, según lo que anotó la IA (por palabra o cualquiera)');

// ---------- 7. Grupos de WhatsApp ----------
enviados.length = 0;
_reiniciarRitmo();
const GRUPO = '120363000000000001@g.us';
assert.deepEqual((await armarDestinatarios(empresa, L1, { origen: 'grupos', grupos: [{ id: GRUPO, nombre: 'Padres Quillacollo' }] })).map((d: any) => d.telefono), [GRUPO]);
const mGrupo = await nuevoMasivo('Aviso a grupos', { origen: 'grupos', grupos: [{ id: GRUPO, nombre: 'Padres Quillacollo' }] }, ['Hola {nombre}, mañana no hay clases 🙏']);
await vueltas(3, 61_000);
assert.equal(enviados.find((e) => e.jid === GRUPO)?.texto, 'Hola, mañana no hay clases 🙏', 'se publica en el grupo, sin {nombre}');
assert.equal((await uno(`select count(*)::int n from contactos where telefono = $1`, [GRUPO])).n, 0, 'un grupo no queda como contacto');
assert.equal((await masivo(mGrupo)).estado, 'terminado');
paso('se publica en grupos de WhatsApp (sin crear contactos ni chats)');

// ---------- 8. "Que la IA adapte el mensaje": fiel al original, con lo que el cliente ya contó ----------
enviados.length = 0;
_reiniciarRitmo();
await pg.query(`insert into siguelo_ia (empresa_id, activa, modo) values ($1, true, 'automatico')`, [empresa]);
await pg.query(`insert into siguelo_ia_clave (empresa_id, clave) values ($1, 'sk-prueba')`, [empresa]);
const pedidosIA: string[] = [];
const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: string, init: any) => {
  if (!String(url).startsWith('https://api.openai.com/')) return fetchReal(url, init);
  const usuario: string = JSON.parse(init.body).messages[1].content;
  pedidosIA.push(usuario);
  const mensaje = /ajedrez/.test(usuario) ? 'Hola Ana, abrimos inscripciones 🙌 ¡Tu hijo de 9 años puede seguir con ajedrez!' : '';
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ mensaje }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200 });
}) as typeof fetch;
const mAdapt = await nuevoMasivo('Adaptado', { origen: 'chats', intereses: [] }, ['Hola {nombre}, abrimos inscripciones 🙌'], { adaptar: true });
await vueltas(30, 61_000);
const aAna = enviados.find((e) => e.jid.startsWith('59170000001'))?.texto;
assert.equal(aAna, 'Hola Ana, abrimos inscripciones 🙌 ¡Tu hijo de 9 años puede seguir con ajedrez!', 'adaptado con lo que contó');
assert.ok(pedidosIA.some((p) => /MENSAJE ORIGINAL:\n"""\nHola Ana, abrimos inscripciones 🙌\n"""/.test(p) && /Le interesa: Curso de ajedrez/.test(p)), 'la IA recibe el original y lo que sabemos');
assert.equal(enviados.find((e) => e.jid.startsWith('59170000050'))?.texto, 'Hola Nueva, abrimos inscripciones 🙌', 'si no hay nada que agregar, sale el original');
await pg.query(`update siguelo_masivos set estado = 'cancelado' where id = $1`, [mAdapt]);
globalThis.fetch = fetchReal;
paso('"que la IA adapte el mensaje": fiel al original, con los datos del cliente; si no hay nada, sale igual');

// ---------- WhatsApp no responde: el envío no se traba para siempre ----------
const { limites } = await import(R + 'reintento.ts');
limites.envioMs = 150;
_reiniciarRitmo();
const antesColgado = enviados.length;
const mc = await crear('Colgado', [{ telefono: '59174000001', nombre: 'Lía', contacto_id: null }]);
linea.cuelga = true;
await vueltas(2, 61_000);
const colgado = await uno(`select estado from siguelo_masivo_envios where masivo_id = $1`, [mc]);
assert.equal(colgado.estado, 'pendiente', 'no queda trabado en "enviando": vuelve a la fila');
assert.equal((await masivo(mc)).estado, 'enviando', 'el masivo sigue (no se pausa)');
linea.cuelga = false;
await vueltas(3, 61_000);
assert.equal(enviados.length, antesColgado + 1, 'cuando WhatsApp responde, sale');
assert.equal((await uno(`select estado from siguelo_masivo_envios where masivo_id = $1`, [mc])).estado, 'enviado');
limites.envioMs = 90_000;
paso('si WhatsApp no responde, el envío no se traba: vuelve a la fila y sale después');

// ---------- Cambiar un envío en marcha: vale desde el próximo mensaje ----------
{
  _reiniciarRitmo();
  enviados.length = 0;
  const gente = [1, 2, 3, 4].map((n) => ({ telefono: `5917000110${n}`, nombre: `Persona ${n}`, contacto_id: null }));
  const me = await crear('Editar en marcha', gente, { textos: ['Texto viejo {nombre}'] });
  await vueltas(2, 61_000);
  const antes = enviados.length;
  assert.ok(antes >= 1 && antes < 4, 'ya salió alguno, faltan otros');
  // Como el botón "Editar" (lo que guarda el servidor): máximo por día más bajo (1, ya alcanzado hoy) y mensaje nuevo.
  await pg.query(`update siguelo_masivos set textos = $2, maximo_diario = 1 where id = $1`, [me, ['Texto nuevo {nombre}']]);
  await vueltas(3, 61_000);
  assert.equal(enviados.length, antes, 'el máximo por día nuevo vale enseguida: no sale nada más hoy');
  // Lo subes otra vez: sigue, y con el mensaje nuevo.
  // Y le pones una imagen: sale desde el próximo, con el texto como leyenda.
  await pg.query(`update siguelo_masivos set maximo_diario = 1000, media_tipo = 'imagen', media_url = 'https://x/nueva.jpg', media_nombre = 'nueva.jpg' where id = $1`, [me]);
  await vueltas(2, 61_000);
  const nuevos = enviados.slice(antes).map((e) => e.texto);
  assert.ok(nuevos.length >= 1, 'al subir el máximo, sigue');
  assert.ok(nuevos.every((t) => /^Texto nuevo Persona/.test(t)), 'el mensaje nuevo sale desde el próximo');
  assert.ok(enviados.slice(antes).every((e) => e.imagen === 'https://x/nueva.jpg'), 'con la imagen nueva');
  assert.ok(enviados.slice(0, antes).every((e) => !e.imagen), 'lo que ya salió, sin imagen');
  assert.ok(enviados.slice(0, antes).every((e) => /^Texto viejo/.test(e.texto)), 'lo que ya salió no cambia');
  const r = await masivo(me);
  assert.ok(['enviando', 'terminado'].includes(r.estado), 'sigue donde iba');
  await pg.query(`update siguelo_masivos set estado = 'cancelado' where id = $1`, [me]);
  enviados.length = 0;
}
paso('cambiar un envío en marcha: el mensaje, la imagen y el ritmo nuevos valen desde el próximo; lo enviado no cambia');

// ---------- Dos masivos del mismo número a la vez: uno a personas y otro a grupos ----------
{
  _reiniciarRitmo();
  enviados.length = 0;
  const personas = [1, 2, 3, 4].map((n) => ({ telefono: `5917000120${n}`, nombre: `Cliente ${n}`, contacto_id: null }));
  const grupos = ['120363000000000011@g.us', '120363000000000012@g.us'].map((g) => ({ telefono: g, nombre: 'Grupo: Papás', contacto_id: null }));
  const mp = await crear('A los que escribieron', personas, { textos: ['Hola {nombre} 👋'], maximo: 1000 });
  // Hoy este número ya mandó muchos mensajes a personas y 1 publicación en un grupo: el máximo del masivo a
  // grupos (3) cuenta solo las publicaciones en grupos, así que salen los 2.
  const mg = await crear('A los grupos', grupos, { textos: ['Aviso para el grupo 📣'], maximo: 3 });
  const nuestros = new Set([...personas, ...grupos].map((d) => d.telefono));
  const salidas: { t: number; jid: string }[] = [];
  for (let i = 0; i < 80; i++) {
    const antes = enviados.length;
    await procesarMasivos();
    const nuevos = enviados.slice(antes).filter((e) => nuestros.has(e.jid.replace('@s.whatsapp.net', '')));
    assert.ok(nuevos.length <= 1, 'nunca salen dos mensajes juntos desde el mismo número');
    for (const e of nuevos) salidas.push({ t: reloj.ahora, jid: e.jid });
    avanzar(5_000);
  }
  const aGrupo = salidas.filter((x) => x.jid.endsWith('@g.us'));
  const aPersona = salidas.filter((x) => !x.jid.endsWith('@g.us'));
  assert.equal(aPersona.length, 4, 'les llegó a todas las personas');
  assert.equal(aGrupo.length, 2, 'se publicó en los 2 grupos (el masivo a personas no le quitó cupo)');
  assert.ok(aGrupo[0].t < aPersona[aPersona.length - 1].t && aPersona[0].t < aGrupo[aGrupo.length - 1].t, 'los dos avanzan a la vez: no espera a que termine el otro');
  for (let i = 1; i < salidas.length; i++) assert.ok(salidas[i].t - salidas[i - 1].t >= 15_000, 'entre dos mensajes del mismo número pasan al menos 15 s');
  assert.equal((await masivo(mp)).estado, 'terminado');
  assert.equal((await masivo(mg)).estado, 'terminado');
  enviados.length = 0;
}
paso('dos masivos del mismo número a la vez (personas y grupos): avanzan juntos, sin mensajes juntos y con cupos aparte');

// ---------- A cada persona de un grupo de WhatsApp (mensaje privado) ----------
linea.user = { id: '59171111111:5@s.whatsapp.net', lid: '111111111111111:5@lid' };
linea.grupos = {
  'g1@g.us': [
    { id: '59171111111@s.whatsapp.net' }, // este mismo número: no
    { id: '59170000001@s.whatsapp.net' },
    { id: '278683399024812@lid', phoneNumber: '59170000088@s.whatsapp.net' }, // con número real
    { id: '252359812849697@lid' }, // solo el ID interno: también le llega
    { id: '59170000003@s.whatsapp.net' }, // está en Venta Perdida
  ],
  'g2@g.us': [{ id: '59170000001@s.whatsapp.net' }, { id: '59170000099@s.whatsapp.net' }, { id: '111111111111111@lid' }],
};
const deGrupos = await armarDestinatarios(empresa, L1, { origen: 'miembros', grupos: [{ id: 'g1@g.us', nombre: 'Papás' }, { id: 'g2@g.us', nombre: 'Verano' }] });
assert.deepEqual(tels(deGrupos), ['252359812849697', '59170000001', '59170000088', '59170000099'], 'sin este número, sin repetir, sin Venta Perdida; con el ID interno si no hay número');
assert.ok(!deGrupos.some((d: { telefono: string }) => d.telefono.endsWith('@g.us')), 'no se publica en el grupo');
assert.deepEqual(tels(await armarDestinatarios(empresa, L1, { origen: 'miembros', grupos: [{ id: 'g1@g.us', nombre: 'Papás' }], sin_perdidos: false })), ['252359812849697', '59170000001', '59170000003', '59170000088']);
linea.activa = false;
await assert.rejects(armarDestinatarios(empresa, L1, { origen: 'miembros', grupos: [{ id: 'g1@g.us', nombre: 'Papás' }] }), /no está conectado/);
linea.activa = true;
linea.grupos = {};
linea.user = undefined;
paso('a cada persona de un grupo: mensaje privado (sin tu número, sin repetir, con los mismos filtros)');

// ---------- Según qué tan interesados están, e incluir o excluir etapas y etiquetas ----------
{
  const N = await import(R + 'masivos/nivel.ts');
  const { armar } = await import(R + 'masivos/masivos.ts');
  const L3 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'El Alto', '59173333333', 'activo') returning id`, [empresa])).id;
  const segunda = (await uno(`select id from etapas_venta where empresa_id = $1 and tipo = 'normal' order by orden offset 1 limit 1`, [empresa])).id;
  const chat = async (tel: string, nombre: string, msgs: [string, string][], etapaId = primera) => {
    await pg.query(`insert into contactos (empresa_id, telefono, nombre, etapa_id) values ($1, $2, $3, $4) on conflict do nothing`, [empresa, tel, nombre, etapaId]);
    const cv = (await uno(`insert into conversaciones (linea_id, contacto_telefono, contacto_nombre) values ($1, $2, $3) returning id`, [L3, tel, nombre])).id;
    let t = reloj.ahora - 3 * HORA;
    for (const [quien, texto] of msgs) await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, creado_en) values ($1, $2, 'texto', $3, $4)`, [cv, quien, texto, new Date((t += MIN)).toISOString()]);
    return cv;
  };
  await chat('59170000061', 'Saludo', [['cliente', 'Hola, quiero más información'], ['agente', 'Hola, te mando los horarios y precios']]);
  const cPregunta = await chat('59170000062', 'Pregunta', [['cliente', '¿Cuánto cuesta el curso de ajedrez?'], ['agente', 'Cuesta 200 Bs']]);
  await chat('59170000063', 'Casi', [['cliente', 'Pásame el QR, el lunes pago']]);
  await chat('59170000064', 'Inscrito', [['cliente', 'Ya pagué, te mando el comprobante']]);
  await chat('59170000065', 'Mudo', [['agente', 'Hola, ¿te interesa el curso de verano?']]);
  await chat('59170000066', 'Pensando', [['cliente', 'Lo voy a pensar, el lunes te confirmo']], segunda);
  const pensando = (await uno(`select id from contactos where telefono = '59170000066'`)).id;
  const casi = (await uno(`select id from contactos where telefono = '59170000063'`)).id;
  const etq = (await uno(`insert into etiquetas_whatsapp (linea_id, whatsapp_id, nombre) values ($1, '9', 'Ya hablamos') returning id`, [L3])).id;
  await pg.query(`insert into contacto_etiquetas (contacto_id, etiqueta_id) values ($1, $2)`, [casi, etq]);

  // La IA falsa: lee cada chat de la tanda y responde su nivel.
  const tandas: string[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    if (!String(url).startsWith('https://api.openai.com/')) return fetchReal(url, init);
    const usuario: string = JSON.parse(init.body).messages[1].content;
    tandas.push(usuario);
    const json: Record<string, string> = {};
    for (const parte of usuario.split(/=== (c\d+) ===/).slice(1).reduce((a: string[][], x, i, arr) => (i % 2 ? a : [...a, [x, arr[i + 1]]]), [])) {
      const [id, texto] = parte;
      json[id] = /pagué/.test(texto) ? 'inscrito' : /QR|pensar|cómo pago/.test(texto) ? 'decidiendo' : /cuesta/.test(texto) ? 'interes' : 'nada';
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(json) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200 });
  }) as typeof fetch;

  const conNivel = (niveles: string[], extra: Record<string, unknown> = {}) => armarDestinatarios(empresa, L3, { origen: 'chats', niveles, ...extra } as any).then(tels);
  assert.equal(await N.sinRevisar(empresa, L3), 6, 'todavía no se leyó ningún chat');
  assert.deepEqual(await conNivel(['nada']), [], 'sin leer no se cuentan');
  N.limitesNivel.porConsulta = 2;
  const r1 = await N.leerNiveles(empresa, L3);
  assert.deepEqual(r1, { leidos: 6, faltan: 0 });
  assert.equal(tandas.length, 3, 'de a 2 chats por consulta; el que nunca escribió no necesita la IA');
  assert.ok(!tandas.some((t) => t.includes('curso de verano')), 'el chat donde solo escribimos nosotros no se manda a la IA');
  assert.ok(tandas.some((t) => t.includes('Cliente: ¿Cuánto cuesta el curso de ajedrez?') && t.includes('Nosotros: Cuesta 200 Bs')), 'la IA lee los dos lados del chat');
  assert.equal(await N.sinRevisar(empresa, L3), 0);
  assert.deepEqual(await conNivel(['nada']), ['59170000061', '59170000065'], 'escribieron y no dijeron nada');
  assert.deepEqual(await conNivel(['interes']), ['59170000062'], 'preguntaron');
  assert.deepEqual(await conNivel(['decidiendo']), ['59170000063', '59170000066'], 'casi se inscriben');
  assert.deepEqual(await conNivel(['inscrito']), ['59170000064'], 'ya se inscribieron');
  assert.deepEqual(await conNivel(['interes', 'decidiendo']), ['59170000062', '59170000063', '59170000066'], 'varios niveles a la vez');
  // "A todos menos los que ya se inscribieron" (la pantalla manda los otros tres niveles).
  assert.deepEqual(await conNivel(['nada', 'interes', 'decidiendo']), ['59170000061', '59170000062', '59170000063', '59170000065', '59170000066'], 'a todos menos los inscritos');
  assert.deepEqual(await conNivel(['decidiendo'], { excluir_etapas: [segunda] }), ['59170000063'], 'menos los de una etapa');
  assert.deepEqual(await conNivel([], { excluir_etiquetas: [etq] }), ['59170000061', '59170000062', '59170000064', '59170000065', '59170000066'], 'menos los de una etiqueta');
  assert.deepEqual(await conNivel([], { etapas: [segunda] }), ['59170000066'], '"solo estas etapas" sigue igual');
  paso('según qué tan interesados están (la IA lee cada chat una vez), y "a todos menos" etapas o etiquetas');

  // Si vuelve a escribir, se lee de nuevo (solo ese chat).
  tandas.length = 0;
  await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, creado_en) values ($1, 'cliente', 'texto', 'Quiero inscribir a mi hijo, ¿cómo pago?', now())`, [cPregunta]);
  await pg.query(`update conversaciones set ultima_actividad = now() + interval '1 minute' where id = $1`, [cPregunta]);
  assert.equal(await N.sinRevisar(empresa, L3), 1);
  assert.deepEqual(await N.leerNiveles(empresa, L3), { leidos: 1, faltan: 0 });
  assert.equal(tandas.length, 1);
  assert.deepEqual(await conNivel(['decidiendo']), ['59170000062', '59170000063', '59170000066'], 'ahora casi se inscribe');

  // "Todos mis contactos": los que nunca escribieron cuentan como "no dijeron nada"; los chats de otros números sin leer, no.
  await pg.query(`insert into contactos (empresa_id, telefono, nombre, etapa_id) values ($1, '59170000067', 'Importado', $2)`, [empresa, primera]);
  const todosNada = tels(await armarDestinatarios(empresa, L3, { origen: 'todos', niveles: ['nada'] } as any));
  assert.ok(todosNada.includes('59170000067') && todosNada.includes('59170000061') && !todosNada.includes('59170000001'), 'sin chat = nada; los de otros números sin leer quedan afuera');

  // Se guardan consultas para responder a los clientes.
  const fecha = new Date(Date.now() - 4 * HORA).toISOString().slice(0, 10);
  await pg.query(`insert into siguelo_ia_uso (empresa_id, fecha, consultas) values ($1, $2, 400) on conflict (empresa_id, fecha) do update set consultas = 400`, [empresa, fecha]);
  await chat('59170000068', 'Nuevo', [['cliente', 'Mándame el QR por favor']]);
  tandas.length = 0;
  const rCupo = await N.leerNiveles(empresa, L3);
  assert.ok(rCupo.error && /muchas consultas/.test(rCupo.error) && rCupo.faltan === 1 && tandas.length === 0, 'no gasta las consultas que quedan para los clientes');
  await pg.query(`update siguelo_ia_uso set consultas = 0 where empresa_id = $1`, [empresa]);

  // Un masivo programado lee al empezar los chats que llegaron después.
  const mp = (await uno(
    `insert into siguelo_masivos (empresa_id, nombre, linea_id, textos, total, pausa_min_seg, pausa_max_seg, maximo_diario, hora_inicio, hora_fin, filtro)
     values ($1, 'Casi se inscriben', $2, $3, 0, 40, 60, 150, '08:00', '20:00', $4) returning *`,
    [empresa, L3, ['Hola {nombre}, ¿te guardo el cupo?'], JSON.stringify({ origen: 'chats', niveles: ['decidiendo'] })],
  ));
  assert.equal(await armar(mp), true);
  assert.deepEqual((await filas(`select telefono from siguelo_masivo_envios where masivo_id = $1 order by telefono`, [mp.id])).map((f: any) => f.telefono), ['59170000062', '59170000063', '59170000066', '59170000068'], 'al empezar lee al que escribió recién');
  await pg.query(`update siguelo_masivos set estado = 'cancelado' where id = $1`, [mp.id]);
  globalThis.fetch = fetchReal;
  paso('si vuelve a escribir se lee de nuevo; sin chat = no dijo nada; guarda consultas para los clientes; un programado lee al empezar');
}

console.log(`\n${ok} pasos OK · mensajes "enviados":`);
for (const e of enviados) console.log(`  → ${e.jid} ${JSON.stringify(e.texto)}`);
