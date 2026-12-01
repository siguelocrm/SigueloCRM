// Prueba de la versión de WhatsApp Web con la que se conecta (server/src/whatsapp/conexion.ts → versionVigente).
// Desde el 1/12/2026 WhatsApp rechaza (405, sin QR ni código) la versión que publica Baileys: se le
// pregunta a WhatsApp Web la suya.
import assert from 'node:assert/strict';
import './hooks.mjs';

process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
let swJs: string | null = 'self.__swData={"client_revision":1099998877,"other":1}';
let pedidos = 0;
const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: string, init: unknown) => {
  if (String(url) === 'https://web.whatsapp.com/sw.js') {
    pedidos++;
    return swJs === null ? new Response('no', { status: 403, statusText: 'Forbidden' }) : new Response(swJs, { status: 200 });
  }
  if (String(url).includes('baileys')) return new Response('no', { status: 500 });
  return fetchReal(url as never, init as never);
}) as typeof fetch;

const { versionVigente, olvidarVersion } = await import(new URL('../server/src/whatsapp/conexion.ts', import.meta.url).href);
let ok = 0;
const paso = (n: string) => { ok++; console.log('✓', n); };

assert.deepEqual(await versionVigente(), [2, 3000, 1099998877], 'la que usa WhatsApp Web hoy');
await versionVigente();
assert.equal(pedidos, 1, 'se guarda (no se pregunta en cada conexión)');
paso('se conecta con la versión que usa WhatsApp Web hoy (no la que publica Baileys)');

olvidarVersion(); // WhatsApp rechazó la versión (405)
swJs = 'self.__swData={"client_revision":1100000001}';
assert.deepEqual(await versionVigente(), [2, 3000, 1100000001]);
paso('si WhatsApp rechaza la versión (405), vuelve a preguntar');

olvidarVersion();
swJs = null;
const v = await versionVigente();
assert.ok(Array.isArray(v) && v[0] === 2, 'si WhatsApp Web no contesta, usa la de Baileys (como antes)');
paso('si WhatsApp Web no contesta, se conecta como antes');

console.log(`\n${ok} pruebas de la versión de WhatsApp: todas bien.`);
process.exit(0);
