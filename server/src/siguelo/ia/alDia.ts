import { db, porGrupos, todas } from '../db.js';

// "Ponerse al día" (IA → Resumen): los chats donde el cliente fue el último en escribir, en los
// últimos días (4 por defecto; se puede elegir hasta 30), y nadie le contestó. Pasa cuando el número estuvo desconectado o restringido por
// WhatsApp: al volver, esos mensajes ya tienen más de 2 horas y la IA no los responde sola. Con el
// botón, la IA los lee uno por uno, despacio, con todos sus frenos de siempre (chat con la IA
// apagada, "Venta perdida", pago en curso...) menos el de las 2 horas. Solo responde chats que ya
// existen: eso WhatsApp lo permite aunque el número esté restringido. Los que no hay que responder (Venta
// perdida, IA apagada en el chat) y los que ya revisó sin responder no aparecen hasta que el cliente escriba otra vez.

const DIA_MS = 24 * 60 * 60_000;
export const VENTANA_AL_DIA_MS = 4 * DIA_MS;
// Cuántos días para atrás se puede revisar (la página ofrece 4, 7, 15 y 30).
export const MAX_DIAS_AL_DIA = 30;
export const diasAlDia = (v: unknown): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_DIAS_AL_DIA) : VENTANA_AL_DIA_MS / DIA_MS;
};

export type ChatSinRespuesta = { conversacion_id: string; linea_id: string; telefono: string; nombre: string | null; ultimo: string };
// Los que el cliente escribió último pero no entran en la lista, por número (para que la página explique
// por qué en la Bandeja ves más "sin responder").
export type Apartados = { perdida: number; apagada: number; revisados: number; en_camino: number };

export async function chatsSinRespuesta(empresaId: string, lineaId: string | null, dias?: number): Promise<ChatSinRespuesta[]> {
  return (await revisarSinRespuesta(empresaId, lineaId, dias)).chats;
}

export async function revisarSinRespuesta(empresaId: string, lineaId: string | null, dias?: number): Promise<{ chats: ChatSinRespuesta[]; apartados: Record<string, Apartados> }> {
  const apartados: Record<string, Apartados> = {};
  const { data: lineas } = await db.from('lineas_whatsapp').select('id').eq('empresa_id', empresaId);
  const ids = (lineas || []).map((l) => l.id).filter((id) => !lineaId || id === lineaId);
  if (!ids.length) return { chats: [], apartados };
  const desde = new Date(Date.now() - diasAlDia(dias) * DIA_MS).toISOString();
  const chats = await todas((d, h) =>
    db.from('conversaciones').select('id, linea_id, contacto_telefono, contacto_nombre').in('linea_id', ids).gte('ultima_actividad', desde).order('id').range(d, h),
  );
  // Antes se pedía el último mensaje de cada chat, de a 10 chats por vez: con los masivos (miles de chats
  // tocados en 4 días) tardaba minutos y el botón "Revisar" se quedaba colgado. Ahora, de a muchos chats
  // por pedido: primero los mensajes del cliente de estos 4 días (pocos) y, solo de esos chats, los nuestros.
  const conv = new Map(chats.map((cv) => [cv.id, cv] as const));
  const delCliente = await mensajesDe([...conv.keys()], desde, 'cliente');
  const ultimoCliente = new Map<string, string>();
  for (const m of delCliente) if (ms(m.creado_en) > ms(ultimoCliente.get(m.conversacion_id))) ultimoCliente.set(m.conversacion_id, m.creado_en);
  // Un mensaje nuestro que no se entregó (por ejemplo, mandado al ID interno de WhatsApp como si fuera un
  // teléfono) no cuenta como respuesta: el cliente sigue esperando.
  const nuestros = await mensajesDe([...ultimoCliente.keys()], desde, 'agente');
  const ultimoNuestro = new Map<string, number>();
  for (const m of nuestros) {
    if (m.estado_entrega === 'error') continue;
    const t = ms(m.creado_en);
    if (t > (ultimoNuestro.get(m.conversacion_id) ?? 0)) ultimoNuestro.set(m.conversacion_id, t);
  }
  const lista: ChatSinRespuesta[] = [];
  for (const [id, ultimo] of ultimoCliente) {
    // Con la misma hora exacta no se sabe cuál fue primero: se muestra (la IA igual lee el chat antes de responder).
    if ((ultimoNuestro.get(id) ?? 0) > ms(ultimo)) continue;
    const cv = conv.get(id)!;
    lista.push({ conversacion_id: id, linea_id: cv.linea_id, telefono: cv.contacto_telefono, nombre: cv.contacto_nombre, ultimo });
  }
  if (!lista.length) return { chats: [], apartados };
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
  const motivo = (x: ChatSinRespuesta): keyof Apartados | null => {
    if (yaVan.has(x.conversacion_id)) return 'en_camino';
    if (perdidos.has(x.telefono)) return 'perdida';
    const l = lectura.get(x.conversacion_id);
    if (l?.sin_respuestas) return 'apagada';
    const revisado = Number(l?.avisado?.al_dia || 0);
    return revisado > 0 && revisado >= ms(x.ultimo) ? 'revisados' : null;
  };
  const quedan: ChatSinRespuesta[] = [];
  for (const x of lista) {
    const m = motivo(x);
    if (!m) quedan.push(x);
    else (apartados[x.linea_id] ??= { perdida: 0, apagada: 0, revisados: 0, en_camino: 0 })[m]++;
  }
  // Primero los que esperan hace más.
  return { chats: quedan.sort((a, b) => ms(a.ultimo) - ms(b.ultimo)), apartados };
}

const ms = (iso: string | undefined) => (iso ? new Date(iso).getTime() : 0);

type MensajeCorto = { conversacion_id: string; creado_en: string; estado_entrega?: string | null };

// Los mensajes de un remitente desde una fecha, en muchos chats: de a 150 chats por pedido (4 pedidos a la
// vez) y, si un grupo tiene más de 1000 mensajes, por páginas.
async function mensajesDe(ids: string[], desde: string, remitente: 'cliente' | 'agente'): Promise<MensajeCorto[]> {
  const grupos: string[][] = [];
  for (let i = 0; i < ids.length; i += 150) grupos.push(ids.slice(i, i + 150));
  const filas: MensajeCorto[] = [];
  for (let i = 0; i < grupos.length; i += 4) {
    const partes = await Promise.all(
      grupos.slice(i, i + 4).map((g) =>
        todas<MensajeCorto>((d, h) =>
          db.from('mensajes').select('conversacion_id, creado_en, estado_entrega').in('conversacion_id', g).eq('remitente', remitente).gte('creado_en', desde).order('id').range(d, h),
        ),
      ),
    );
    for (const p of partes) filas.push(...p);
  }
  return filas;
}
