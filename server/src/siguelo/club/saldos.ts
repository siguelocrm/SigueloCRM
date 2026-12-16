import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { MIN, aMinutos, partes } from '../horario.js';
import { registrar } from '../registro.js';
import { LINEA_NO_CONECTADA } from '../ia/salida.js';
import { configClub, rpcVendedor, type ConfigClub } from './club.js';
import { contactoDe, lineaDeSucursal, pasarAGanada, telefonoDeCelular } from './avisos.js';

// Recordatorio de saldo pendiente (pedido del Director, 2026-12-11). Cada día que un hijo
// que debe tiene clase, al papá o mamá le llega, desde el número de su sucursal, un mensaje
// amable recordándole el saldo y que puede completarlo en oficinas o el día de su clase.
// Sale antes de la primera clase de ese día (ver horaDeEnvio) y se repite cada día de clase
// hasta que pague (quien se inscribe hoy con saldo, desde su siguiente clase). Quién debe y cuándo tiene clase lo dice tu sistema del club
// (crm_saldos_del_dia, con el permiso «Consultas del CRM»): no cuenta feriados, cursos
// congelados ni dados de baja. Un solo mensaje por familia y día (siguelo_ia_salida,
// referencia saldo_club:fecha:sucursal). Se activa con la sección 59 del SQL
// (siguelo_club_avisos.recordar_saldo); sin ella no manda nada.
// No hay tope de cantidad: la hora de envío solo dice desde cuándo; a todas las familias que
// les toca se las deja en la fila de una vez y salen una tras otra. Si el número estaba
// desconectado y no salió, se vuelve a dejar mientras su clase no empiece.

export type CursoConSaldo = { estudiante: string; numero: string | null; curso: string; dias: number[]; hora_inicio: string; saldo: number; clase_hoy: boolean };
export type FamiliaConSaldo = { celular: string; tutor: string | null; branch_id: string; sucursal: string; primera_clase: string; saldo: number; cursos: CursoConSaldo[] };

const REVISAR_CADA_MS = 10 * MIN; // la lista del día (cuando toca mandar, se vuelve a pedir al momento)
const listas = new Map<string, { leido: number; fecha: string; familias: FamiliaConSaldo[] }>();
const mandados = new Set<string>(); // empresa|teléfono|referencia ya dejados (para no preguntar cada minuto)
let avisoError = 0;

export function olvidarSaldos(): void {
  listas.clear();
  mandados.clear();
}

const enHora = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// Cuándo sale el recordatorio: hora y media antes de su primera clase del día, como tarde a las
// 10:00 y no antes de las 7:00. Clase 9:30 → 8:00; clase 15:00 → 10:00; clase 8:00 → 7:00.
export function horaDeEnvio(primeraClase: string): string {
  return enHora(Math.max(aMinutos('07:00'), Math.min(aMinutos('10:00'), aMinutos(primeraClase) - 90)));
}

const primerNombre = (n: string | null | undefined) => String(n || '').trim().split(/\s+/)[0] ?? '';
const monto = (n: number) => `Bs ${Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2)}`;
const hora = (hhmm: string) => hhmm.replace(/^0(\d)/, '$1');

export function mensajeSaldo(f: FamiliaConSaldo): string {
  const nombre = primerNombre(f.tutor);
  const lineas = f.cursos.map((k) => `• ${primerNombre(k.estudiante)} — ${k.curso}: ${monto(k.saldo)}`);
  return [
    `¡Hola${nombre ? ` ${nombre}` : ''}! 👋 Le saludamos de Club Infinity Chess (${f.sucursal}).`,
    '',
    `Le recordamos con cariño que tiene un saldo pendiente de *${monto(f.saldo)}*:`,
    ...lineas,
    '',
    `Puede completarlo pasando por nuestras oficinas o el día de su clase (hoy a las ${hora(f.primera_clase)}). 😊`,
    'Si ya lo pagó, por favor no tome en cuenta este mensaje. ¡Muchas gracias!',
  ].join('\n');
}

async function saldosDelDia(cfg: ConfigClub, fecha: string): Promise<FamiliaConSaldo[] | null> {
  try {
    const r = await rpcVendedor(cfg, 'crm_saldos_del_dia', { p_fecha: fecha });
    return Array.isArray(r?.familias) ? r.familias : [];
  } catch (err) {
    if (Date.now() - avisoError > 30 * MIN) console.error('Club: no se pudieron leer los saldos del día:', (err as Error).message);
    avisoError = Date.now();
    return null;
  }
}

const referencia = (fecha: string, f: FamiliaConSaldo) => `saldo_club:${fecha}:${f.branch_id}`;

async function yaSeMando(empresaId: string, telefono: string, ref: string): Promise<boolean> {
  const clave = `${empresaId}|${telefono}|${ref}`;
  if (mandados.has(clave)) return true;
  const { data, error } = await db.from('siguelo_ia_salida').select('estado, motivo').eq('empresa_id', empresaId).eq('telefono', telefono).eq('referencia', ref).limit(50);
  if (error) return true; // ante la duda, no manda (nunca dos veces)
  // Lo que no salió porque el número estaba desconectado no cuenta: se vuelve a dejar (mientras la clase no empiece).
  const filas = (data || []).filter((x) => !(x.estado === 'error' && x.motivo === LINEA_NO_CONECTADA));
  if (filas.some((x) => x.estado === 'enviado' || x.estado === 'cancelado')) mandados.add(clave);
  return filas.length > 0;
}

// Las familias a las que ya les toca (pasó su hora de envío y todavía no empezó la clase).
const lesToca = (familias: FamiliaConSaldo[], minutos: number) =>
  familias.filter((f) => f.primera_clase && minutos >= aMinutos(horaDeEnvio(f.primera_clase)) && minutos < aMinutos(f.primera_clase));

async function mandarUno(empresaId: string, fecha: string, f: FamiliaConSaldo): Promise<void> {
  const telefono = telefonoDeCelular(f.celular);
  if (telefono.length < 10) return;
  const ref = referencia(fecha, f);
  if (await yaSeMando(empresaId, telefono, ref)) return;
  const destino = await lineaDeSucursal(empresaId, f.branch_id, f.sucursal);
  if (!destino) return; // la sucursal no tiene un número de WhatsApp en el CRM
  const contacto = await contactoDe(empresaId, telefono, f.tutor?.trim() || null);
  const ahora = new Date().toISOString();
  const { error } = await db.from('siguelo_ia_salida').insert({
    empresa_id: empresaId,
    conversacion_id: null,
    contacto_id: contacto?.id ?? null,
    linea_id: destino.lineaId,
    telefono,
    origen: 'pago',
    referencia: ref,
    tipo: 'texto',
    contenido: mensajeSaldo(f),
    media_url: null,
    mimetype: null,
    estado: 'pendiente',
    aprobado: true,
    lote: randomUUID(),
    orden: 0,
    vence: ahora,
  });
  if (error) {
    console.error('Club: no se pudo dejar el recordatorio de saldo:', error.message);
    return;
  }
  // Es una familia del club: que no le lleguen mensajes de venta (reactivaciones, remarketing).
  const etapa = await pasarAGanada(empresaId, contacto, destino.negocio.embudo_id);
  const nombres = [...new Set(f.cursos.map((k) => primerNombre(k.estudiante)))].join(', ');
  await registrar(empresaId, contacto?.id ?? null, 'pago', `Recordatorio de saldo pendiente (${monto(f.saldo)}${nombres ? `, ${nombres}` : ''}) antes de su clase de las ${hora(f.primera_clase)}${etapa}.`);
}

// Cada minuto (en la vuelta de pagos): a quién le toca hoy su recordatorio.
export async function recordarSaldosClub(empresaId: string, zona = 'America/La_Paz'): Promise<void> {
  const { data: aj, error } = await db.from('siguelo_club_avisos').select('recordar_saldo').eq('empresa_id', empresaId).maybeSingle();
  if (error || !aj?.recordar_saldo) return; // sin la sección 59 del SQL, o apagado
  const cfg = await configClub(empresaId);
  if (!cfg) return;
  const p = partes(Date.now(), zona);
  let lista = listas.get(empresaId);
  if (!lista || lista.fecha !== p.fecha || Date.now() - lista.leido >= REVISAR_CADA_MS) {
    const familias = await saldosDelDia(cfg, p.fecha);
    if (!familias) return; // sin el permiso o el club no responde
    lista = { leido: Date.now(), fecha: p.fecha, familias };
    listas.set(empresaId, lista);
  }
  const pendientes = [];
  for (const f of lesToca(lista.familias, p.minutos)) if (!(await yaSeMando(empresaId, telefonoDeCelular(f.celular), referencia(p.fecha, f)))) pendientes.push(f);
  if (!pendientes.length) return;
  // Justo antes de mandar se pregunta de nuevo: si pagó hace un rato, ya no le llega.
  const frescas = await saldosDelDia(cfg, p.fecha);
  if (!frescas) return;
  listas.set(empresaId, { leido: Date.now(), fecha: p.fecha, familias: frescas });
  const siguen = new Set(lesToca(frescas, p.minutos).map((f) => `${f.celular}|${f.branch_id}`));
  for (const f of frescas) {
    if (!siguen.has(`${f.celular}|${f.branch_id}`)) continue;
    try {
      await mandarUno(empresaId, p.fecha, f);
    } catch (err) {
      console.error('Club: no se pudo mandar un recordatorio de saldo:', (err as Error).message);
    }
  }
}
