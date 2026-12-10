import type { NegocioRow, Pie } from './tipos.js';

// Quita tildes, mayúsculas, puntuación y emojis: sirve para comparar textos.
export const normalizarTexto = (s: string | null | undefined): string =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const pareceTelefono = (s: string): boolean => /^\+?[\d\s\-().]{7,}$/.test(s.trim());

// Primer nombre del contacto, o '' si solo tiene un número o no tiene letras.
export function primerNombre(nombre: string | null | undefined): string {
  const t = String(nombre || '').trim();
  if (!t || pareceTelefono(t) || !/\p{L}/u.test(t)) return '';
  return t.split(/\s+/)[0];
}

// Reemplaza {nombre}. Sin nombre, quita el campo junto con la coma o el espacio
// que lo acompañan: "Hola {nombre}, ¿cómo estás?" → "Hola, ¿cómo estás?"
export function aplicarNombre(texto: string, nombre: string | null | undefined): string {
  const t = String(texto || '');
  const n = primerNombre(nombre);
  if (n) return t.replace(/\{nombre\}/gi, n);
  const r = t
    .replace(/^(\s*)\{nombre\}\s*[,:;]?\s*/gim, '$1')
    .replace(/[ \t]+\{nombre\}(?=\s*[,.!?¡¿:;)]|\s*$)/gim, '')
    .replace(/\{nombre\}\s*[,:;]?\s*/gi, '');
  // Mayúscula inicial de cada línea que quedó en minúscula ("¡hola!" → "¡Hola!").
  return r.replace(/^(\s*[¡¿"“(]*)(\p{Ll})/gmu, (_m, a: string, b: string) => a + b.toUpperCase());
}

// Variables que se pueden usar en los textos, además de {nombre}. Salen de la
// ficha del negocio del número que envía (server/src/siguelo/negocios.ts);
// sin ficha, {sucursal} es el nombre del número en Conexiones.
export const VARIABLES = ['nombre', 'negocio', 'sucursal', 'direccion', 'horario'];

// Reemplaza {clave} por su valor y dice cuáles no se pudieron llenar
// ({nombre} lo resuelve aplicarNombre).
export function aplicarVariables(texto: string, variables: Record<string, string>): { texto: string; faltan: string[] } {
  const faltan: string[] = [];
  const r = String(texto || '').replace(/\{([\p{L}_]+)\}/gu, (marca, clave: string) => {
    const k = clave.toLowerCase();
    if (k === 'nombre') return marca;
    if (variables[k]?.trim()) return variables[k].trim();
    faltan.push(`{${k}}`);
    return marca;
  });
  return { texto: r, faltan };
}

const preparar = (variante: string, nombre: string | null | undefined, variables: Record<string, string>) => {
  const { texto, faltan } = aplicarVariables(variante, variables);
  return { texto: aplicarNombre(texto, nombre).trim(), faltan };
};

// Elige una variante al azar sin repetir la última que recibió esa persona
// (el último texto puede llevar el pie al final: se compara el comienzo).
// Una variante con una variable sin valor nunca sale; si no queda ninguna,
// devuelve texto vacío y cuáles faltan.
export function elegirVariante(
  variantes: string[],
  nombre: string | null | undefined,
  ultimoTexto: string | null | undefined,
  variables: Record<string, string> = {},
): { texto: string; faltan: string[] } {
  const preparadas = variantes.map((v) => preparar(v, nombre, variables)).filter((p) => p.texto);
  const textos = preparadas.filter((p) => !p.faltan.length).map((p) => p.texto);
  if (!textos.length) return { texto: '', faltan: [...new Set(preparadas.flatMap((p) => p.faltan))] };
  const ultimo = normalizarTexto(ultimoTexto);
  const candidatos = ultimo ? textos.filter((t) => !ultimo.startsWith(normalizarTexto(t))) : textos;
  const lista = candidatos.length ? candidatos : textos;
  return { texto: lista[Math.floor(Math.random() * lista.length)], faltan: [] };
}

// Pie de mensaje: una variante al azar al final de cada mensaje automático.
export function agregarPie(texto: string, pie: Pie | null | undefined, nombre: string | null | undefined, variables: Record<string, string> = {}): string {
  if (!pie?.activo) return texto;
  const variantes = (pie.variantes || []).map((v) => preparar(v, nombre, variables)).filter((p) => p.texto && !p.faltan.length);
  if (!variantes.length) return texto;
  return `${texto}\n\n${variantes[Math.floor(Math.random() * variantes.length)].texto}`;
}

// ---------- Emojis enteros ----------
// Un emoji ocupa dos "letras" en JavaScript; si un recorte lo parte por la mitad queda un medio
// emoji que OpenAI y Supabase rechazan ("failed to parse JSON value") y la IA se traba.

// Quita los medios emojis sueltos.
export const sinMedioEmoji = (t: string): string => t.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');

// Corta a n letras sin partir un emoji.
export function cortar(t: string, n: number): string {
  if (t.length <= n) return t;
  const s = t.slice(0, n);
  return /[\ud800-\udbff]$/.test(s) ? s.slice(0, -1) : s;
}

// Corta y agrega "…" (sin partir un emoji).
export const recortarTexto = (s: unknown, n: number): string => {
  const t = String(s ?? '').trim();
  return t.length > n ? `${cortar(t, n - 1)}…` : t;
};

// Limpia todos los textos de un pedido (para OpenAI): ningún medio emoji llega nunca.
export function limpiarTextos<T>(x: T): T {
  if (typeof x === 'string') return sinMedioEmoji(x) as T;
  if (Array.isArray(x)) return x.map(limpiarTextos) as T;
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, limpiarTextos(v)])) as T;
  return x;
}

// Un número como lo lee el cliente: 70000000 (sin 591 si es de Bolivia), o vacío.
export function telefonoParaCliente(crudo: string | null | undefined): string {
  const t = String(crudo || '').replace(/\D/g, '');
  if (t.length < 7) return '';
  // De Bolivia (con o sin 591, celular o fijo) va como se marca allá; de otro país, con +.
  return /^591\d{7,8}$/.test(t) ? t.slice(3) : t.length <= 8 ? t : `+${t}`;
}

export type Secretaria = { nombre: string; telefono: string };
type ConSecretarias = Pick<NegocioRow, 'secretaria_telefono' | 'secretaria_nombre' | 'secretarias'>;

// Las secretarias de una sucursal (la lista, o la de antes de la sección 57), con el número como lo lee el cliente.
export function secretariasDe(n: Partial<ConSecretarias> | null | undefined): Secretaria[] {
  const lista = Array.isArray(n?.secretarias) && n!.secretarias!.length ? n!.secretarias! : n?.secretaria_telefono ? [{ nombre: n.secretaria_nombre ?? '', telefono: n.secretaria_telefono }] : [];
  return lista
    .map((x) => ({ nombre: String(x?.nombre ?? '').trim(), telefono: telefonoParaCliente(x?.telefono) }))
    .filter((x) => x.telefono)
    .slice(0, 4);
}

// "Grecia (turno mañana) al 60605088 o Nilda (turno tarde) al 75924514"
export function textoSecretarias(n: Partial<ConSecretarias> | null | undefined): string {
  const lista = secretariasDe(n);
  const una = (x: Secretaria) => (x.nombre ? `${x.nombre} al ${x.telefono}` : `al ${x.telefono}`);
  if (lista.length <= 1) return lista.map(una).join('');
  return `${lista.slice(0, -1).map(una).join(', ')} o ${una(lista.at(-1)!)}`;
}

// Una sola persona: si el nombre ya dice su cargo ("Prof. Gustavo", "Encargado Luis"), no se la llama secretaria.
const CARGO = /^(prof|profe|profesor|profesora|lic|ing|dr|dra|director|directora|gerente|encargad[oa]|coordinador|coordinadora|responsable)\b/i;
function unaPersona(x: Secretaria, donde: string): string {
  return CARGO.test(x.nombre.trim()) ? `al ${x.nombre} al ${x.telefono}` : `a ${x.nombre}, la secretaria de ${donde}, al ${x.telefono}`;
}

// La línea que se agrega al "déjame consultarlo": así el cliente puede llamar o coordinar directo con
// la secretaria de la sucursal y no queda esperando. Vacío si el negocio no tiene secretaria.
export function lineaSecretaria(n: (Partial<ConSecretarias> & Pick<NegocioRow, 'nombre' | 'sucursal'>) | null | undefined, trato?: string): string {
  const lista = secretariasDe(n);
  if (!lista.length || !n) return '';
  const donde = n.sucursal?.trim() || n.nombre;
  const quien = lista.length > 1 ? `a la secretaria de ${donde}: ${textoSecretarias(n)}` : lista[0].nombre ? unaPersona(lista[0], donde) : `a la secretaria de ${donde} ${textoSecretarias(n)}`;
  return trato === 'usted' ? `📞 Si prefiere coordinarlo directo, puede llamar o escribir ${quien}.` : `📞 Si prefieres coordinarlo directo, puedes llamar o escribir ${quien}.`;
}
