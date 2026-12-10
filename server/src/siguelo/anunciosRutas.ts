import { Router, type Request, type Response } from 'express';
import { requiereRol } from '../middleware/autenticacion.js';
import { db } from './db.js';
import { accesoDe, veLinea } from './usuarios/accesos.js';
import { FRASES_COMUNES, frasesDe, frasesParaDetectar, limpiarFrases, olvidarFrases, reporteAnuncios, revisarChatsAnteriores } from './anuncios.js';

// Reportes → Anuncios: cuántos clientes llegaron por anuncios a cada número, y tus frases del anuncio.
export const anunciosRouter = Router();
const soloAdmin = requiereRol('supervisor', 'dueno');
const DIA = 86_400_000;

async function quien(req: Request, res: Response) {
  const yo = await accesoDe(req.usuarioAutenticado!.id);
  if (!yo?.activo) { res.status(403).json({ error: 'No tienes acceso.' }); return null; }
  return yo;
}

export async function manejarReporte(req: Request, res: Response) {
  const yo = await quien(req, res);
  if (!yo) return;
  const q = { ...req.query, ...(req.body || {}) } as Record<string, unknown>;
  const h = Date.parse(String(q.hasta ?? ''));
  const hasta = Number.isNaN(h) ? new Date() : new Date(h + (/^\d{4}-\d{2}-\d{2}$/.test(String(q.hasta)) ? DIA - 1 : 0));
  const d = Date.parse(String(q.desde ?? ''));
  const desde = Number.isNaN(d) ? new Date(hasta.getTime() - 30 * DIA) : new Date(d);
  const { data: lineas } = await db.from('lineas_whatsapp').select('id, nombre').eq('empresa_id', yo.empresa_id).order('nombre');
  const suyas = (lineas || []).filter((l) => veLinea(yo, l.id));
  try {
    const reporte = await reporteAnuncios(yo.empresa_id, suyas, desde.toISOString(), hasta.toISOString());
    res.json({ desde: desde.toISOString(), hasta: hasta.toISOString(), frases: await frasesDe(yo.empresa_id), comunes: FRASES_COMUNES.map((f) => f.texto), ...reporte });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
}

export async function manejarFrases(req: Request, res: Response) {
  const yo = await quien(req, res);
  if (!yo) return;
  const frases = limpiarFrases(req.body?.frases);
  const { error } = await db.from('siguelo_anuncio_ajustes').upsert({ empresa_id: yo.empresa_id, frases, actualizado_en: new Date().toISOString() }, { onConflict: 'empresa_id' });
  if (error) return res.status(500).json({ error: /does not exist|relation/i.test(error.message) ? 'Falta pegar la sección 57 del SQL en Supabase.' : error.message });
  olvidarFrases();
  // Los chats de los últimos 90 días que empezaron con una de estas frases también cuentan.
  const anteriores = await revisarChatsAnteriores(yo.empresa_id, await frasesParaDetectar(yo.empresa_id)).catch((err) => { console.error('Anuncios: no se pudieron revisar los chats anteriores:', (err as Error).message); return 0; });
  res.json({ frases, anteriores });
}

anunciosRouter.get('/siguelo/anuncios', soloAdmin, manejarReporte);
anunciosRouter.post('/siguelo/anuncios/frases', soloAdmin, manejarFrases);
