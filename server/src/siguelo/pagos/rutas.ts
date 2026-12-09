import { Router, type Request, type Response } from 'express';

type Manejador = (req: Request, res: Response) => Promise<unknown>;
import { requiereRol } from '../../middleware/autenticacion.js';
import { accesoDe, veLinea } from '../usuarios/accesos.js';
import { candidatosInscritos, leerInscritos } from './revisar.js';

// "Revisar inscritos" (Inscripciones): a quiénes revisar de un curso, y la IA leyendo sus chats por tandas.
export const inscritosRouter = Router();
const soloAdmin = requiereRol('supervisor', 'dueno');

const fechaDesde = (v: unknown) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? new Date(Date.now() - 30 * 86_400_000).toISOString() : new Date(t).toISOString();
};

export const manejarCandidatos: Manejador = async (req, res) => {
  const yo = await accesoDe(req.usuarioAutenticado!.id);
  if (!yo) return res.status(403).json({ error: 'No tienes acceso.' });
  try {
    const r = await candidatosInscritos(yo.empresa_id, String(req.body?.curso_id ?? ''), fechaDesde(req.body?.desde), (l) => veLinea(yo, l));
    if (!r) return res.status(404).json({ error: 'No encontré ese curso.' });
    res.json({ ok: true, ...r });
  } catch (err) {
    res.status(500).json({ error: `No se pudo revisar: ${(err as Error).message}` });
  }
};

export const manejarLeerInscritos: Manejador = async (req, res) => {
  const yo = await accesoDe(req.usuarioAutenticado!.id);
  if (!yo) return res.status(403).json({ error: 'No tienes acceso.' });
  const ids = Array.isArray(req.body?.conversaciones) ? req.body.conversaciones.filter((x: unknown): x is string => typeof x === 'string') : [];
  try {
    const r = await leerInscritos(yo.empresa_id, String(req.body?.curso_id ?? ''), ids, fechaDesde(req.body?.desde));
    if (!r.ok) return res.status(400).json({ error: r.mensaje });
    res.json(r);
  } catch (err) {
    res.status(500).json({ error: `No se pudieron leer los chats: ${(err as Error).message}` });
  }
};

inscritosRouter.post('/siguelo/inscritos/candidatos', soloAdmin, manejarCandidatos);
inscritosRouter.post('/siguelo/inscritos/leer', soloAdmin, manejarLeerInscritos);
