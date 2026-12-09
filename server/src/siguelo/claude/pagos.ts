import { db } from '../db.js';
import { normalizarTexto } from '../textos.js';
import { veLinea } from '../usuarios/accesos.js';
import { manejarCandidatos, manejarLeerInscritos } from '../pagos/rutas.js';
import { limitesRevisar } from '../pagos/revisar.js';
import type { CursoRow, EstadoPago } from '../tipos.js';
import { falla, lineasQueVe, llamar, texto, type Ctx, type Herramienta } from './comun.js';

// Pagos e inscripciones desde Claude: comprobantes por revisar (confirmar o rechazar, igual que la pantalla de
// Pagos: el servidor lo hace en la próxima vuelta), cursos, inscritos y "Revisar inscritos".

const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');
const fecha = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : null);
// Cuántos chats lee la IA en una llamada de revisar_inscritos (3 tandas de la pantalla).
export const MAX_LEER_POR_LLAMADA = limitesRevisar.porPedido * 3;

const POR_ATENDER: EstadoPago[] = ['revisar', 'leyendo', 'datos', 'reservado'];
const ESTADOS: Record<string, string> = {
  leyendo: 'la IA lo está leyendo',
  revisar: 'para revisar (lo tienes que confirmar o rechazar)',
  rechazado: 'rechazado',
  datos: 'confirmado, esperando sus datos',
  reservado: 'reserva hecha en tu sistema del club, falta que la confirmes allá',
  inscrito: 'inscrito',
};

async function cursosDe(ctx: Ctx): Promise<CursoRow[]> {
  const { data } = await db.from('siguelo_cursos').select('*').eq('empresa_id', ctx.usuario.empresa_id).order('nombre');
  return (data || []) as CursoRow[];
}

function cursoDe(cursos: CursoRow[], q: unknown): CursoRow {
  const t = texto(q);
  const n = normalizarTexto(t);
  const exactas = cursos.filter((k) => k.id === t || normalizarTexto(k.nombre) === n);
  const parecidas = exactas.length ? exactas : cursos.filter((k) => normalizarTexto(k.nombre).includes(n));
  if (parecidas.length === 1) return parecidas[0];
  return falla(`${parecidas.length ? `Hay varios cursos parecidos a "${t}"` : `No encuentro el curso "${t}"`}. Los cursos: ${cursos.map((k) => k.nombre).join(', ') || '(ninguno)'}.`);
}

export const HERRAMIENTAS_PAGOS: Herramienta[] = [
  {
    name: 'ver_cursos',
    title: 'Ver los cursos con inscripción',
    description: 'Los cursos con inscripción por QR: precio, si están activos, si son del sistema del club o del aula virtual.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx) => ({
      cursos: (await cursosDe(ctx)).map((k) => ({ nombre: k.nombre, precio: `${k.moneda} ${k.precio}`, activo: k.activo, del_club: !!k.club, del_aula: !!k.aula, tiene_qr: !!k.qr_url, tiene_link_de_grupo: !!k.link_grupo })),
    }),
  },
  {
    name: 'ver_pagos',
    title: 'Ver los comprobantes de pago',
    description: 'Los comprobantes que mandaron los clientes. Por defecto, los que necesitan algo (para revisar, esperando datos, reserva por confirmar); con "todos", también los inscritos y rechazados. Dice lo que leyó la IA (monto, transacción) y el motivo si quedó para revisar.',
    inputSchema: {
      type: 'object',
      properties: {
        cuales: { type: 'string', enum: ['por_atender', 'todos', 'inscritos', 'rechazados'], description: 'Por defecto por_atender.' },
        curso: { type: 'string', description: 'Opcional: solo los de este curso.' },
        limite: { type: 'number', description: 'Cuántos (por defecto 30, máximo 100).' },
      },
    },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const cursos = await cursosDe(ctx);
      const curso = texto(a.curso) ? cursoDe(cursos, a.curso) : null;
      const n = Math.min(100, Math.max(1, Math.round(Number(a.limite) || 30)));
      let q = db.from('siguelo_pagos').select('*').eq('empresa_id', ctx.usuario.empresa_id).neq('estado', 'no_es');
      const cuales = texto(a.cuales) || 'por_atender';
      if (cuales === 'por_atender') q = q.in('estado', POR_ATENDER);
      else if (cuales === 'inscritos') q = q.eq('estado', 'inscrito');
      else if (cuales === 'rechazados') q = q.eq('estado', 'rechazado');
      if (curso) q = q.eq('curso_id', curso.id);
      const [{ data }, lineas] = await Promise.all([q.order('creado_en', { ascending: false }).limit(n * 2), lineasQueVe(ctx)]);
      const filas = (data || []).filter((p) => !p.linea_id || veLinea(ctx.yo, p.linea_id)).slice(0, n);
      const ids = [...new Set(filas.map((p) => p.contacto_id).filter((x): x is string => !!x))];
      const { data: contactos } = ids.length ? await db.from('contactos').select('id, nombre').in('id', ids) : { data: [] };
      const nombre = new Map((contactos || []).map((c) => [c.id, c.nombre] as const));
      return {
        total: filas.length,
        pagos: filas.map((p) => ({
          id: p.id,
          cliente: (p.contacto_id && nombre.get(p.contacto_id)) || `+${digitos(p.telefono.split('@')[0])}`,
          telefono: `+${digitos(p.telefono.split('@')[0])}`,
          numero: lineas.find((l) => l.id === p.linea_id)?.nombre ?? null,
          curso: cursos.find((k) => k.id === p.curso_id)?.nombre ?? '(sin curso: elígelo al confirmar)',
          estado: ESTADOS[p.estado] ?? p.estado,
          monto: p.monto,
          transaccion: p.transaccion,
          motivo: p.motivo,
          datos: p.datos && Object.keys(p.datos).length ? p.datos : undefined,
          llego: fecha(p.creado_en),
        })),
      };
    },
  },
  {
    name: 'revisar_pago',
    title: 'Confirmar o rechazar un comprobante',
    description:
      'Confirma o rechaza un comprobante (el id de ver_pagos), igual que el botón de la pantalla de Pagos: al confirmar se le avisa al cliente y sigue solo (le pide sus datos, lo inscribe, le manda el link); al rechazar se le dice el motivo. Solo cuando el usuario lo pida. Si el pago no tiene curso, di de cuál curso es.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        accion: { type: 'string', enum: ['confirmar', 'rechazar'] },
        curso: { type: 'string', description: 'De qué curso es (si el pago no lo tiene o hay que cambiarlo).' },
        motivo: { type: 'string', description: 'Al rechazar: por qué (se lo decimos al cliente). Por ejemplo "el pago no llegó a nuestra cuenta".' },
      },
      required: ['id', 'accion'],
    },
    ejecutar: async (ctx, a) => {
      const accion = texto(a.accion);
      if (accion !== 'confirmar' && accion !== 'rechazar') falla('accion tiene que ser "confirmar" o "rechazar".');
      const { data: p } = await db.from('siguelo_pagos').select('*').eq('id', texto(a.id)).eq('empresa_id', ctx.usuario.empresa_id).maybeSingle();
      if (!p || (p.linea_id && !veLinea(ctx.yo, p.linea_id))) falla('No encuentro ese pago (usa ver_pagos).');
      if (p!.estado === 'inscrito') falla('Ese pago ya está inscrito: no hay nada que hacer.');
      if (accion === 'rechazar' && p!.estado === 'datos') falla('Ese pago ya está confirmado (esperando sus datos): no se puede rechazar.');
      const cursos = await cursosDe(ctx);
      const curso = texto(a.curso) ? cursoDe(cursos, a.curso).id : p!.curso_id;
      if (accion === 'confirmar' && !curso) falla('Di de qué curso es el pago ("curso").');
      const motivo = accion === 'rechazar' ? texto(a.motivo) || 'no pudimos validar los datos del pago' : p!.motivo;
      const { error } = await db.from('siguelo_pagos').update({ accion: accion as 'confirmar' | 'rechazar', curso_id: curso, motivo, actualizado_en: new Date().toISOString() }).eq('id', p!.id);
      if (error) falla(`No se pudo: ${error.message}`);
      return { ok: true, nota: accion === 'confirmar' ? 'Listo: el CRM lo confirma en unos segundos y le avisa al cliente.' : `Listo: el CRM le avisa al cliente que se rechazó (${motivo}).` };
    },
  },
  {
    name: 'ver_inscritos',
    title: 'Ver los inscritos',
    description: 'Cuántos se inscribieron (pagos confirmados) y cuánto entró, por curso, desde una fecha (por defecto, desde el día 1 de este mes). Con "curso", también la lista: nombre, el teléfono de WhatsApp desde el que pagó (normalmente el del papá o la mamá) y los datos que mandó.',
    inputSchema: {
      type: 'object',
      properties: { desde: { type: 'string', description: 'Fecha (por ejemplo 2026-12-01).' }, curso: { type: 'string', description: 'Opcional: la lista de un curso.' } },
    },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const hoy = new Date();
      const t = Date.parse(texto(a.desde));
      const desde = Number.isNaN(t) ? new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1)).toISOString() : new Date(t).toISOString();
      const cursos = await cursosDe(ctx);
      const curso = texto(a.curso) ? cursoDe(cursos, a.curso) : null;
      let q = db.from('siguelo_pagos').select('id, curso_id, monto, contacto_id, telefono, linea_id, datos, estado, creado_en').eq('empresa_id', ctx.usuario.empresa_id).in('estado', ['datos', 'reservado', 'inscrito']).gte('creado_en', desde);
      if (curso) q = q.eq('curso_id', curso.id);
      const { data } = await q.order('creado_en', { ascending: false }).limit(2000);
      const filas = (data || []).filter((p) => !p.linea_id || veLinea(ctx.yo, p.linea_id));
      const porCurso = cursos
        .map((k) => {
          const de = filas.filter((p) => p.curso_id === k.id);
          return { curso: k.nombre, inscritos: de.filter((p) => p.estado === 'inscrito').length, sin_terminar: de.filter((p) => p.estado !== 'inscrito').length, monto: `${k.moneda} ${de.reduce((s, p) => s + Number(p.monto || 0), 0)}` };
        })
        .filter((x) => x.inscritos + x.sin_terminar > 0);
      let lista: unknown;
      if (curso) {
        const ids = [...new Set(filas.map((p) => p.contacto_id).filter((x): x is string => !!x))];
        const { data: contactos } = ids.length ? await db.from('contactos').select('id, nombre').in('id', ids) : { data: [] };
        const nombre = new Map((contactos || []).map((c) => [c.id, c.nombre] as const));
        lista = filas.map((p) => ({ cliente: (p.contacto_id && nombre.get(p.contacto_id)) || `+${digitos(p.telefono.split('@')[0])}`, telefono: `+${digitos(p.telefono.split('@')[0])}`, estado: ESTADOS[p.estado] ?? p.estado, monto: p.monto, datos: p.datos, fecha: fecha(p.creado_en) }));
      }
      return { desde: desde.slice(0, 10), por_curso: porCurso, ...(lista ? { lista } : {}) };
    },
  },
  {
    name: 'revisar_inscritos',
    title: 'Revisar quién dijo que se inscribió',
    description: `Lo de Inscripciones → Revisar inscritos: de un curso, junta los pagos y los chats donde el cliente mandó una foto o habló de pagar o inscribirse, y la IA del CRM lee esos chats para decir si dijo que se inscribió, el nombre del alumno, el nivel y el horario. Lee hasta ${MAX_LEER_POR_LLAMADA} chats por llamada: si "faltan_leer" es más que 0, vuelve a llamarla con "saltar" igual a "siguiente". Usa consultas a la IA del CRM.`,
    inputSchema: {
      type: 'object',
      properties: {
        curso: { type: 'string' },
        desde: { type: 'string', description: 'Desde qué fecha mirar (por defecto, los últimos 30 días).' },
        saltar: { type: 'number', description: 'Cuántos chats ya se leyeron (el "siguiente" de la llamada anterior).' },
      },
      required: ['curso'],
    },
    ejecutar: async (ctx, a) => {
      const curso = cursoDe(await cursosDe(ctx), a.curso);
      const r = await llamar(manejarCandidatos, ctx, { curso_id: curso.id, desde: texto(a.desde) || undefined });
      const candidatos = (r.candidatos || []) as { clave: string; conversacion_id: string | null; telefono: string; nombre: string | null; linea: string | null; pago: { estado: string; monto: number | null; alumno: string | null; plan: string | null; horario: string | null } | null; en_aula: unknown }[];
      const conChat = candidatos.filter((c) => c.conversacion_id);
      const saltar = Math.max(0, Math.round(Number(a.saltar) || 0));
      const ahora = conChat.slice(saltar, saltar + MAX_LEER_POR_LLAMADA);
      const lecturas: Record<string, { dijo: boolean; alumno: string; nivel: string; horario: string; nota: string }> = {};
      for (let i = 0; i < ahora.length; i += limitesRevisar.porPedido) {
        const tanda = ahora.slice(i, i + limitesRevisar.porPedido).map((c) => c.conversacion_id!);
        const l = await llamar(manejarLeerInscritos, ctx, { curso_id: curso.id, conversaciones: tanda, desde: texto(a.desde) || undefined });
        Object.assign(lecturas, l.lecturas || {});
      }
      const leidos = ahora.map((c) => {
        const l = lecturas[c.conversacion_id!];
        return {
          cliente: c.nombre || `+${digitos(c.telefono)}`,
          telefono: `+${digitos(c.telefono)}`,
          numero: c.linea,
          pago: c.pago ? `${ESTADOS[c.pago.estado] ?? c.pago.estado}${c.pago.monto ? ` (${c.pago.monto})` : ''}` : 'no hay pago',
          dijo_que_se_inscribio: l?.dijo ?? null,
          alumno: l?.alumno || c.pago?.alumno || null,
          nivel: l?.nivel || c.pago?.plan || null,
          horario: l?.horario || c.pago?.horario || null,
          nota: l?.nota || null,
        };
      });
      const sinChat = saltar === 0 ? candidatos.filter((c) => !c.conversacion_id).map((c) => ({ cliente: c.nombre || `+${digitos(c.telefono)}`, pago: c.pago ? ESTADOS[c.pago.estado] ?? c.pago.estado : null, alumno: c.pago?.alumno ?? null, nivel: c.pago?.plan ?? null, horario: c.pago?.horario ?? null })) : undefined;
      const faltan = Math.max(0, conChat.length - saltar - ahora.length);
      return {
        curso: curso.nombre,
        chats_a_revisar: conChat.length,
        leidos_en_esta_llamada: leidos.length,
        faltan_leer: faltan,
        ...(faltan ? { siguiente: saltar + ahora.length } : {}),
        chats: leidos,
        ...(sinChat?.length ? { pagos_sin_chat: sinChat } : {}),
      };
    },
  },
];
