import { db } from '../db.js';
import { normalizarTexto } from '../textos.js';
import { falla, texto, type Ctx, type Herramienta } from './comun.js';

// Respuestas rápidas (ver, crear y editar; borrar se hace en el CRM) y reglas del bot (ver, prender y apagar).

const corto = (t: string | null | undefined, n = 200) => {
  const s = String(t ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

async function negociosDe(ctx: Ctx) {
  const { data } = await db.from('siguelo_negocios').select('id, nombre').eq('empresa_id', ctx.usuario.empresa_id).order('creado_en');
  return data || [];
}

function idsNegocios(nombres: unknown, negocios: { id: string; nombre: string }[]): string[] {
  const lista = Array.isArray(nombres) ? nombres.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
  return lista.map((x) => {
    const n = normalizarTexto(x);
    const una = negocios.filter((g) => g.id === x || normalizarTexto(g.nombre) === n);
    const parecidas = una.length ? una : negocios.filter((g) => normalizarTexto(g.nombre).includes(n));
    if (parecidas.length !== 1) falla(`${parecidas.length ? 'Hay varios negocios parecidos a' : 'No encuentro el negocio'} "${x}". Los negocios: ${negocios.map((g) => g.nombre).join(', ')}.`);
    return parecidas[0].id;
  });
}

async function cuandoDe(ctx: Ctx, tipo: 'respuesta' | 'bot'): Promise<Map<string, string>> {
  const { data, error } = await db.from('siguelo_cuando_ia').select('item_id, cuando').eq('empresa_id', ctx.usuario.empresa_id).eq('tipo', tipo);
  if (error) return new Map();
  return new Map((data || []).map((x) => [x.item_id, x.cuando] as const));
}

export const HERRAMIENTAS_RESPUESTAS: Herramienta[] = [
  {
    name: 'ver_respuestas_rapidas',
    title: 'Ver las respuestas rápidas',
    description: 'Las respuestas rápidas: título, atajo, tipo (texto, imagen, PDF, audio), el texto, para qué negocios son y "cuándo la usa la IA" (si está vacío, la IA la elige sola si sirve).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx) => {
      const [{ data }, { data: asignadas }, negocios, cuando] = await Promise.all([
        db.from('respuestas_rapidas').select('*').eq('empresa_id', ctx.usuario.empresa_id).order('titulo'),
        db.from('siguelo_respuesta_negocio').select('respuesta_id, negocio_id'),
        negociosDe(ctx),
        cuandoDe(ctx, 'respuesta'),
      ]);
      const nombre = new Map(negocios.map((g) => [g.id, g.nombre] as const));
      return {
        respuestas: (data || []).map((r) => {
          const de = (asignadas || []).filter((x) => x.respuesta_id === r.id).map((x) => nombre.get(x.negocio_id)).filter(Boolean);
          const partes = Array.isArray(r.partes) ? r.partes.length : 0;
          return {
            id: r.id,
            titulo: r.titulo,
            atajo: r.atajo || null,
            tipo: r.tipo,
            texto: corto(r.contenido, 400),
            ...(partes ? { mensajes_que_siguen: partes } : {}),
            negocios: de.length ? de : 'todos',
            cuando_la_usa_la_ia: cuando.get(r.id)?.trim() || '',
          };
        }),
      };
    },
  },
  {
    name: 'guardar_respuesta_rapida',
    title: 'Crear o editar una respuesta rápida',
    description:
      'Crea una respuesta rápida, o cambia una (con su "id" de ver_respuestas_rapidas: solo lo que mandes cambia). Puede llevar una imagen o un PDF (link https). "negocios": para qué sucursales es (vacío = todas). "cuando": en qué caso la manda la IA (por ejemplo "cuando pregunte por los horarios de ajedrez"). Muéstrale al usuario lo que vas a guardar antes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Para editar una que ya existe.' },
        titulo: { type: 'string' },
        texto: { type: 'string', description: 'El texto (o la leyenda de la imagen / PDF).' },
        atajo: { type: 'string', description: 'Opcional: para escribir /atajo en el chat.' },
        imagen_url: { type: 'string' },
        pdf_url: { type: 'string' },
        negocios: { type: 'array', items: { type: 'string' }, description: 'Nombres de los negocios (sucursales). [] = todos.' },
        cuando: { type: 'string', description: 'Cuándo la manda la IA. "" = la elige sola si sirve.' },
      },
    },
    ejecutar: async (ctx, a) => {
      const empresa = ctx.usuario.empresa_id;
      const id = texto(a.id);
      const { data: actual } = id ? await db.from('respuestas_rapidas').select('*').eq('id', id).eq('empresa_id', empresa).maybeSingle() : { data: null };
      if (id && !actual) falla('No encuentro esa respuesta rápida (usa ver_respuestas_rapidas).');
      const img = texto(a.imagen_url);
      const pdf = texto(a.pdf_url);
      if (img && pdf) falla('Una imagen o un PDF, no los dos.');
      for (const u of [img, pdf]) if (u && !/^https:\/\//.test(u)) falla('El link tiene que empezar con https://');
      const cambios: Record<string, unknown> = {};
      if (typeof a.titulo === 'string') cambios.titulo = texto(a.titulo).slice(0, 120);
      if (typeof a.texto === 'string') cambios.contenido = String(a.texto).trim().slice(0, 4000);
      if (typeof a.atajo === 'string') cambios.atajo = texto(a.atajo).replace(/^\//, '').slice(0, 40) || null;
      if (img) Object.assign(cambios, { tipo: 'imagen', media_url: img });
      if (pdf) Object.assign(cambios, { tipo: 'pdf', media_url: pdf });
      let respuestaId = id;
      if (!actual) {
        if (!cambios.titulo || !(cambios.contenido || img || pdf)) falla('Para crearla hacen falta "titulo" y "texto".');
        const { data, error } = await db
          .from('respuestas_rapidas')
          .insert({ empresa_id: empresa, titulo: String(cambios.titulo), contenido: String(cambios.contenido ?? ''), atajo: (cambios.atajo as string | null) ?? null, tipo: (cambios.tipo as 'texto' | 'imagen' | 'pdf') ?? 'texto', media_url: (cambios.media_url as string) ?? null })
          .select('id')
          .single();
        if (error || !data) return falla(`No se pudo crear: ${error?.message ?? ''}`);
        respuestaId = data.id;
      } else if (Object.keys(cambios).length) {
        const { error } = await db.from('respuestas_rapidas').update(cambios as { titulo?: string }).eq('id', id);
        if (error) falla(`No se pudo guardar: ${error.message}`);
      }
      if (Array.isArray(a.negocios)) {
        const ids = idsNegocios(a.negocios, await negociosDe(ctx));
        await db.from('siguelo_respuesta_negocio').delete().eq('respuesta_id', respuestaId);
        if (ids.length) {
          const { error } = await db.from('siguelo_respuesta_negocio').insert(ids.map((negocio_id) => ({ respuesta_id: respuestaId, negocio_id })));
          if (error) falla(`Se guardó, pero no los negocios: ${error.message}`);
        }
      }
      if (typeof a.cuando === 'string') {
        const { error } = await db.from('siguelo_cuando_ia').upsert({ empresa_id: empresa, tipo: 'respuesta', item_id: respuestaId, cuando: String(a.cuando).trim().slice(0, 500), actualizado_en: new Date().toISOString() }, { onConflict: 'tipo,item_id' });
        if (error) falla(`Se guardó, pero no el "cuándo": ${error.message}`);
      }
      return { ok: true, id: respuestaId, accion: actual ? 'editada' : 'creada' };
    },
  },
  {
    name: 'ver_bot',
    title: 'Ver las reglas y flujos del bot',
    description: 'Las reglas y flujos del bot: palabra clave, si están activos, en qué negocios y cuándo los activa la IA.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx) => {
      const [{ data }, { data: asignadas }, negocios, cuando] = await Promise.all([
        db.from('respuestas_automaticas').select('*').eq('empresa_id', ctx.usuario.empresa_id),
        db.from('siguelo_bot_negocio').select('regla_id, negocio_id'),
        negociosDe(ctx),
        cuandoDe(ctx, 'bot'),
      ]);
      const nombre = new Map(negocios.map((g) => [g.id, g.nombre] as const));
      return {
        reglas: ((data || []) as unknown as { id: string; nombre: string | null; palabra_clave: string; palabras_clave?: string[]; activo: boolean; tipo: string; disparador?: string }[]).map((r) => {
          const de = (asignadas || []).filter((x) => x.regla_id === r.id).map((x) => nombre.get(x.negocio_id)).filter(Boolean);
          return {
            id: r.id,
            nombre: r.nombre || r.palabra_clave,
            tipo: r.tipo === 'flujo' ? 'flujo' : 'regla',
            palabras: r.palabras_clave?.length ? r.palabras_clave : [r.palabra_clave],
            se_activa: r.disparador ?? 'palabra_clave',
            activa: r.activo,
            negocios: de.length ? de : 'todos',
            la_ia_la_activa_cuando: cuando.get(r.id)?.trim() || '',
          };
        }),
      };
    },
  },
  {
    name: 'cambiar_bot',
    title: 'Prender o apagar una regla del bot',
    description: 'Prende o apaga una regla o flujo del bot (el id de ver_bot), o cambia "cuándo la activa la IA". Para cambiar sus mensajes o pasos, hazlo en el CRM (Automatizar → Bot).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, activa: { type: 'boolean' }, cuando: { type: 'string', description: 'Cuándo la activa la IA. "" = solo por la palabra clave.' } },
      required: ['id'],
    },
    ejecutar: async (ctx, a) => {
      const { data: r } = await db.from('respuestas_automaticas').select('id, nombre, palabra_clave').eq('id', texto(a.id)).eq('empresa_id', ctx.usuario.empresa_id).maybeSingle();
      if (!r) falla('No encuentro esa regla (usa ver_bot).');
      if (typeof a.activa !== 'boolean' && typeof a.cuando !== 'string') falla('Di "activa" (true o false) o "cuando".');
      if (typeof a.activa === 'boolean') {
        const { error } = await db.from('respuestas_automaticas').update({ activo: a.activa }).eq('id', r!.id);
        if (error) falla(`No se pudo: ${error.message}`);
      }
      if (typeof a.cuando === 'string') {
        const { error } = await db.from('siguelo_cuando_ia').upsert({ empresa_id: ctx.usuario.empresa_id, tipo: 'bot', item_id: r!.id, cuando: String(a.cuando).trim().slice(0, 500), actualizado_en: new Date().toISOString() }, { onConflict: 'tipo,item_id' });
        if (error) falla(`No se pudo guardar el "cuándo": ${error.message}`);
      }
      return { ok: true, regla: r!.nombre || r!.palabra_clave, ...(typeof a.activa === 'boolean' ? { activa: a.activa } : {}) };
    },
  },
];
