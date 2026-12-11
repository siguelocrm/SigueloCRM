import { chatsSinRespuesta } from '../ia/alDia.js';
import { falla, lineaDe, lineasQueVe, NUMERO, texto, type Herramienta } from './comun.js';

// "Ponerse al día" (IA → arriba) para Claude: ver cuántos chats quedaron sin respuesta en cada número
// y hacer que la IA los responda, despacio y uno por uno, como el botón de la página.
// index.js se carga al usarlas (así no se arma una vuelta de imports).

export const HERRAMIENTAS_AL_DIA: Herramienta[] = [
  {
    name: 'ver_al_dia',
    title: 'Ver chats sin respuesta',
    description:
      'Cuántos chats quedaron sin respuesta (el cliente escribió último, en los últimos 4 días) en cada número, si el número está conectado, y cómo va "Ponerse al día" si está respondiendo.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx) => {
      const { progresoAlDia } = await import('../index.js');
      const lineas = await lineasQueVe(ctx);
      const chats = await chatsSinRespuesta(ctx.usuario.empresa_id, null);
      const ids = new Set(lineas.map((l) => l.id));
      return {
        numeros: lineas.map((l) => ({ numero: l.nombre, conectado: l.estado === 'activo', sin_respuesta: chats.filter((c) => c.linea_id === l.id).length })),
        respondiendo: progresoAlDia(ctx.usuario.empresa_id)
          .filter((p) => ids.has(p.linea_id))
          .map((p) => ({ numero: p.numero, total: p.total, revisados: p.hechos, respondidos: p.respondidos, sigue: p.activo, ultimo: p.ultimo })),
      };
    },
  },
  {
    name: 'ponerse_al_dia',
    title: 'Responder los chats sin respuesta',
    description:
      'La IA del CRM responde los chats que quedaron sin respuesta (últimos 4 días), uno por uno y despacio en cada número (45 a 90 s entre chat y chat), con sus frenos de siempre (no responde en "Venta perdida" ni donde apagaste la IA). Sin "numero", todos los números a la vez. Luego mira el avance con ver_al_dia.',
    inputSchema: { type: 'object', properties: { numero: { ...NUMERO, description: 'Opcional: solo ese número. Sin él, todos.' } } },
    ejecutar: async (ctx, a) => {
      const { ponerseAlDia } = await import('../index.js');
      const lineas = await lineasQueVe(ctx);
      const una = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      const objetivo = una ? [una.id] : lineas.map((l) => l.id);
      if (!objetivo.length) falla('No ves ningún número.');
      // Un usuario que no ve todos los números: solo los suyos, de a uno.
      const todos = !una && (await chatsSinRespuesta(ctx.usuario.empresa_id, null)).every((c) => objetivo.includes(c.linea_id));
      const hechos: string[] = [];
      for (const id of todos ? [null] : objetivo) {
        const r = await ponerseAlDia(ctx.usuario.empresa_id, id);
        if (!r.ok && /clave/i.test(r.mensaje)) falla(r.mensaje);
        hechos.push(r.mensaje);
      }
      return { ok: true, resultado: [...new Set(hechos)].join(' ') };
    },
  },
];
