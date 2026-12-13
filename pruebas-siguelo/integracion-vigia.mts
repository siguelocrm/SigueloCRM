// Prueba del vigía de las conexiones (server/src/siguelo/vigia.ts): un número vinculado que quedó
// "conectando" más de 4 minutos (la reconexión se trabó) se vuelve a conectar solo. Antes quedaba así
// para siempre: Conexiones decía "Conectado" y la IA "No está conectado".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-'));
process.env.AUTH_DIR = dir;
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_KEY = 'prueba';
const R = new URL('../server/src/', import.meta.url).href;
const { hayQueReconectar, TRABADA_MS } = await import(R + 'siguelo/vigia.ts');
const { guardarSesion, borrarSesion, carpetaAuth } = await import(R + 'whatsapp/sesiones.ts');

let ok = 0;
const paso = (t: string) => console.log(`✓ ${t}`, ++ok);
const vincular = (id: string) => {
  fs.mkdirSync(carpetaAuth(id), { recursive: true });
  fs.writeFileSync(path.join(carpetaAuth(id), 'creds.json'), JSON.stringify({ me: { id: '59170000000:1@s.whatsapp.net' } }));
};
const sock = {} as never;
const t0 = Date.now();

vincular('A');
guardarSesion('A', { sock, estado: 'conectando', qrDataUrl: null });
assert.equal(hayQueReconectar('A', t0), false, 'recién empezó a reconectar: espera');
assert.equal(hayQueReconectar('A', t0 + TRABADA_MS - 1000), false);
assert.equal(hayQueReconectar('A', t0 + TRABADA_MS), true, 'trabado más de 4 minutos: se reconecta');
paso('un número vinculado que quedó "conectando" más de 4 minutos se vuelve a conectar');

guardarSesion('A', { sock, estado: 'activo', qrDataUrl: null });
assert.equal(hayQueReconectar('A', t0 + 10 * TRABADA_MS), false, 'conectado: no se toca');
guardarSesion('A', { sock, estado: 'conectando', qrDataUrl: null });
assert.equal(hayQueReconectar('A', t0 + 10 * TRABADA_MS), false, 'el tiempo se cuenta de nuevo desde que volvió a "conectando"');
paso('al conectarse, el contador vuelve a cero');

vincular('B');
guardarSesion('B', { sock, estado: 'conectando', qrDataUrl: 'data:image/png;base64,xx' });
assert.equal(hayQueReconectar('B', t0), false);
assert.equal(hayQueReconectar('B', t0 + 10 * TRABADA_MS), false, 'mostrando un QR (alguien lo está vinculando): no se toca');
guardarSesion('C', { sock, estado: 'conectando', qrDataUrl: null });
assert.equal(hayQueReconectar('C', t0 + 10 * TRABADA_MS), false, 'sin sesión guardada en disco (nunca se vinculó): no se toca');
borrarSesion('A');
assert.equal(hayQueReconectar('A', t0), true, 'vinculado y sin sesión (se cayó): se reconecta');
paso('no toca los que muestran un QR ni los que nunca se vincularon; reconecta los caídos');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${ok} pasos OK`);
process.exit(0);
