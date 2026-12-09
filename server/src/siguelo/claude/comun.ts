import type { Request, Response } from 'express';
import { db } from '../db.js';
import { normalizarTexto } from '../textos.js';
import { veLinea, type Acceso } from '../usuarios/accesos.js';
import type { Manejador } from '../masivos/rutas.js';
import type { UsuarioAutenticado } from '../../middleware/autenticacion.js';

// Lo que comparten las herramientas de Claude (mcp.ts y las demás de esta carpeta).

export type Ctx = { usuario: UsuarioAutenticado; yo: Acceso };
export type Args = Record<string, unknown>;
export type Herramienta = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  ejecutar: (ctx: Ctx, a: Args) => Promise<unknown>;
};

export class ErrorParaClaude extends Error {}
export const falla = (mensaje: string): never => {
  throw new ErrorParaClaude(mensaje);
};

// Llama a una acción de la página como si la hubiera pedido el usuario de la clave.
export async function llamar(m: Manejador, ctx: Ctx, body: unknown, params: Record<string, string> = {}): Promise<Record<string, any>> {
  const res = {
    codigo: 200,
    cuerpo: {} as Record<string, any>,
    status(n: number) {
      this.codigo = n;
      return this;
    },
    json(x: Record<string, any>) {
      this.cuerpo = x ?? {};
      return this;
    },
  };
  await m({ body, params, headers: {}, usuarioAutenticado: ctx.usuario } as unknown as Request, res as unknown as Response);
  if (res.codigo >= 400) falla(String(res.cuerpo?.error || 'No se pudo hacer.'));
  return res.cuerpo;
}

export const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export const lista = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : typeof v === 'string' && v.trim() ? [v.trim()] : []);

// ---------- Buscar por nombre ----------

export async function lineasQueVe(ctx: Ctx) {
  const { data } = await db.from('lineas_whatsapp').select('id, nombre, numero, estado').eq('empresa_id', ctx.usuario.empresa_id).order('nombre');
  return (data || []).filter((l) => veLinea(ctx.yo, l.id));
}

// "Quillacollo", "+591 7111 1111", o el id.
export async function lineaDe(ctx: Ctx, numero: unknown): Promise<{ id: string; nombre: string }> {
  const lineas = await lineasQueVe(ctx);
  const q = texto(numero);
  if (!q) {
    if (lineas.length === 1) return lineas[0];
    falla(`Di desde qué número: ${lineas.map((l) => l.nombre).join(', ')}.`);
  }
  const dig = q.replace(/\D/g, '');
  const n = normalizarTexto(q);
  const exactas = lineas.filter((l) => l.id === q || normalizarTexto(l.nombre) === n || (dig.length >= 7 && String(l.numero || '').replace(/\D/g, '').endsWith(dig.slice(-8))));
  const parecidas = exactas.length ? exactas : lineas.filter((l) => normalizarTexto(l.nombre).includes(n));
  if (parecidas.length === 1) return parecidas[0];
  return falla(parecidas.length ? `Hay varios números parecidos a "${q}": ${parecidas.map((l) => l.nombre).join(', ')}. Di cuál.` : `No encuentro el número "${q}". Tus números: ${lineas.map((l) => l.nombre).join(', ')}.`);
}

// Nombres (o ids) de etapas o etiquetas → ids.
export function idsDe(nombres: string[], opciones: { id: string; nombre: string }[], que: string): string[] {
  return nombres.map((x) => {
    const n = normalizarTexto(x);
    const una = opciones.find((o) => o.id === x || normalizarTexto(o.nombre) === n) ?? (opciones.filter((o) => normalizarTexto(o.nombre).includes(n)).length === 1 ? opciones.find((o) => normalizarTexto(o.nombre).includes(n)) : undefined);
    return una?.id ?? falla(`No encuentro ${que} "${x}". Las que hay: ${opciones.map((o) => o.nombre).join(', ') || '(ninguna)'}.`);
  });
}


export const NUMERO = { type: 'string', description: 'El número del CRM: su nombre (por ejemplo "Quillacollo") o su teléfono.' };
