import { db } from '../db.js';
import { configDeEmpresa } from '../ia/config.js';
import { fechaDe } from '../horario.js';
import { reporteAnuncios } from '../anuncios.js';
import { lineaDe, lineasQueVe, NUMERO, texto, type Herramienta } from './comun.js';

// Números del negocio para Claude: chats nuevos, mensajes que salieron (seguimiento, IA, masivos), ventas y pagos.

const DIA = 86_400_000;

function rango(desdeTxt: string, hastaTxt: string): { desde: Date; hasta: Date } {
  const h = Date.parse(hastaTxt);
  const hasta = Number.isNaN(h) ? new Date() : new Date(h + (/^\d{4}-\d{2}-\d{2}$/.test(hastaTxt) ? DIA - 1 : 0));
  const d = Date.parse(desdeTxt);
  const desde = Number.isNaN(d) ? new Date(hasta.getTime() - 7 * DIA) : new Date(d);
  return { desde, hasta };
}

export const HERRAMIENTAS_REPORTES: Herramienta[] = [
  {
    name: 'ver_reporte',
    title: 'Ver cómo va el negocio',
    description:
      'Un resumen de un período (por defecto, los últimos 7 días): por cada número, chats nuevos, cuántos llegaron por anuncios (Facebook, Instagram, TikTok) o por un QR impreso ("QR / banner": banner, volante, desfile), mensajes de seguimiento, respuestas de la IA y mensajes de masivos que salieron; y en general: contactos nuevos, ventas ganadas y perdidas (con monto), pagos por QR por curso y consultas a la IA; y los anuncios y QR que más chats trajeron. Para ver cuántos hay en cada etapa, usa ver_configuracion.',
    inputSchema: {
      type: 'object',
      properties: {
        desde: { type: 'string', description: 'Fecha de inicio (por ejemplo 2026-12-01).' },
        hasta: { type: 'string', description: 'Fecha de fin (incluida). Por defecto, hoy.' },
        numero: { ...NUMERO, description: 'Opcional: solo ese número.' },
      },
    },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const empresa = ctx.usuario.empresa_id;
      const { desde, hasta } = rango(texto(a.desde), texto(a.hasta));
      const d = desde.toISOString();
      const h = hasta.toISOString();
      const c = await configDeEmpresa(empresa);
      const zona = c?.zona || 'America/La_Paz';
      const fd = fechaDe(desde.getTime(), zona);
      const fh = fechaDe(hasta.getTime(), zona);
      const solo = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      const lineas = (await lineasQueVe(ctx)).filter((l) => !solo || l.id === solo.id);
      const cuenta = (r: { count: number | null }) => r.count ?? 0;

      const porNumero = await Promise.all(
        lineas.map(async (l) => {
          const { data: susMasivos } = await db.from('siguelo_masivos').select('id').eq('empresa_id', empresa).eq('linea_id', l.id);
          const idsMasivos = (susMasivos || []).map((m) => m.id);
          const [chats, ia, contador, masivos] = await Promise.all([
            db.from('conversaciones').select('id', { count: 'exact', head: true }).eq('linea_id', l.id).gte('creado_en', d).lte('creado_en', h),
            db.from('siguelo_ia_salida').select('id', { count: 'exact', head: true }).eq('empresa_id', empresa).eq('linea_id', l.id).eq('estado', 'enviado').neq('origen', 'aviso').gte('creado_en', d).lte('creado_en', h),
            db.from('siguelo_contador').select('enviados').eq('empresa_id', empresa).eq('linea_id', l.id).gte('fecha', fd).lte('fecha', fh),
            idsMasivos.length
              ? db.from('siguelo_masivo_envios').select('id', { count: 'exact', head: true }).in('masivo_id', idsMasivos).eq('estado', 'enviado').gte('enviado_en', d).lte('enviado_en', h)
              : Promise.resolve({ count: 0, error: null }),
          ]);
          return {
            numero: l.nombre,
            conectado: l.estado === 'activo',
            chats_nuevos: cuenta(chats),
            respuestas_de_la_ia: cuenta(ia),
            mensajes_de_seguimiento: (contador.data || []).reduce((s, x) => s + Number(x.enviados || 0), 0),
            mensajes_de_masivos: masivos.error ? null : cuenta(masivos as { count: number | null }),
          };
        }),
      );

      const [contactos, ganadas, perdidas, pagos, cursos, uso] = await Promise.all([
        db.from('contactos').select('id', { count: 'exact', head: true }).eq('empresa_id', empresa).gte('creado_en', d).lte('creado_en', h),
        db.from('oportunidades').select('monto').eq('empresa_id', empresa).eq('estado', 'ganada').gte('cerrada_en', d).lte('cerrada_en', h).limit(5000),
        db.from('oportunidades').select('id', { count: 'exact', head: true }).eq('empresa_id', empresa).eq('estado', 'perdida').gte('cerrada_en', d).lte('cerrada_en', h),
        db.from('siguelo_pagos').select('curso_id, monto, estado, linea_id').eq('empresa_id', empresa).in('estado', ['datos', 'reservado', 'inscrito', 'revisar', 'rechazado']).gte('creado_en', d).lte('creado_en', h).limit(5000),
        db.from('siguelo_cursos').select('id, nombre, moneda').eq('empresa_id', empresa),
        db.from('siguelo_ia_uso').select('consultas').eq('empresa_id', empresa).gte('fecha', fd).lte('fecha', fh),
      ]);
      const susPagos = (pagos.data || []).filter((p) => !solo || p.linea_id === solo.id);
      const pagosPorCurso = (cursos.data || [])
        .map((k) => {
          const de = susPagos.filter((p) => p.curso_id === k.id);
          const ok = de.filter((p) => ['datos', 'reservado', 'inscrito'].includes(p.estado));
          return { curso: k.nombre, confirmados: ok.length, monto: `${k.moneda} ${ok.reduce((s, p) => s + Number(p.monto || 0), 0)}`, para_revisar: de.filter((p) => p.estado === 'revisar').length, rechazados: de.filter((p) => p.estado === 'rechazado').length };
        })
        .filter((x) => x.confirmados + x.para_revisar + x.rechazados > 0);
      // Sin la sección 57 del SQL no hay datos de anuncios.
      const anuncios = await reporteAnuncios(empresa, lineas, d, h).catch(() => null);
      return {
        periodo: `${fd} a ${fh}`,
        por_numero: porNumero.map((x, i) => {
          const a = anuncios?.numeros[i];
          return a ? { ...x, de_anuncios: a.de_anuncios, anuncios_por_red: a.por_red, de_anuncios_que_compraron: a.ganados } : x;
        }),
        ...(anuncios ? { de_anuncios: { total: anuncios.total, por_red: anuncios.por_red, anuncios_con_mas_chats: anuncios.anuncios.slice(0, 10) } } : {}),
        ...(solo
          ? {}
          : {
              contactos_nuevos: cuenta(contactos),
              ventas_ganadas: (ganadas.data || []).length,
              monto_ganado: (ganadas.data || []).reduce((s, x) => s + Number(x.monto || 0), 0),
              ventas_perdidas: cuenta(perdidas),
              consultas_a_la_ia: (uso.data || []).reduce((s, x) => s + Number(x.consultas || 0), 0),
            }),
        pagos_por_curso: pagosPorCurso,
      };
    },
  },
];
