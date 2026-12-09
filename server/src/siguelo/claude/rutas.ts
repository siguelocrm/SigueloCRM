import { Router } from 'express';
import { requiereRol } from '../../middleware/autenticacion.js';
import { db } from '../db.js';
import { MAX_CLAVES, claveNueva, huellaDe } from './claves.js';
import { manejarMcp } from './mcp.js';

// Conectar el CRM con Claude: las claves (Mi empresa → Conectar con Claude) y la dirección /mcp que usa Claude.
export const claudeRouter = Router();
const soloAdmin = requiereRol('supervisor', 'dueno');

claudeRouter.get('/siguelo/claude/claves', soloAdmin, async (req, res) => {
  const { data, error } = await db
    .from('siguelo_claves_claude')
    .select('id, nombre, pista, creado_en, usado_en')
    .eq('usuario_id', req.usuarioAutenticado!.id)
    .eq('activa', true)
    .order('creado_en');
  if (error) return res.status(500).json({ error: 'Falta pegar la sección 55 de database/siguelo.sql en Supabase.' });
  res.json({ ok: true, claves: data || [] });
});

claudeRouter.post('/siguelo/claude/claves', soloAdmin, async (req, res) => {
  const u = req.usuarioAutenticado!;
  const { count, error: e } = await db.from('siguelo_claves_claude').select('id', { count: 'exact', head: true }).eq('usuario_id', u.id).eq('activa', true);
  if (e) return res.status(500).json({ error: 'Falta pegar la sección 55 de database/siguelo.sql en Supabase.' });
  if ((count ?? 0) >= MAX_CLAVES) return res.status(400).json({ error: `Ya tienes ${MAX_CLAVES} claves: borra una que no uses.` });
  const clave = claveNueva();
  const nombre = String(req.body?.nombre ?? '').trim().slice(0, 60) || 'Claude';
  const { error } = await db.from('siguelo_claves_claude').insert({ empresa_id: u.empresa_id, usuario_id: u.id, nombre, huella: huellaDe(clave), pista: clave.slice(-4) });
  if (error) return res.status(500).json({ error: `No se pudo crear: ${error.message}` });
  // La única vez que se ve la clave.
  res.json({ ok: true, clave });
});

// Desactivar una clave: Claude deja de poder usar el CRM con ella al momento.
claudeRouter.delete('/siguelo/claude/claves/:id', soloAdmin, async (req, res) => {
  const { error } = await db.from('siguelo_claves_claude').update({ activa: false }).eq('id', req.params.id).eq('usuario_id', req.usuarioAutenticado!.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// MCP por HTTP: Claude manda pedidos con POST. Sin sesiones ni avisos del servidor (GET no se usa).
claudeRouter.post('/mcp', manejarMcp);
claudeRouter.post('/mcp/:clave', manejarMcp);
claudeRouter.all(['/mcp', '/mcp/:clave'], (_req, res) => {
  res.set('Allow', 'POST').status(405).json({ error: 'Usa POST.' });
});
// Sin inicio de sesión con OAuth: la clave va en el encabezado. Sin esto, la página devolvería su HTML aquí.
claudeRouter.all('/.well-known/*', (_req, res) => {
  res.status(404).json({ error: 'No existe.' });
});
