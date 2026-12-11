import { MIN } from '../horario.js';
import { rpcVendedor, type ConfigClub } from './club.js';
import { textoDias } from './formato.js';
import type { ContenidoComprobante } from './comprobantePdf.js';

// Consultas del CRM a tu sistema del club (migración 20261211000000_consultas_crm
// del sistema). Solo funcionan si el Director marcó «Consultas del CRM de
// WhatsApp» en el vendedor con que se conecta el CRM; el sistema guarda cada
// consulta en su auditoría y solo muestra lo de las sucursales de ese vendedor.
// Si falta el permiso (o la migración), devuelven null y el CRM sigue como antes.

export type CursoDeHijo = {
  curso: string;
  sucursal: string | null;
  dias: number[] | null;
  hora_inicio: string | null;
  hora_fin: string | null;
  estado: string;
  fin: string | null;
  saldo: number;
};
export type HijoClub = { nombre: string; numero: string | null; estado: string; sucursal: string | null; cursos: CursoDeHijo[] };
export type FamiliaClub = { tutor: string | null; hijos: HijoClub[] };
export type ComprobanteClub = { id: string; numero: string; tipo: string; emitido_en: string; contenido: ContenidoComprobante };
export type ComprobantesClub = { comprobantes: ComprobanteClub[]; anulados: string[] };
export type ReciboClub =
  | { existe: false; numero: string }
  | {
      existe: true;
      numero: string;
      tipo: string;
      sucursal: string | null;
      emitido_en: string;
      total_pagado: number;
      saldo: number;
      tutor_celular: string | null;
      estudiantes: string[];
      cursos: string[];
      anulado: boolean;
    };

const SIN_PERMISO = /permiso de consultas del CRM|permission denied|Could not find the function|does not exist|PGRST202|42883|42501/i;
let avisado = 0;

// null = el club no da el permiso (o no tiene la función); otro error se lanza.
async function consultar<T>(cfg: ConfigClub, fn: string, args: Record<string, unknown>): Promise<T | null> {
  try {
    return (await rpcVendedor(cfg, fn, args)) as T;
  } catch (err) {
    const m = (err as Error).message;
    if (!SIN_PERMISO.test(m)) throw err;
    if (Date.now() - avisado > 30 * MIN) {
      avisado = Date.now();
      console.warn(`Club: el vendedor del CRM no tiene el permiso «Consultas del CRM» (${fn}): ${m}`);
    }
    return null;
  }
}

// Celular del chat (59170000001@s.whatsapp.net) → 70000001.
export function celularDeChat(telefono: string): string {
  const n = String(telefono || '').split('@')[0].replace(/\D/g, '');
  return n.length === 11 && n.startsWith('591') ? n.slice(3) : n;
}

const familias = new Map<string, { hasta: number; valor: FamiliaClub | null }>();
export function olvidarFamilias(): void {
  familias.clear();
}

// Los hijos (con sus cursos, horarios y saldo) del papá o mamá con ese celular. Se guarda 10 minutos.
export async function familiaPorCelular(cfg: ConfigClub, celular: string): Promise<FamiliaClub | null> {
  const clave = `${cfg.url}|${celular}`;
  const c = familias.get(clave);
  if (c && c.hasta > Date.now()) return c.valor;
  const valor = await consultar<FamiliaClub>(cfg, 'crm_estudiantes_por_celular', { p_celular: celular });
  const limpio = valor && Array.isArray(valor.hijos) && valor.hijos.length ? valor : null;
  familias.set(clave, { hasta: Date.now() + 10 * MIN, valor: limpio });
  return limpio;
}

export const comprobantesPorCelular = (cfg: ConfigClub, celular: string, desde: string) =>
  consultar<ComprobantesClub>(cfg, 'crm_comprobantes_por_celular', { p_celular: celular, p_desde: desde });

export type InscripcionClub = ComprobanteClub & { branch_id: string; registrado_en: string };
export const inscripcionesNuevas = (cfg: ConfigClub, desde: string) =>
  consultar<{ comprobantes: InscripcionClub[] }>(cfg, 'crm_inscripciones_nuevas', { p_desde: desde });

export const verificarRecibo = (cfg: ConfigClub, numero: string) => consultar<ReciboClub>(cfg, 'crm_verificar_recibo', { p_numero: numero });

const ESTADO_CURSO: Record<string, string> = {
  activo: 'al día',
  saldo: 'debe saldo',
  vencido: 'mensualidad vencida',
  congelado: 'congelado',
  baja: 'dado de baja',
};
const fechaCorta = (f: string | null) => (f && /^\d{4}-\d{2}-\d{2}/.test(f) ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : null);

// El texto para la IA con los hijos de este celular (cursos, horario, hasta cuándo pagó y saldo).
export function textoFamilia(f: FamiliaClub, moneda = 'Bs'): string {
  const lineas: string[] = [];
  if (f.tutor) lineas.push(`Papá, mamá o tutor: ${f.tutor}`);
  for (const h of f.hijos) {
    lineas.push(`- ${h.nombre}${h.sucursal ? ` (sucursal ${h.sucursal})` : ''}${h.estado && h.estado !== 'activo' ? ` · estudiante ${h.estado}` : ''}`);
    if (!h.cursos?.length) lineas.push('  · sin cursos vigentes');
    for (const k of h.cursos || []) {
      const horario = k.dias?.length && k.hora_inicio ? ` · ${textoDias(k.dias)} ${k.hora_inicio} a ${k.hora_fin}` : '';
      const fin = fechaCorta(k.fin);
      const saldo = Number(k.saldo) > 0 ? ` · saldo ${moneda} ${Number(k.saldo)}` : '';
      lineas.push(`  · ${k.curso}${k.sucursal && k.sucursal !== h.sucursal ? ` (en ${k.sucursal})` : ''}${horario} · ${ESTADO_CURSO[k.estado] ?? k.estado}${fin ? ` · pagado hasta ${fin}` : ''}${saldo}`);
    }
  }
  return lineas.join('\n');
}

let avisoFamilia = 0;
// Para la IA: lo que tu sistema sabe de los hijos de quien escribe ('' si no hay nada o no hay permiso).
export async function familiaParaIA(cfg: ConfigClub | null, telefono: string): Promise<string> {
  if (!cfg) return '';
  const celular = celularDeChat(telefono);
  if (celular.length < 7) return '';
  try {
    const f = await familiaPorCelular(cfg, celular);
    return f ? textoFamilia(f) : '';
  } catch (err) {
    if (Date.now() - avisoFamilia > 10 * MIN) console.error('Club: no se pudo leer la familia del cliente:', (err as Error).message);
    avisoFamilia = Date.now();
    return '';
  }
}
