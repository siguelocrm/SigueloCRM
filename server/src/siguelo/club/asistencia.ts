import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { MIN, aMinutos, partes } from '../horario.js';
import { registrar } from '../registro.js';
import { LINEA_NO_CONECTADA } from '../ia/salida.js';
import { configClub, rpcVendedor, type ConfigClub } from './club.js';
import { contactoDe, lineaDeSucursal, pasarAGanada, telefonoDeCelular } from './avisos.js';

// Dos avisos que salen de la asistencia y las mensualidades de tu sistema del club (pedido del
// Director, 2026-12-29). Los dos salen del número de WhatsApp de la sucursal y se encienden por
// separado en siguelo_club_avisos (sección 61 del SQL, que los enciende; textos aprobados por el Director).
//
// 1. Faltas seguidas (avisar_faltas): cuando un estudiante falta 3 clases seguidas (en las listas
//    que llamaron el personal o el profesor), a su papá o mamá le llega un mensaje amable. La
//    licencia no es falta (no cuenta ni corta la racha). Una sola vez por racha: si vuelve a
//    clases y luego falta otras 3, se avisa otra vez. Lo dice crm_faltas_seguidas.
// 2. Fin de mensualidad al profesor (avisar_profesores): cuando a uno de sus estudiantes le quedan
//    3 días o 3 clases (o menos) y todavía no renovó, al profesor le llega un mensaje para que revise
//    su avance. Una sola vez por estudiante y mensualidad; varios del mismo día van juntos en un
//    solo mensaje por profesor. Lo dice crm_avisos_profesores.
//
// Salen de 8:00 a 20:00 (lo que se anota más tarde sale al día siguiente a las 8:00).

export type FaltasSeguidas = {
  enrollment_id: string;
  racha_desde: string;
  faltas: number;
  fechas: string[];
  estudiante: string;
  numero: string | null;
  curso: string;
  dias: number[];
  hora_inicio: string;
  branch_id: string;
  sucursal: string;
  celular: string;
  tutor: string | null;
};
export type EstudiantePorTerminar = {
  period_id: string;
  enrollment_id: string;
  estudiante: string;
  curso: string;
  dias: number[];
  hora_inicio: string;
  hora_fin: string;
  fin: string;
  clases_que_quedan: number;
};
export type AvisoProfesor = { profesor_id: string; profesor: string; celular: string; branch_id: string; sucursal: string; estudiantes: EstudiantePorTerminar[] };

const REVISAR_CADA_MS = 15 * MIN;
const DESDE = '08:00';
const HASTA = '20:00';
const revisado = new Map<string, number>(); // empresa|tipo → última revisión
const mandados = new Set<string>(); // empresa|teléfono|referencia ya dejados
let avisoError = 0;

export function olvidarAsistencia(): void {
  revisado.clear();
  mandados.clear();
}

const primerNombre = (n: string | null | undefined) => String(n || '').trim().split(/\s+/)[0] ?? '';
const DIAS = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const CORTOS = ['', 'Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
const hora = (hhmm: string) => hhmm.replace(/^0(\d)/, '$1');
const diaSemana = (f: string) => {
  const d = new Date(`${f}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
// "2027-01-08" → "viernes 8/1"
export const fechaCorta = (f: string) => `${DIAS[diaSemana(f)]} ${Number(f.slice(8, 10))}/${Number(f.slice(5, 7))}`;

export function mensajeFaltas(f: FaltasSeguidas): string {
  const nombre = primerNombre(f.tutor);
  const hijo = primerNombre(f.estudiante);
  const dias = f.fechas.slice(-f.faltas).map(fechaCorta);
  const cuando = dias.length > 1 ? `${dias.slice(0, -1).join(', ')} y ${dias.at(-1)}` : dias[0];
  return [
    `¡Hola${nombre ? ` ${nombre}` : ''}! 👋 Le saludamos de Club Infinity Chess (${f.sucursal}).`,
    '',
    `Notamos que ${hijo} faltó a sus últimas *${f.faltas} clases* de ${f.curso} (${cuando}) y le extrañamos mucho. 😊`,
    '¿Está todo bien? Si necesita algo o tiene alguna consulta, puede escribirnos por aquí.',
    `¡Le esperamos en su próxima clase de las ${hora(f.hora_inicio)}!`,
  ].join('\n');
}

export function mensajeProfesor(a: AvisoProfesor): string {
  const lineas = a.estudiantes.map((e) => {
    const dias = [...e.dias].sort((x, y) => x - y).map((d) => CORTOS[d] ?? '?').join('/');
    const quedan = e.clases_que_quedan === 1 ? 'le queda 1 clase' : `le quedan ${e.clases_que_quedan} clases`;
    return `• ${e.estudiante} — ${e.curso} (${dias} ${hora(e.hora_inicio)}): termina el ${fechaCorta(e.fin)}, ${quedan}`;
  });
  const uno = a.estudiantes.length === 1;
  return [
    `¡Hola profe ${primerNombre(a.profesor)}! 👋 Le escribimos de Club Infinity Chess (${a.sucursal}).`,
    '',
    uno ? 'Este estudiante está por terminar su mensualidad:' : 'Estos estudiantes están por terminar su mensualidad:',
    ...lineas,
    '',
    uno ? 'Por favor revise su avance antes de que termine. ¡Gracias por su trabajo! 🙌' : 'Por favor revise el avance de cada uno antes de que terminen. ¡Gracias por su trabajo! 🙌',
  ].join('\n');
}

async function consultar<T>(cfg: ConfigClub, fn: string, fecha: string, campo: string): Promise<T[] | null> {
  try {
    const r = await rpcVendedor(cfg, fn, { p_fecha: fecha });
    return Array.isArray(r?.[campo]) ? r[campo] : [];
  } catch (err) {
    if (Date.now() - avisoError > 30 * MIN) console.error(`Club: no se pudo consultar ${fn}:`, (err as Error).message);
    avisoError = Date.now();
    return null;
  }
}

/** Lo ya dejado para ese teléfono con esa referencia (lo que no salió porque el número estaba desconectado no cuenta). */
async function yaSeMando(empresaId: string, telefono: string, ref: string): Promise<boolean> {
  const clave = `${empresaId}|${telefono}|${ref}`;
  if (mandados.has(clave)) return true;
  const { data, error } = await db.from('siguelo_ia_salida').select('estado, motivo').eq('empresa_id', empresaId).eq('telefono', telefono).eq('referencia', ref).limit(50);
  if (error) return true; // ante la duda, no manda (nunca dos veces)
  const filas = (data || []).filter((x) => !(x.estado === 'error' && x.motivo === LINEA_NO_CONECTADA));
  if (filas.length) mandados.add(clave);
  return filas.length > 0;
}

/** Mensualidades ya avisadas a ese profesor (están en la referencia: aviso_prof:fecha:id1,id2…). */
async function yaAvisadas(empresaId: string, telefono: string): Promise<Set<string> | null> {
  const { data, error } = await db
    .from('siguelo_ia_salida')
    .select('referencia, estado, motivo')
    .eq('empresa_id', empresaId)
    .eq('telefono', telefono)
    .like('referencia', 'aviso_prof:%')
    .limit(1000);
  if (error) return null;
  const ids = new Set<string>();
  for (const x of data || []) {
    if (x.estado === 'error' && x.motivo === LINEA_NO_CONECTADA) continue;
    for (const id of String(x.referencia).split(':')[2]?.split(',') ?? []) if (id) ids.add(id);
  }
  return ids;
}

async function dejar(empresaId: string, d: { lineaId: string; telefono: string; contactoId: string | null; ref: string; texto: string }): Promise<boolean> {
  const ahora = new Date().toISOString();
  const { error } = await db.from('siguelo_ia_salida').insert({
    empresa_id: empresaId,
    conversacion_id: null,
    contacto_id: d.contactoId,
    linea_id: d.lineaId,
    telefono: d.telefono,
    origen: 'pago',
    referencia: d.ref,
    tipo: 'texto',
    contenido: d.texto,
    media_url: null,
    mimetype: null,
    estado: 'pendiente',
    aprobado: true,
    lote: randomUUID(),
    orden: 0,
    vence: ahora,
  });
  if (error) console.error('Club: no se pudo dejar el aviso:', error.message);
  return !error;
}

async function avisarFaltas(empresaId: string, cfg: ConfigClub, fecha: string): Promise<void> {
  const avisos = await consultar<FaltasSeguidas>(cfg, 'crm_faltas_seguidas', fecha, 'avisos');
  if (!avisos) return;
  for (const f of avisos) {
    const telefono = telefonoDeCelular(f.celular);
    if (telefono.length < 10) continue;
    const ref = `faltas_club:${f.enrollment_id}:${f.racha_desde}`;
    if (await yaSeMando(empresaId, telefono, ref)) continue;
    const destino = await lineaDeSucursal(empresaId, f.branch_id, f.sucursal);
    if (!destino) continue; // la sucursal no tiene un número de WhatsApp en el CRM
    const contacto = await contactoDe(empresaId, telefono, f.tutor?.trim() || null);
    if (!(await dejar(empresaId, { lineaId: destino.lineaId, telefono, contactoId: contacto?.id ?? null, ref, texto: mensajeFaltas(f) }))) continue;
    mandados.add(`${empresaId}|${telefono}|${ref}`);
    const etapa = await pasarAGanada(empresaId, contacto, destino.negocio.embudo_id);
    await registrar(empresaId, contacto?.id ?? null, 'pago', `Aviso de ${f.faltas} faltas seguidas de ${primerNombre(f.estudiante)} en ${f.curso}${etapa}.`);
  }
}

async function avisarProfesores(empresaId: string, cfg: ConfigClub, fecha: string): Promise<void> {
  const profes = await consultar<AvisoProfesor>(cfg, 'crm_avisos_profesores', fecha, 'profesores');
  if (!profes) return;
  for (const a of profes) {
    const telefono = telefonoDeCelular(a.celular);
    if (telefono.length < 10) continue;
    const ya = await yaAvisadas(empresaId, telefono);
    if (!ya) continue;
    const nuevos = a.estudiantes.filter((e) => !ya.has(e.period_id));
    if (!nuevos.length) continue;
    const destino = await lineaDeSucursal(empresaId, a.branch_id, a.sucursal);
    if (!destino) continue;
    const ref = `aviso_prof:${fecha}:${nuevos.map((e) => e.period_id).join(',')}`;
    // El profesor no es un cliente: queda como contacto (con su nombre), sin pasar por las etapas de venta.
    const contacto = await contactoDe(empresaId, telefono, a.profesor?.trim() ? `Profe ${a.profesor.trim()}` : null);
    if (!(await dejar(empresaId, { lineaId: destino.lineaId, telefono, contactoId: contacto?.id ?? null, ref, texto: mensajeProfesor({ ...a, estudiantes: nuevos }) }))) continue;
    const etapa = await pasarAGanada(empresaId, contacto, destino.negocio.embudo_id);
    await registrar(empresaId, contacto?.id ?? null, 'pago', `Aviso al profesor: ${nuevos.length === 1 ? '1 estudiante está' : `${nuevos.length} estudiantes están`} por terminar su mensualidad (${nuevos.map((e) => primerNombre(e.estudiante)).join(', ')})${etapa}.`);
  }
}

// Cada minuto (en la vuelta de pagos); consulta al club cada 15 minutos, de 8:00 a 20:00.
export async function avisosAsistenciaClub(empresaId: string, zona = 'America/La_Paz'): Promise<void> {
  const { data: aj, error } = await db.from('siguelo_club_avisos').select('avisar_faltas, avisar_profesores').eq('empresa_id', empresaId).maybeSingle();
  if (error || !aj || (!aj.avisar_faltas && !aj.avisar_profesores)) return; // sin la sección 61 del SQL, o apagados
  const p = partes(Date.now(), zona);
  if (p.minutos < aMinutos(DESDE) || p.minutos >= aMinutos(HASTA)) return;
  if (Date.now() - (revisado.get(empresaId) ?? 0) < REVISAR_CADA_MS) return;
  revisado.set(empresaId, Date.now());
  const cfg = await configClub(empresaId);
  if (!cfg) return;
  if (aj.avisar_faltas) await avisarFaltas(empresaId, cfg, p.fecha);
  if (aj.avisar_profesores) await avisarProfesores(empresaId, cfg, p.fecha);
}
