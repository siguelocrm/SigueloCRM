import { db, porGrupos, todas } from '../db.js';
import { configDeEmpresa, llamar } from '../ia/config.js';
import { fechaDe } from '../horario.js';
import { recortarTexto } from '../textos.js';

// Qué tan interesado está cada cliente, para elegir a quiénes les llega un masivo:
//  nada: escribió y no dijo nada (solo saludó, o no respondió después de la información)
//  interes: preguntó por algo (precios, horarios, un curso…)
//  decidiendo: casi se inscribe (preguntó cómo pagar o inscribirse, dijo que lo va a pensar…) y no cerró
//  inscrito: ya se inscribió o compró
// La IA lee cada chat una vez y lo anota; si el cliente vuelve a escribir, lo lee de nuevo.

export const NIVELES = ['nada', 'interes', 'decidiendo', 'inscrito'] as const;
export type Nivel = (typeof NIVELES)[number];
export const esNivel = (x: unknown): x is Nivel => typeof x === 'string' && (NIVELES as readonly string[]).includes(x);

// Chats por consulta a la IA, y cuántos se leen como mucho en cada pedido (para no hacer esperar).
export const limitesNivel = { porConsulta: 25, porPedido: 150 };
// La lectura de niveles no usa más de este pedazo del máximo de consultas del día: el resto queda
// para responder a los clientes.
const PARTE_DEL_CUPO = 0.7;

type Chat = { id: string; contacto_telefono: string; ultima_actividad: string };

// Los chats de ese número (o de todos los números de la cuenta) con lo que ya se anotó.
async function chatsDe(empresaId: string, lineaId: string | null) {
  let lineas = lineaId ? [lineaId] : [];
  if (!lineaId) {
    const { data } = await db.from('lineas_whatsapp').select('id').eq('empresa_id', empresaId);
    lineas = (data || []).map((l) => l.id);
  }
  if (!lineas.length) return { chats: [] as Chat[], anotados: new Map<string, { nivel: Nivel; hasta: string }>() };
  const [chats, anotados] = await Promise.all([
    todas((d, h) => db.from('conversaciones').select('id, contacto_telefono, ultima_actividad').in('linea_id', lineas).order('creado_en').order('id').range(d, h)),
    todas((d, h) => db.from('siguelo_nivel_interes').select('conversacion_id, nivel, hasta').eq('empresa_id', empresaId).order('conversacion_id').range(d, h)),
  ]);
  return { chats: chats as Chat[], anotados: new Map(anotados.map((a) => [a.conversacion_id, { nivel: a.nivel as Nivel, hasta: a.hasta }])) };
}

const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0);

// Los que falta leer: sin nivel, o con actividad después de la última lectura.
function porLeer(chats: Chat[], anotados: Map<string, { hasta: string }>): Chat[] {
  return chats.filter((c) => {
    const a = anotados.get(c.id);
    return !a || ms(c.ultima_actividad) > ms(a.hasta);
  });
}

// Cuántos chats falta leer (para avisar antes de contar).
export async function sinRevisar(empresaId: string, lineaId: string | null): Promise<number> {
  const { chats, anotados } = await chatsDe(empresaId, lineaId);
  return porLeer(chats, anotados).length;
}

// Nivel de cada teléfono (el más avanzado de sus chats). "conChat": los que tienen chat (aunque todavía
// no se haya leído); los que no tienen ninguno nunca escribieron: cuentan como "nada".
export async function nivelesPorTelefono(empresaId: string, lineaId: string | null): Promise<{ niveles: Map<string, Nivel>; conChat: Set<string> }> {
  const { chats, anotados } = await chatsDe(empresaId, lineaId);
  const salida = new Map<string, Nivel>();
  for (const c of chats) {
    const n = anotados.get(c.id)?.nivel;
    if (!n) continue;
    const antes = salida.get(c.contacto_telefono);
    if (!antes || NIVELES.indexOf(n) > NIVELES.indexOf(antes)) salida.set(c.contacto_telefono, n);
  }
  return { niveles: salida, conChat: new Set(chats.map((c) => c.contacto_telefono)) };
}

const anotar = (empresaId: string, filas: { chat: Chat; nivel: Nivel }[]) =>
  filas.length
    ? db.from('siguelo_nivel_interes').upsert(
        filas.map((f) => ({ conversacion_id: f.chat.id, empresa_id: empresaId, contacto_telefono: f.chat.contacto_telefono, nivel: f.nivel, hasta: f.chat.ultima_actividad, actualizado_en: new Date().toISOString() })),
        { onConflict: 'conversacion_id' },
      )
    : Promise.resolve({ error: null });

export type ResultadoLectura = { leidos: number; faltan: number; error?: string };

// Lee hasta "porPedido" chats que falta leer. Devuelve cuántos leyó y cuántos faltan.
export async function leerNiveles(empresaId: string, lineaId: string | null, tope = limitesNivel.porPedido): Promise<ResultadoLectura> {
  const { chats, anotados } = await chatsDe(empresaId, lineaId);
  const pendientes = porLeer(chats, anotados);
  if (!pendientes.length) return { leidos: 0, faltan: 0 };
  const tanda = pendientes.slice(0, tope);

  // Sus mensajes de texto y lo que la IA ya anotó al leerlos.
  const ids = tanda.map((c) => c.id);
  const [mensajes, lecturas] = await Promise.all([
    Promise.all(ids.map((id) => db.from('mensajes').select('conversacion_id, remitente, tipo, contenido, creado_en').eq('conversacion_id', id).order('creado_en', { ascending: false }).limit(14))),
    porGrupos(ids, (g) => db.from('siguelo_ia_lecturas').select('conversacion_id, resumen, interes').in('conversacion_id', g)),
  ]);
  const lecturaDe = new Map(lecturas.map((l) => [l.conversacion_id, l]));

  // Si en el chat solo escribimos nosotros (o nada), no hace falta la IA: no dijo nada.
  const sinCliente: { chat: Chat; nivel: Nivel }[] = [];
  const conCliente: { chat: Chat; texto: string }[] = [];
  tanda.forEach((chat, i) => {
    const filas = [...(mensajes[i].data || [])].reverse();
    if (!filas.some((m) => m.remitente === 'cliente')) return sinCliente.push({ chat, nivel: 'nada' });
    const l = lecturaDe.get(chat.id);
    const lineas = [
      l?.interes && `(Le interesa: ${recortarTexto(l.interes, 150)})`,
      l?.resumen && `(Resumen: ${recortarTexto(l.resumen, 300)})`,
      ...filas.map((m) => `${m.remitente === 'cliente' ? 'Cliente' : 'Nosotros'}: ${m.tipo === 'texto' && m.contenido?.trim() ? recortarTexto(m.contenido.trim(), 160) : `[${m.tipo}]`}`),
    ].filter(Boolean);
    conCliente.push({ chat, texto: lineas.join('\n') });
  });
  await anotar(empresaId, sinCliente);
  let leidos = sinCliente.length;
  if (!conCliente.length) return { leidos, faltan: pendientes.length - leidos };

  const c = await configDeEmpresa(empresaId);
  if (!c) return { leidos, faltan: pendientes.length - leidos, error: 'Para saber qué tan interesado está cada uno hace falta la IA: carga tu clave en IA → Ajustes.' };

  for (let i = 0; i < conCliente.length; i += limitesNivel.porConsulta) {
    // Guarda consultas para responder a los clientes.
    const { data: uso } = await db.from('siguelo_ia_uso').select('consultas').eq('empresa_id', empresaId).eq('fecha', fechaDe(Date.now(), c.zona)).maybeSingle();
    if ((uso?.consultas ?? 0) >= c.ia.max_consultas_dia * PARTE_DEL_CUPO) {
      return { leidos, faltan: pendientes.length - leidos, error: 'Por hoy ya se usaron muchas consultas a la IA (se guardan para responder a los clientes). Sigue mañana o sube el máximo en IA → Ajustes.' };
    }
    const grupo = conCliente.slice(i, i + limitesNivel.porConsulta);
    const r = await llamar(c, [
      {
        role: 'system',
        content: `Lees chats de WhatsApp de un negocio con sus clientes y anotas qué tan interesado está cada cliente:
- "nada": solo saludó, mandó el mensaje del anuncio o un "hola", o no respondió después de que le mandamos la información. No dijo qué busca.
- "interes": preguntó o contó algo concreto (precios, horarios, un curso, la edad de su hijo…) pero no llegó a decidirse.
- "decidiendo": estuvo cerca de inscribirse o comprar: preguntó cómo pagar o inscribirse, pidió el QR o la cuenta, eligió horario, quedó en confirmar, dijo que lo va a pensar o que más adelante… y no cerró.
- "inscrito": ya se inscribió, pagó o compró.
Responde SOLO con JSON: {"c1": "nada", "c2": "interes", …} con una clave por cada chat.`,
      },
      { role: 'user', content: grupo.map((g, j) => `=== c${j + 1} ===\n${g.texto}`).join('\n\n') },
    ]);
    if (!r.ok) return { leidos, faltan: pendientes.length - leidos, error: r.mensaje };
    const j = r.json as Record<string, unknown>;
    const filas = grupo.flatMap((g, k) => {
      const n = String(j[`c${k + 1}`] ?? '').trim().toLowerCase();
      return esNivel(n) ? [{ chat: g.chat, nivel: n }] : [];
    });
    await anotar(empresaId, filas);
    leidos += filas.length;
  }
  return { leidos, faltan: pendientes.length - leidos };
}

// Al armar un masivo que filtra por interés: lee los que falten (hasta "maximo" chats).
export async function leerNivelesPendientes(empresaId: string, lineaId: string | null, maximo = 1500): Promise<string | null> {
  let total = 0;
  while (total < maximo) {
    const r = await leerNiveles(empresaId, lineaId);
    total += r.leidos;
    if (r.error) return r.error;
    if (!r.faltan || !r.leidos) return null;
  }
  return null;
}
