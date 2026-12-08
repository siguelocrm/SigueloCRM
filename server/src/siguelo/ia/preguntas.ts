import { db } from '../db.js';

// Las preguntas que te llegaron con código (R12) y que respondiste directo en el chat (desde el teléfono
// del negocio o desde la Bandeja): ya no quedan "esperando". Antes seguían pendientes, la IA seguía
// diciéndole al cliente que lo estaba consultando y te las volvía a mostrar.
export async function respondidaEnElChat(conversacionId: string | null | undefined, como: 'telefono' | 'bandeja'): Promise<number> {
  if (!conversacionId) return 0;
  const { data, error } = await db
    .from('siguelo_ia_preguntas')
    .update({ estado: 'respondida', respuesta: como === 'telefono' ? '(le respondiste directo desde el teléfono)' : '(le respondieron desde la Bandeja)', respondido_en: new Date().toISOString() })
    .eq('conversacion_id', conversacionId)
    .eq('estado', 'esperando')
    .select('id');
  if (error) return 0;
  return data?.length ?? 0;
}
