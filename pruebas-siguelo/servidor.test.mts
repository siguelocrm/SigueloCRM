// Los scripts del servidor propio: que no tengan errores de sintaxis y que «publicar»
// respete la base de datos propia (supabase-propio.env) al instalar cada versión nueva.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raiz = new URL('..', import.meta.url).pathname;
let ok = 0;
const t = (n: string, fn: () => void) => { fn(); ok++; console.log('✓', n); };

for (const s of ['scripts/preparar-servidor.sh', 'scripts/base-propia.sh']) {
  t(`${s} sin errores de sintaxis`, () => execFileSync('bash', ['-n', path.join(raiz, s)]));
}

// El comando «publicar» que instala preparar-servidor.sh, con pm2 y curl de mentira.
const texto = fs.readFileSync(path.join(raiz, 'scripts/preparar-servidor.sh'), 'utf8');
const publicar = texto.split("cat > /usr/local/bin/publicar <<'EOF'\n")[1].split('\nEOF\n')[0];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publicar-'));
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
for (const p of ['pm2', 'curl']) fs.writeFileSync(path.join(bin, p), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(dir, 'publicar'), publicar, { mode: 0o755 });
const casa = path.join(dir, 'casa');
fs.mkdirSync(path.join(casa, 'app', 'releases'), { recursive: true });
const paquete = path.join(dir, 'pkg');
fs.mkdirSync(paquete);
fs.writeFileSync(path.join(paquete, '.env'), 'SUPABASE_URL=https://viejo.supabase.co\nSUPABASE_SERVICE_KEY=vieja\n');
execFileSync('tar', ['-czf', path.join(dir, 'p.tgz'), '-C', paquete, '.']);
const correr = () =>
  execFileSync('bash', [path.join(dir, 'publicar')], { input: fs.readFileSync(path.join(dir, 'p.tgz')), env: { ...process.env, HOME: casa, PATH: `${bin}:${process.env.PATH}` } });
const envActual = () => fs.readFileSync(path.join(casa, 'app', 'current', '.env'), 'utf8');

t('sin base propia, el CRM sigue con supabase.com', () => {
  correr();
  const e = envActual();
  assert.match(e, /^SUPABASE_URL=https:\/\/viejo\.supabase\.co$/m);
  assert.match(e, /^PORT=3001$/m);
});

t('con base propia, cada versión nueva usa la base propia', () => {
  fs.writeFileSync(path.join(casa, 'app', 'supabase-propio.env'), 'SUPABASE_URL=https://api.clubinfinitychess.com\nSUPABASE_SERVICE_KEY=nueva\n');
  correr();
  const e = envActual();
  assert.match(e, /^SUPABASE_URL=https:\/\/api\.clubinfinitychess\.com$/m);
  assert.match(e, /^SUPABASE_SERVICE_KEY=nueva$/m);
  assert.doesNotMatch(e, /viejo|vieja/);
  assert.match(e, /^AUTH_DIR=/m);
  assert.equal(fs.statSync(path.join(casa, 'app', 'current', '.env')).mode & 0o777, 0o600);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${ok} pruebas del servidor OK`);
