import { db } from './db.js';
import { HORA } from './horario.js';
import { registrar } from './registro.js';
import { configDeEmpresa } from './ia/config.js';

// Llamadas perdidas (SígueloCRM): si un cliente llama a uno de tus números y nadie contesta (o la
// rechazas), se le escribe por el chat algo como "Disculpa, ahora no podemos atender llamadas;
// cuéntanos por aquí tu consulta". Se activa en IA → Ajustes → Acciones (con tu propio texto).
// Como mucho una vez cada 6 horas por cliente y número, para no repetirlo si vuelve a llamar.
//
// WhatsApp avisa de cada llamada: "offer" (está sonando) y después cómo terminó: "accept" (alguien
// contestó, en el teléfono u otro dispositivo), "reject" (la rechazaste), "timeout" (nadie contestó) o
// "terminate" (colgó). Sin "accept" en el medio, es una llamada que no se contestó.

export const TEXTO_LLAMADA = 'Disculpa, en este momento no podemos atender llamadas 🙏 Cuéntanos por aquí tu duda o consulta y te respondemos enseguida.';
export const REPETIR_LLAMADA_MS = 6 * HORA;
// Un ratito después de colgar, como lo haría una persona.
export const limitesLlamada = { esperaMs: 20_000 };

type Llamada = { id: string; from: string; callerPn?: string; isGroup?: boolean; status: string; offline?: boolean };
type EnCurso = { telefonos: string[]; contestada: boolean };
const enCurso = new Map<string, EnCurso>();
const ultimaDisculpa = new Map<string, number>();
export const _olvidarLlamadas = () => {
  enCurso.clear();
  ultimaDisculpa.clear();
};

const digitos = (jid: string | undefined) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

export function alLlamar(lineaId: string, empresaDe: (lineaId: string) => Promise<string | null>, llamadas: Llamada[]): void {
  for (const ll of llamadas) {
    if (ll.isGroup) continue;
    if (ll.status === 'offer' || ll.status === 'ringing') {
      if (!enCurso.has(ll.id)) enCurso.set(ll.id, { telefonos: [digitos(ll.callerPn), digitos(ll.from)].filter((t) => t.length >= 7), contestada: false });
      continue;
    }
    const e = enCurso.get(ll.id);
    if (ll.status === 'accept' || ll.status === 'preaccept') {
      if (e) e.contestada = true;
      continue;
    }
    if (ll.status === 'timeout' || ll.status === 'reject' || ll.status === 'terminate') {
      enCurso.delete(ll.id);
      if (!e || e.contestada) continue;
      disculparse(lineaId, empresaDe, e.telefonos).catch((err) => console.error(`[${lineaId}] Llamada perdida:`, (err as Error).message));
    }
  }
}

async function disculparse(lineaId: string, empresaDe: (lineaId: string) => Promise<string | null>, telefonos: string[]): Promise<void> {
  if (!telefonos.length) return;
  const empresaId = await empresaDe(lineaId);
  if (!empresaId) return;
  const c = await configDeEmpresa(empresaId);
  const cfg = c?.ia.acciones?.llamadas;
  if (!c || !cfg?.activo) return;
  // El chat que ya tiene en este número (con su número real o con el ID interno de WhatsApp).
  const { data: chats } = await db.from('conversaciones').select('id, contacto_telefono').eq('linea_id', lineaId).in('contacto_telefono', telefonos).order('ultima_actividad', { ascending: false }).limit(1);
  const telefono = chats?.[0]?.contacto_telefono ?? telefonos[0];
  const clave = `${lineaId}:${telefono}`;
  if (Date.now() - (ultimaDisculpa.get(clave) ?? 0) < REPETIR_LLAMADA_MS) return;
  // También después de un reinicio del servidor: ¿ya se le escribió por una llamada hace poco?
  const { count } = await db
    .from('siguelo_ia_salida')
    .select('id', { count: 'exact', head: true })
    .eq('linea_id', lineaId)
    .eq('telefono', telefono)
    .eq('referencia', 'llamada')
    .gte('creado_en', new Date(Date.now() - REPETIR_LLAMADA_MS).toISOString());
  if (count) return;
  ultimaDisculpa.set(clave, Date.now());
  const { data: contacto } = await db.from('contactos').select('id, nombre').eq('empresa_id', empresaId).eq('telefono', telefono).maybeSingle();
  const texto = cfg.texto?.trim() || TEXTO_LLAMADA;
  await db.from('siguelo_ia_salida').insert({
    empresa_id: empresaId,
    conversacion_id: chats?.[0]?.id ?? null,
    contacto_id: contacto?.id ?? null,
    linea_id: lineaId,
    telefono,
    origen: 'respuesta',
    referencia: 'llamada',
    tipo: 'texto',
    contenido: texto,
    estado: 'pendiente',
    aprobado: true,
    orden: 0,
    vence: new Date(Date.now() + limitesLlamada.esperaMs).toISOString(),
  });
  await registrar(empresaId, contacto?.id ?? null, 'ia', `Llamada perdida de ${contacto?.nombre || `+${telefono}`}: se le escribe "${texto.slice(0, 80)}".`);
}
