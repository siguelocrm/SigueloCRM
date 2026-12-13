import { db } from '../db.js';
import { configDeEmpresa } from '../ia/config.js';
import { chatsSinRespuesta, diasAlDia, MAX_DIAS_AL_DIA } from '../ia/alDia.js';
import { falla, lineaDe, lineasQueVe, NUMERO, texto, type Herramienta } from './comun.js';

// "Ponerse al día" (IA → arriba) para Claude: ver cuántos chats quedaron sin respuesta en cada número
// y hacer que la IA los responda, despacio y uno por uno, como el botón de la página.
// index.js se carga al usarlas (así no se arma una vuelta de imports).

export const HERRAMIENTAS_AL_DIA: Herramienta[] = [
  {
    name: 'ver_al_dia',
    title: 'Ver chats sin respuesta',
    description:
      'Cómo va "Ponerse al día" en cada número (cuántos chats tiene que revisar, cuántos revisó y respondió). Con "contar": true, además cuenta los chats sin respuesta de los últimos días en cada número (4 por defecto, o "dias" hasta 30).',
    inputSchema: {
      type: 'object',
      properties: {
        contar: { type: 'boolean', description: 'Contar también los chats sin respuesta.' },
        dias: { type: 'number', description: `Cuántos días para atrás (por defecto 4, hasta ${MAX_DIAS_AL_DIA}).` },
      },
    },
    annotations: { readOnlyHint: true },
    ejecutar: async (ctx, a) => {
      const { progresoAlDia } = await import('../index.js');
      const lineas = await lineasQueVe(ctx);
      const ids = new Set(lineas.map((l) => l.id));
      const respondiendo = progresoAlDia(ctx.usuario.empresa_id)
        .filter((p) => ids.has(p.linea_id))
        .map((p) => ({ numero: p.numero, total: p.total, revisados: p.hechos, respondidos: p.respondidos, sigue: p.activo, ultimo: p.ultimo }));
      const chats = a.contar === true ? await chatsSinRespuesta(ctx.usuario.empresa_id, null, diasAlDia(a.dias)) : null;
      return {
        numeros: lineas.map((l) => ({ numero: l.nombre, conectado: l.estado === 'activo', ...(chats ? { sin_respuesta: chats.filter((c) => c.linea_id === l.id).length } : {}) })),
        respondiendo,
        ...(respondiendo.length ? {} : { nota: 'Ahora no está respondiendo ningún número (o recién está buscando los chats: espera un minuto).' }),
      };
    },
  },
  {
    name: 'ponerse_al_dia',
    title: 'Responder los chats sin respuesta',
    description:
      'La IA del CRM responde los chats que quedaron sin respuesta (últimos 4 días, o "dias" hasta 30), uno por uno y despacio en cada número (45 a 90 s entre chat y chat), con sus frenos de siempre (no responde en "Venta perdida" ni donde apagaste la IA). Sin "numero", todos los números a la vez. Empieza al instante (buscar los chats tarda un minuto); luego mira el avance con ver_al_dia.',
    inputSchema: {
      type: 'object',
      properties: {
        numero: { ...NUMERO, description: 'Opcional: solo ese número. Sin él, todos.' },
        dias: { type: 'number', description: `Cuántos días para atrás (por defecto 4, hasta ${MAX_DIAS_AL_DIA}).` },
      },
    },
    ejecutar: async (ctx, a) => {
      const { ponerseAlDia } = await import('../index.js');
      const c = await configDeEmpresa(ctx.usuario.empresa_id);
      if (!c) falla('Falta la clave de OpenAI (IA → Ajustes).');
      const lineas = await lineasQueVe(ctx);
      const una = texto(a.numero) ? await lineaDe(ctx, a.numero) : null;
      if (!lineas.length) falla('No ves ningún número.');
      const { count } = await db.from('lineas_whatsapp').select('id', { count: 'exact', head: true }).eq('empresa_id', ctx.usuario.empresa_id);
      // Si ve todos los números, de una; si no, solo los suyos (cada uno por su lado).
      const objetivo: (string | null)[] = una ? [una.id] : lineas.length === count ? [null] : lineas.map((l) => l.id);
      for (const id of objetivo) {
        ponerseAlDia(ctx.usuario.empresa_id, id, diasAlDia(a.dias))
          .then((r) => console.log(`IA: ponerse al día (Claude): ${r.mensaje}`))
          .catch((err) => console.error('IA: falló "ponerse al día" (Claude):', (err as Error).message));
      }
      return { ok: true, resultado: `Empezó en ${una ? una.nombre : objetivo[0] === null ? 'todos los números' : lineas.map((l) => l.nombre).join(', ')}. Buscar los chats tarda un minuto; después mira el avance con ver_al_dia.` };
    },
  },
];
