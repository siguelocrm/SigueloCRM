import { db, porGrupos, todas } from '../db.js';

// "Ponerse al día" (IA → Resumen): los chats donde el cliente fue el último en escribir, en las
// últimos 4 días, y nadie le contestó. Pasa cuando el número estuvo desconectado o restringido por
// WhatsApp: al volver, esos mensajes ya tienen más de 2 horas y la IA no los responde sola. Con el
// botón, la IA los lee uno por uno, despacio, con todos sus frenos de siempre (chat con la IA
// apagada, "Venta perdida", pago en curso...) menos el de las 2 horas. Solo responde chats que ya
// existen: eso WhatsApp lo permite aunque el número esté restringido. Los que no hay que responder (Venta
// perdida, IA apagada en el chat) y los que ya revisó sin responder no aparecen hasta que el cliente escriba otra vez.

export const VENTANA_AL_DIA_MS = 4 * 24 * 60 * 60_000;

export type ChatSinRespuesta = { conversacion_id: string; linea_id: string; telefono: string; nombre: string | null; ultimo: string };

export async function chatsSinRespuesta(empresaId: string, lineaId: string | null): Promise<ChatSinRespuesta[]> {
  const { data: lineas } = await db.from('lineas_whatsapp').select('id').eq('empresa_id', empresaId);
  const ids = (lineas || []).map((l) => l.id).filter((id) => !lineaId || id === lineaId);
  if (!ids.length) return [];
  const desde = new Date(Date.now() - VENTANA_AL_DIA_MS).toISOString();
  const chats = await todas((d, h) =>
    db.from('conversaciones').select('id, linea_id, contacto_telefono, contacto_nombre').in('linea_id', ids).gte('ultima_actividad', desde).order('id').range(d, h),
  );
  // El último mensaje de cada chat (de a 10 a la vez).
  const lista: ChatSinRespuesta[] = [];
  for (let i = 0; i < chats.length; i += 10) {
    const grupo = chats.slice(i, i + 10);
    const ultimos = await Promise.all(
      grupo.map((cv) => db.from('mensajes').select('remitente, creado_en, estado_entrega').eq('conversacion_id', cv.id).order('creado_en', { ascending: false }).limit(5)),
    );
    grupo.forEach((cv, j) => {
      // Un mensaje nuestro que no se entregó (por ejemplo, mandado al ID interno de WhatsApp como si fuera un
      // teléfono) no cuenta como respuesta: el cliente sigue esperando.
      const m = (ultimos[j].data || []).find((x) => !(x.remitente === 'agente' && x.estado_entrega === 'error'));
      if (m?.remitente === 'cliente' && new Date(m.creado_en).getTime() >= Date.now() - VENTANA_AL_DIA_MS) {
        lista.push({ conversacion_id: cv.id, linea_id: cv.linea_id, telefono: cv.contacto_telefono, nombre: cv.contacto_nombre, ultimo: m.creado_en });
      }
    });
  }
  if (!lista.length) return [];
  // Sin los que ya tienen una respuesta de la IA esperando para salir (o tu aprobación).
  const enCamino = await porGrupos(
    lista.map((x) => x.conversacion_id),
    (g) => db.from('siguelo_ia_salida').select('conversacion_id').in('conversacion_id', g).in('estado', ['borrador', 'pendiente', 'enviando']),
  );
  const yaVan = new Set(enCamino.map((x) => x.conversacion_id));
  // Sin los que no hay que responder: la IA apagada en ese chat, en "Venta perdida", o que "Ponerse al día" ya
  // revisó y no les respondió (hasta que vuelvan a escribir). Antes volvían a aparecer cada vez.
  const [lecturas, contactos, { data: perdidas }] = await Promise.all([
    porGrupos(
      lista.map((x) => x.conversacion_id),
      (g) => db.from('siguelo_ia_lecturas').select('conversacion_id, sin_respuestas, avisado').in('conversacion_id', g),
    ),
    porGrupos(
      [...new Set(lista.map((x) => x.telefono))],
      (g) => db.from('contactos').select('telefono, etapa_id').eq('empresa_id', empresaId).in('telefono', g),
    ),
    db.from('etapas_venta').select('id').eq('empresa_id', empresaId).eq('tipo', 'perdida'),
  ]);
  const lectura = new Map(lecturas.map((l) => [l.conversacion_id, l] as const));
  const enPerdida = new Set((perdidas || []).map((e) => e.id));
  const perdidos = new Set(contactos.filter((c) => c.etapa_id && enPerdida.has(c.etapa_id)).map((c) => c.telefono));
  const noVa = (x: ChatSinRespuesta) => {
    const l = lectura.get(x.conversacion_id);
    if (l?.sin_respuestas || perdidos.has(x.telefono)) return true;
    const revisado = Number(l?.avisado?.al_dia || 0);
    return revisado > 0 && revisado >= new Date(x.ultimo).getTime();
  };
  // Primero los que esperan hace más.
  return lista.filter((x) => !yaVan.has(x.conversacion_id) && !noVa(x)).sort((a, b) => new Date(a.ultimo).getTime() - new Date(b.ultimo).getTime());
}
