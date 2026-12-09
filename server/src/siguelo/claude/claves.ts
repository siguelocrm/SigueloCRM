import { createHash, randomBytes } from 'node:crypto';
import { db } from '../db.js';
import { estaBloqueada } from '../agencia/bloqueo.js';
import type { UsuarioAutenticado } from '../../middleware/autenticacion.js';

// Claves para conectar el CRM con Claude. Se guarda solo la huella (sha256): la clave se ve una sola vez.

export const PREFIJO_CLAVE = 'sgl_';
export const huellaDe = (clave: string) => createHash('sha256').update(clave.trim()).digest('hex');
export const claveNueva = () => `${PREFIJO_CLAVE}${randomBytes(24).toString('base64url')}`;
export const MAX_CLAVES = 5;

// Quién es el dueño de la clave (con el usuario activo, dueño o gerente, y la cuenta sin pausa); si no, el motivo.
export async function usuarioDeClave(clave: string): Promise<{ ok: true; usuario: UsuarioAutenticado; claveId: string } | { ok: false; motivo: string }> {
  if (!clave.startsWith(PREFIJO_CLAVE) || clave.length < 20) return { ok: false, motivo: 'Falta la clave del CRM (créala en Mi empresa → Conectar con Claude).' };
  const { data: fila, error } = await db.from('siguelo_claves_claude').select('id, usuario_id, empresa_id, activa, usado_en').eq('huella', huellaDe(clave)).maybeSingle();
  if (error) return { ok: false, motivo: 'Falta pegar la sección 55 de database/siguelo.sql en Supabase.' };
  if (!fila || !fila.activa) return { ok: false, motivo: 'Esa clave no existe o la desactivaste. Crea otra en Mi empresa → Conectar con Claude.' };
  const { data: u } = await db.from('usuarios').select('id, empresa_id, rol, activo').eq('id', fila.usuario_id).maybeSingle();
  if (!u || u.empresa_id !== fila.empresa_id) return { ok: false, motivo: 'El usuario de esa clave ya no existe.' };
  if (u.activo === false) return { ok: false, motivo: 'El usuario de esa clave está desactivado.' };
  if (u.rol !== 'dueno' && u.rol !== 'supervisor') return { ok: false, motivo: 'Solo un dueño o gerente puede usar el CRM desde Claude.' };
  if (await estaBloqueada(u.empresa_id)) return { ok: false, motivo: 'Esta cuenta está en pausa o su plan venció.' };
  // La última vez que se usó (como mucho una vez cada 5 min, para no escribir en cada pedido).
  if (!fila.usado_en || Date.now() - new Date(fila.usado_en).getTime() > 5 * 60_000) {
    await db.from('siguelo_claves_claude').update({ usado_en: new Date().toISOString() }).eq('id', fila.id);
  }
  return { ok: true, usuario: { id: u.id, empresa_id: u.empresa_id, rol: u.rol } as UsuarioAutenticado, claveId: fila.id };
}

// Freno: como mucho 120 pedidos por minuto por clave.
const pedidos = new Map<string, number[]>();
export function dentroDelLimite(claveId: string, ahora = Date.now()): boolean {
  const lista = (pedidos.get(claveId) || []).filter((t) => ahora - t < 60_000);
  if (lista.length >= 120) {
    pedidos.set(claveId, lista);
    return false;
  }
  lista.push(ahora);
  pedidos.set(claveId, lista);
  return true;
}
