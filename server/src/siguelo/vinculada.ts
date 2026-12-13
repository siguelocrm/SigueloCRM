import fs from 'node:fs';
import path from 'node:path';
import { carpetaAuth } from '../whatsapp/sesiones.js';

// ¿La sesión guardada en disco ya está vinculada a una cuenta de WhatsApp? (la usan el vigía y "¿Por qué no responde?")
export function estaVinculada(lineaId: string): boolean {
  // creds.json.bak es el respaldo que guarda auth-state.ts si creds.json se rompe.
  for (const archivo of ['creds.json', 'creds.json.bak']) {
    try {
      const creds = JSON.parse(fs.readFileSync(path.join(carpetaAuth(lineaId), archivo), 'utf-8'));
      if (creds?.me?.id) return true;
    } catch {
      // sigue con el respaldo
    }
  }
  return false;
}
