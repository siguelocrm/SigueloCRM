import { db, porGrupos, todas } from '../db.js';
import { configDeEmpresa, llamar } from '../ia/config.js';
import { recortarTexto } from '../textos.js';
import { configAula, gruposAula, horarioGrupo, personasAula, planesAula, type GrupoAula, type PlanAula } from '../aula/aula.js';

// "Revisar inscritos" (Inscripciones): para un curso, junta a todos los que pagaron (sus pagos) y a los que
// en el chat dijeron que pagaron o se inscribieron (o mandaron una foto o un PDF que puede ser el comprobante),
// y la IA lee cada chat para decir si dijo estar inscrito, el nombre del alumno, el nivel y el horario que eligió.
// Así se ve si falta alguno y en qué grupo agregar a cada uno.

export type PagoResumen = { id: string; estado: string; monto: number | null; alumno: string | null; plan: string | null; grupo: string | null; horario: string | null; creado_en: string };
export type Candidato = {
  clave: string; // conversación, o "tel:591…" si el pago no tiene chat
  conversacion_id: string | null;
  telefono: string;
  nombre: string | null;
  linea: string | null;
  pago: PagoResumen | null;
  // Cuentas del aula con ese celular (null si el curso no es del aula o no se pudo leer).
  en_aula: { nombre: string; usuario: string; vigente: boolean; hasta: string | null }[] | null;
};
export type LecturaInscrito = { dijo: boolean; alumno: string; nivel: string; horario: string; nota: string };

// Lo que en un mensaje del cliente puede ser "ya pagué" o "ya me inscribí".
const PALABRAS = ['pagu', 'pagué', 'pago', 'deposit', 'transfer', 'comprobante', 'inscrib', 'matricul', 'qr'];
export const limitesRevisar = { porConsulta: 6, porPedido: 12 };

const ultimos8 = (t: string | null | undefined) => String(t || '').replace(/\D/g, '').slice(-8);

async function planesYGrupos(empresaId: string): Promise<{ planes: PlanAula[]; grupos: GrupoAula[]; personas: Awaited<ReturnType<typeof personasAula>> | null }> {
  const cfg = await configAula(empresaId);
  if (!cfg) return { planes: [], grupos: [], personas: null };
  const [planes, grupos, personas] = await Promise.all([
    planesAula(cfg).catch(() => [] as PlanAula[]),
    gruposAula(cfg).catch(() => [] as GrupoAula[]),
    personasAula(cfg).catch(() => null),
  ]);
  return { planes, grupos, personas };
}

export async function candidatosInscritos(
  empresaId: string,
  cursoId: string,
  desdeIso: string,
  veLinea: (lineaId: string) => boolean,
): Promise<{ curso: string; candidatos: Candidato[] } | null> {
  const { data: curso } = await db.from('siguelo_cursos').select('id, nombre, aula').eq('id', cursoId).eq('empresa_id', empresaId).maybeSingle();
  if (!curso) return null;
  const { data: lineasData } = await db.from('lineas_whatsapp').select('id, nombre').eq('empresa_id', empresaId);
  const lineas = (lineasData || []).filter((l) => veLinea(l.id));
  const nombreLinea = new Map(lineas.map((l) => [l.id, l.nombre] as const));

  // 1. Los pagos de este curso desde esa fecha.
  const pagos = await todas((d, h) =>
    db
      .from('siguelo_pagos')
      .select('id, conversacion_id, linea_id, telefono, estado, monto, aula, club, datos, creado_en')
      .eq('empresa_id', empresaId)
      .eq('curso_id', cursoId)
      .neq('estado', 'no_es')
      .gte('creado_en', desdeIso)
      .order('creado_en')
      .range(d, h),
  );

  // 2. Los chats donde el cliente dijo algo de pagar o inscribirse, o mandó una foto o un PDF.
  const chats = lineas.length
    ? await todas((d, h) =>
        db.from('conversaciones').select('id, linea_id, contacto_telefono, contacto_nombre').in('linea_id', lineas.map((l) => l.id)).gte('ultima_actividad', desdeIso).order('id').range(d, h),
      )
    : [];
  const filtro = ['tipo.eq.imagen', 'tipo.eq.documento', ...PALABRAS.map((p) => `contenido.ilike.*${p}*`)].join(',');
  const conPalabras = await porGrupos(
    chats.map((c) => c.id),
    (g) => db.from('mensajes').select('conversacion_id').in('conversacion_id', g).eq('remitente', 'cliente').gte('creado_en', desdeIso).or(filtro).limit(5000),
  );
  const chatPor = new Map(chats.map((c) => [c.id, c] as const));

  const { planes, grupos, personas } = curso.aula ? await planesYGrupos(empresaId) : { planes: [], grupos: [], personas: null };
  const { data: info } = curso.aula ? await db.from('siguelo_aula_info').select('planes').eq('empresa_id', empresaId).maybeSingle() : { data: null };
  const nombrePlan = (id: string | null | undefined) => (id ? planes.find((p) => p.id === id)?.nombre ?? ((info?.planes || []) as { id: string; nombre: string }[]).find((p) => p.id === id)?.nombre ?? null : null);

  const salida = new Map<string, Candidato>();
  const nuevo = (clave: string, conversacion_id: string | null, telefono: string, nombre: string | null, lineaId: string | null): Candidato => {
    const tel = ultimos8(telefono);
    return {
      clave,
      conversacion_id,
      telefono,
      nombre,
      linea: lineaId ? nombreLinea.get(lineaId) ?? null : null,
      pago: null,
      en_aula: personas
        ? personas.filter((p) => (p.rol === 'usuario' || !p.rol) && tel.length >= 7 && ultimos8(p.celular) === tel).map((p) => ({ nombre: p.nombre, usuario: p.usuario, vigente: !!p.vigente, hasta: p.hasta ?? null }))
        : null,
    };
  };
  // El pago que más cuenta: inscrito > datos > revisar > rechazado (y el más nuevo).
  const peso = (e: string) => ['rechazado', 'leyendo', 'revisar', 'datos', 'reservado', 'inscrito'].indexOf(e);
  for (const p of pagos) {
    if (p.linea_id && !veLinea(p.linea_id)) continue;
    const chat = p.conversacion_id ? chatPor.get(p.conversacion_id) : undefined;
    const clave = p.conversacion_id ?? `tel:${p.telefono}`;
    const c = salida.get(clave) ?? nuevo(clave, p.conversacion_id, p.telefono, chat?.contacto_nombre ?? null, p.linea_id ?? chat?.linea_id ?? null);
    const plan = planes.find((x) => x.id === p.aula?.plan);
    const grupo = grupos.find((g) => g.id === plan?.grupo_id);
    const club = p.club?.estudiantes?.[0];
    const resumen: PagoResumen = {
      id: p.id,
      estado: p.estado,
      monto: p.monto,
      alumno: p.aula?.alumno ?? club?.nombre ?? p.datos?.nombre ?? null,
      plan: nombrePlan(p.aula?.plan),
      grupo: grupo?.nombre ?? null,
      horario: grupo ? horarioGrupo(grupo) || null : club?.curso_texto ?? null,
      creado_en: p.creado_en,
    };
    if (!c.pago || peso(resumen.estado) > peso(c.pago.estado) || (peso(resumen.estado) === peso(c.pago.estado) && resumen.creado_en > c.pago.creado_en)) c.pago = resumen;
    salida.set(clave, c);
  }
  for (const id of new Set(conPalabras.map((m) => m.conversacion_id))) {
    if (salida.has(id)) continue;
    const chat = chatPor.get(id);
    if (chat) salida.set(id, nuevo(id, id, chat.contacto_telefono, chat.contacto_nombre, chat.linea_id));
  }
  return { curso: curso.nombre, candidatos: [...salida.values()] };
}

// La IA lee unos chats y dice, de cada uno, si dijo estar inscrito en el curso y con qué nivel y horario.
export async function leerInscritos(empresaId: string, cursoId: string, conversaciones: string[], desdeIso: string): Promise<{ ok: true; lecturas: Record<string, LecturaInscrito> } | { ok: false; mensaje: string }> {
  const { data: curso } = await db.from('siguelo_cursos').select('id, nombre, aula').eq('id', cursoId).eq('empresa_id', empresaId).maybeSingle();
  if (!curso) return { ok: false, mensaje: 'No encontré ese curso.' };
  const c = await configDeEmpresa(empresaId);
  if (!c) return { ok: false, mensaje: 'Para leer los chats hace falta la IA: carga tu clave en IA → Ajustes.' };
  // Solo chats de esta empresa.
  const { data: lineas } = await db.from('lineas_whatsapp').select('id').eq('empresa_id', empresaId);
  const { data: propias } = await db.from('conversaciones').select('id').in('id', conversaciones.slice(0, limitesRevisar.porPedido)).in('linea_id', (lineas || []).map((l) => l.id));
  const ids = (propias || []).map((x) => x.id);
  const { planes, grupos } = curso.aula ? await planesYGrupos(empresaId) : { planes: [], grupos: [] };
  const opciones = planes.map((p) => {
    const g = grupos.find((x) => x.id === p.grupo_id);
    return `- ${p.nombre}${g ? ` (grupo ${g.nombre}${horarioGrupo(g) ? `: ${horarioGrupo(g)}` : ''})` : ''}`;
  });
  // Desde unos días antes de la fecha elegida: lo que conversaron antes de pagar (el nivel, el horario).
  const antes = new Date(new Date(desdeIso).getTime() - 7 * 86_400_000).toISOString();
  const textos = await Promise.all(
    ids.map(async (id) => {
      const { data } = await db.from('mensajes').select('remitente, tipo, contenido, creado_en').eq('conversacion_id', id).gte('creado_en', antes).order('creado_en', { ascending: false }).limit(40);
      const lineasChat = [...(data || [])]
        .reverse()
        .map((m) => `${m.remitente === 'cliente' ? 'Cliente' : 'Nosotros'}: ${m.tipo === 'texto' && m.contenido?.trim() ? recortarTexto(m.contenido.trim(), 220) : `[${m.tipo}${m.contenido?.trim() ? `: ${recortarTexto(m.contenido.trim(), 80)}` : ''}]`}`);
      return { id, texto: lineasChat.join('\n') || '(sin mensajes)' };
    }),
  );
  const lecturas: Record<string, LecturaInscrito> = {};
  for (let i = 0; i < textos.length; i += limitesRevisar.porConsulta) {
    const grupo = textos.slice(i, i + limitesRevisar.porConsulta);
    const r = await llamar(c, [
      {
        role: 'system',
        content: `Lees chats de WhatsApp de un club de ajedrez con sus clientes. Para el curso "${curso.nombre}", anota de cada chat:
- "dijo": true si el cliente pagó o dijo que pagó o que ya se inscribió en ESTE curso (mandó el comprobante, "ya pagué", "ya deposité", "listo, inscrito"…); false si solo preguntó, si es otro curso o si no se sabe.
- "alumno": el nombre del alumno (el niño o la persona que va a pasar clases) si lo dijo; si no, "".
- "nivel": el nivel en el que se inscribió o que eligió (por ejemplo "Inicial", "Intermedio", "Avanzado", o lo que diga el chat: "recién empieza", "ya sabe mover las piezas"); "" si no se sabe.
- "horario": los días y la hora que eligió o que le dijimos (por ejemplo "sábados 10:00"); "" si no se sabe.
- "nota": algo importante en pocas palabras (por ejemplo "son 2 hermanos", "pagó la mitad", "pidió cambiar de horario"); "" si no hay.
No inventes: usa solo lo que dice el chat.${opciones.length ? `\n\nPLANES DEL CURSO (para reconocer el nivel y el horario):\n${opciones.join('\n')}` : ''}

Responde SOLO con JSON: {"c1": {"dijo": true, "alumno": "", "nivel": "", "horario": "", "nota": ""}, "c2": {…}} con una clave por cada chat.`,
      },
      { role: 'user', content: grupo.map((g, k) => `=== c${k + 1} ===\n${g.texto}`).join('\n\n') },
    ]);
    if (!r.ok) return Object.keys(lecturas).length ? { ok: true, lecturas } : { ok: false, mensaje: r.mensaje };
    const j = r.json as Record<string, Record<string, unknown> | undefined>;
    grupo.forEach((g, k) => {
      const x = j[`c${k + 1}`];
      if (!x || typeof x !== 'object') return;
      const txt = (v: unknown) => recortarTexto(String(v ?? '').trim(), 120);
      lecturas[g.id] = { dijo: x.dijo === true, alumno: txt(x.alumno), nivel: txt(x.nivel), horario: txt(x.horario), nota: txt(x.nota) };
    });
  }
  return { ok: true, lecturas };
}
