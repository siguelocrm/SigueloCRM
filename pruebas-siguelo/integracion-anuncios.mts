// Prueba de los clientes que llegan por anuncios (server/src/siguelo/anuncios.ts, sección 57): se reconoce el
// dato del anuncio que manda WhatsApp (Facebook o Instagram) y tus frases del anuncio; cada chat queda
// anotado con su número, el contacto lleva su origen y el reporte cuenta por número, red y anuncio.
import assert from 'node:assert/strict';
import { pg, prepararBase } from './mock-db.mjs';
import { redirigidos } from './hooks.mjs';

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/siguelo/', import.meta.url).href;
const { anuncioDelMensaje, fraseQueCoincide, limpiarFrases, revisarAnuncio, revisarChatsAnteriores, reporteAnuncios, olvidarFrases } = await import(R + 'anuncios.ts');
assert.ok(redirigidos.includes('db'));

let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };

await prepararBase();
const uno = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows[0];
const empresa = (await uno(`insert into empresas (nombre) values ('Club') returning id`)).id;
const L1 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Quillacollo', '59171111111', 'activo') returning id`, [empresa])).id;
const L2 = (await uno(`insert into lineas_whatsapp (empresa_id, nombre, numero, estado) values ($1, 'Cercado', '59172222222', 'activo') returning id`, [empresa])).id;
const chat = async (linea: string, tel: string, texto = 'Hola', cuando?: string) => {
  const cv = (await uno(`insert into conversaciones (linea_id, contacto_telefono) values ($1, $2) returning id`, [linea, tel])).id;
  await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido, creado_en) values ($1, 'cliente', 'texto', $2, coalesce($3::timestamptz, now()))`, [cv, texto, cuando ?? null]);
  return cv;
};
const filas = async (cv: string) => (await pg.query<any>(`select * from siguelo_anuncio_chats where conversacion_id = $1`, [cv])).rows;

// 1. El dato del anuncio, en cualquier tipo de mensaje.
{
  const ad = { title: 'Curso de vacaciones', sourceUrl: 'https://fb.me/abc', sourceId: '120200', sourceType: 'ad' };
  assert.deepEqual(anuncioDelMensaje({ message: { extendedTextMessage: { text: 'Hola', contextInfo: { externalAdReply: ad } } } }), { red: 'Facebook Ads', anuncio: 'Curso de vacaciones', anuncio_id: '120200' });
  assert.equal(anuncioDelMensaje({ message: { imageMessage: { contextInfo: { externalAdReply: { ...ad, sourceUrl: 'https://www.instagram.com/p/x' } } } } })?.red, 'Instagram Ads');
  assert.equal(anuncioDelMensaje({ message: { extendedTextMessage: { text: 'Hola', contextInfo: { externalAdReply: { title: 'x' }, entryPointConversionApp: 'instagram' } } } })?.red, 'Instagram Ads');
  // Dentro de un mensaje temporal.
  assert.equal(anuncioDelMensaje({ message: { ephemeralMessage: { message: { extendedTextMessage: { text: 'Hola', contextInfo: { externalAdReply: ad } } } } } })?.anuncio, 'Curso de vacaciones');
  // Sin el bloque del anuncio, pero con la fuente de conversión.
  assert.equal(anuncioDelMensaje({ message: { extendedTextMessage: { text: 'Hola', contextInfo: { conversionSource: 'FB_Ads' } } } })?.red, 'Facebook Ads');
  assert.equal(anuncioDelMensaje({ message: { conversation: 'Hola' } }), null);
  assert.equal(anuncioDelMensaje({ message: { extendedTextMessage: { text: 'mira', contextInfo: { stanzaId: 'x' } } } }), null, 'una respuesta citada no es un anuncio');
  paso('reconoce el dato del anuncio (Facebook o Instagram) en cualquier mensaje, también temporal');
}

// 2. Las frases: sin mayúsculas, tildes ni signos; una frase muy corta no cuenta.
{
  const frases = limpiarFrases([{ texto: 'Hola, vi su anuncio y quiero información', red: 'Facebook Ads' }, { texto: 'Vengo de TikTok', red: 'TikTok Ads' }, { texto: 'ok', red: 'Facebook Ads' }, { texto: 'hola vi su anuncio y quiero informacion' }]);
  assert.equal(frases.length, 2, 'sin la corta ni la repetida');
  assert.equal(fraseQueCoincide('¡HOLA! Vi su anuncio y quiero INFORMACIÓN 😊 para mi hijo', frases)?.red, 'Facebook Ads');
  assert.equal(fraseQueCoincide('vengo de tiktok', frases)?.red, 'TikTok Ads');
  assert.equal(fraseQueCoincide('Hola, quiero información', frases), null);
  paso('las frases del anuncio se comparan sin mayúsculas, tildes, signos ni emojis');
}

// 3. Un chat desde un anuncio: queda anotado con su número y el contacto lleva el origen (una vez por día).
const adMsg = (titulo: string) => ({ message: { extendedTextMessage: { text: 'Hola', contextInfo: { externalAdReply: { title: titulo, sourceUrl: 'https://fb.me/x', sourceId: '1' } } } } });
const cvA = await chat(L1, '59170000001');
assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvA, telefono: '59170000001', texto: 'Hola', msg: adMsg('Curso de vacaciones') }), true);
assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvA, telefono: '59170000001', texto: 'Hola otra vez', msg: adMsg('Curso de vacaciones') }), false, 'el mismo día no cuenta dos veces');
{
  const f = await filas(cvA);
  assert.deepEqual([f.length, f[0].red, f[0].como, f[0].anuncio, f[0].linea_id], [1, 'Facebook Ads', 'anuncio', 'Curso de vacaciones', L1]);
  const c = await uno(`select id, origen from contactos where telefono = '59170000001'`);
  assert.equal(c.origen, 'Facebook Ads', 'el contacto se crea con su origen');
  assert.equal(f[0].contacto_id, c.id);
}
// Un contacto con origen escrito a mano no se pisa (pero el chat igual cuenta).
await pg.query(`insert into contactos (empresa_id, telefono, origen) values ($1, '59170000002', 'Referido')`, [empresa]);
const cvB = await chat(L2, '59170000002');
await revisarAnuncio({ lineaId: L2, conversacionId: cvB, telefono: '59170000002', texto: 'Hola', msg: { message: { imageMessage: { contextInfo: { externalAdReply: { title: 'Ajedrez para niños', sourceUrl: 'https://instagram.com/p/1' } } } } } });
assert.equal((await uno(`select origen from contactos where telefono = '59170000002'`)).origen, 'Referido');
assert.equal((await filas(cvB))[0].red, 'Instagram Ads');
// Un mensaje normal no anota nada.
const cvC = await chat(L1, '59170000003');
assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvC, telefono: '59170000003', texto: 'Hola, quiero información', msg: { message: { conversation: 'Hola, quiero información' } } }), false);
assert.equal((await filas(cvC)).length, 0);
paso('un chat desde un anuncio queda anotado con su número (una vez por día) y el contacto lleva su origen sin pisar el que escribiste');

// 4. Con tus frases: los nuevos cuentan al llegar, y los de los últimos 90 días al guardarlas.
const hace10 = new Date(Date.now() - 10 * 86_400_000).toISOString();
const hace200 = new Date(Date.now() - 200 * 86_400_000).toISOString();
const cvViejo = await chat(L2, '59170000004', 'Hola! Vi su anuncio y quiero información del curso', hace10);
const cvMuyViejo = await chat(L2, '59170000005', 'hola vi su anuncio y quiero informacion', hace200);
const cvOtro = await chat(L2, '59170000006', 'Hola, ¿vi su anuncio? no sé', hace10);
const frases = [{ texto: 'Hola, vi su anuncio y quiero información', red: 'Facebook Ads' as const }, { texto: 'Vengo de TikTok', red: 'TikTok Ads' as const }];
await pg.query(`insert into siguelo_anuncio_ajustes (empresa_id, frases) values ($1, $2)`, [empresa, JSON.stringify(frases)]);
olvidarFrases();
assert.equal(await revisarChatsAnteriores(empresa, frases), 1, 'solo el de hace 10 días que dice la frase entera');
assert.equal((await filas(cvViejo))[0].creado_en.toISOString(), hace10, 'cuenta en el día que escribió');
assert.equal((await filas(cvMuyViejo)).length + (await filas(cvOtro)).length, 0);
assert.equal(await revisarChatsAnteriores(empresa, frases), 0, 'no se cuenta dos veces');
const cvTik = await chat(L1, '59170000007', 'Hola! vengo de TikTok');
assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvTik, telefono: '59170000007', texto: 'Hola! vengo de TikTok', msg: { message: { conversation: 'Hola! vengo de TikTok' } } }), true);
assert.deepEqual([(await filas(cvTik))[0].red, (await filas(cvTik))[0].como], ['TikTok Ads', 'frase']);
paso('con tus frases del anuncio cuentan los nuevos (también TikTok) y los chats de los últimos 90 días');

// 5. El reporte: por número, por red, por anuncio y cuántos compraron.
{
  const ana = await uno(`select id from contactos where telefono = '59170000001'`);
  await pg.query(`insert into oportunidades (empresa_id, contacto_id, monto, estado) values ($1, $2, 150, 'ganada')`, [empresa, ana.id]);
  const r = await reporteAnuncios(empresa, [{ id: L1, nombre: 'Quillacollo' }, { id: L2, nombre: 'Cercado' }], new Date(Date.now() - 30 * 86_400_000).toISOString(), new Date(Date.now() + 60_000).toISOString());
  assert.equal(r.total, 4);
  assert.deepEqual(r.por_red, { 'Facebook Ads': 2, 'Instagram Ads': 1, 'TikTok Ads': 1 });
  const q = r.numeros.find((n) => n.numero === 'Quillacollo')!;
  const c = r.numeros.find((n) => n.numero === 'Cercado')!;
  assert.deepEqual([q.chats_nuevos, q.de_anuncios, q.ganados, q.por_red], [3, 2, 1, { 'Facebook Ads': 1, 'TikTok Ads': 1 }]);
  assert.deepEqual([c.de_anuncios, c.ganados, c.por_red], [2, 0, { 'Instagram Ads': 1, 'Facebook Ads': 1 }]);
  assert.deepEqual(r.anuncios.map((a) => a.anuncio), ['Curso de vacaciones', 'Ajedrez para niños']);
  // Solo lo del número que pides.
  assert.equal((await reporteAnuncios(empresa, [{ id: L2, nombre: 'Cercado' }], new Date(Date.now() - 30 * 86_400_000).toISOString(), new Date().toISOString())).total, 2);
  paso('el reporte cuenta por número (de cuántos chats nuevos), por red y por anuncio, y cuántos compraron');
}

// 6. Los textos que WhatsApp deja escritos en un anuncio se reconocen siempre, pero solo si inician el chat.
{
  const cvD = await chat(L1, '59170000008', '¡Hola! Quiero más información.');
  assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvD, telefono: '59170000008', texto: '¡Hola! Quiero más información.', msg: { message: { conversation: '¡Hola! Quiero más información.' } } }), true);
  assert.deepEqual([(await filas(cvD))[0].red, (await filas(cvD))[0].como], ['Facebook Ads', 'frase']);
  // Un cliente que ya venía conversando y a mitad pide "más información" no cuenta como anuncio.
  const cvE = await chat(L1, '59170000009', 'Hola, buenas tardes', new Date(Date.now() - 2 * 3_600_000).toISOString());
  await pg.query(`insert into mensajes (conversacion_id, remitente, tipo, contenido) values ($1, 'cliente', 'texto', 'Quiero más información del horario')`, [cvE]);
  assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvE, telefono: '59170000009', texto: 'Quiero más información del horario', msg: { message: { conversation: 'Quiero más información del horario' } } }), false);
  assert.equal((await filas(cvE)).length, 0);
  paso('los textos que deja escrito un anuncio ("Quiero más información") cuentan siempre, solo si inician el chat');
}

// 7. Un QR impreso (banner del desfile): cuenta aparte como "QR / banner" y se ve qué banner fue.
{
  const desfile = { texto: 'Me interesan los cursos para niños en Quillacollo', red: 'QR / banner' as const };
  assert.deepEqual(limpiarFrases([desfile]), [desfile], 'se guarda como QR / banner');
  await pg.query(`update siguelo_anuncio_ajustes set frases = $2 where empresa_id = $1`, [empresa, JSON.stringify([...frases, desfile])]);
  olvidarFrases();
  const texto = 'Me interesan los cursos para niños en Quillacollo';
  const cvQ = await chat(L1, '59170000010', texto);
  assert.equal(await revisarAnuncio({ lineaId: L1, conversacionId: cvQ, telefono: '59170000010', texto, msg: { message: { conversation: texto } } }), true);
  const f = (await filas(cvQ))[0];
  assert.deepEqual([f.red, f.como, f.anuncio], ['QR / banner', 'frase', texto]);
  assert.equal((await uno(`select origen from contactos where telefono = '59170000010'`)).origen, 'QR / banner');
  const r = await reporteAnuncios(empresa, [{ id: L1, nombre: 'Quillacollo' }], new Date(Date.now() - 86_400_000).toISOString(), new Date(Date.now() + 60_000).toISOString());
  assert.equal(r.numeros[0].por_red['QR / banner'], 1);
  assert.ok(r.anuncios.some((a) => a.anuncio === texto && a.red === 'QR / banner' && a.chats === 1), JSON.stringify(r.anuncios));
  paso('un QR impreso (banner del desfile) cuenta aparte como "QR / banner", con el mensaje del banner');
}

console.log(`\n${ok} pasos OK`);
