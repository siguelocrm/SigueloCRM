// Comprobante del club en PDF: copia del generador del sistema del club
// (sistema-club-infinity-chess-gestion, src/lib/comprobante.ts, commit 804a68b),
// para que el CRM mande al cliente el mismo PDF que imprime la secretaria.
// Si allá cambia el diseño, hay que volver a copiarlo aquí.
import QRCode from 'qrcode';
import { LOGO_CLUB } from './logoClub.js';

type MetodoPago = 'efectivo' | 'qr';
type SucursalLocal = { nombre: string; ubicacion?: string | null; whatsapp?: string | null; telefonos: string[]; grupo_whatsapp?: string | null };
const PORTAL_PADRES = 'https://infinity-chess-gestion.pages.dev/padres';

function matrizQr(texto: string): boolean[][] {
  const qr = QRCode.create(texto, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  return Array.from({ length: n }, (_, fila) => Array.from({ length: n }, (_, col) => Boolean(qr.modules.get(fila, col))));
}


/**
 * Comprobantes (decisiones 3.1, 3.2 y 3.4): un solo comprobante por registro o
 * cobro, un ejemplar, guardado en el sistema. Se guarda TODO lo impreso
 * (`contenido`), así el PDF se vuelve a generar igual aunque después cambien
 * los datos. Funciona sin Internet.
 */

export type LineaComprobante = {
  estudiante: string;
  numeroInscrito: string;
  curso: string;
  /** "Lunes/Miércoles/Viernes 17:00 a 18:00" */
  grupo: string;
  periodoInicio: string;
  periodoFin: string;
  clases: number;
  total: number;
  pagadoAntes: number;
  pagadoAhora: number;
  saldo: number;
  /** Pago de esta línea (para avisar si después se anuló). */
  pagoId: string | null;
  /** Descuento sobre el precio sugerido (Bs; solo si se cobró menos). */
  descuento?: number;
  /** Precio normal del curso (costo real, sin paquete ni promoción). */
  precioNormal?: number;
  /** Beneficio por paquete (2 cursos, hermanos) o promoción: precio normal − sugerido (aparte del descuento). */
  beneficio?: number;
  /** Mes gratis por la promoción de vacaciones (2 meses + el 3.º gratis): lo que se ahorra (Bs). */
  promo?: number;
  /** Prorrateo: este mes tiene menos clases que uno completo (ej. 6 de 13). */
  prorrateo?: { clases: number; clasesMes: number };
};

/**
 * Campos de ahorro de una línea (2026-12-01): descuento a mano, beneficio por combo, mes
 * gratis de la promoción y prorrateo. `s` es el precio sugerido y `d` su desglose.
 */
export function ajustesComprobante(
  s: { gratis?: boolean; prorrateo?: { clases: number; clasesMes: number } } | undefined,
  d: { normal: number; beneficio: number; descuento: number },
): Pick<LineaComprobante, "descuento" | "precioNormal" | "beneficio" | "promo" | "prorrateo"> {
  return {
    ...(d.descuento > 0 ? { descuento: d.descuento } : {}),
    ...(d.beneficio > 0 ? (s?.gratis ? { precioNormal: d.normal, promo: d.beneficio } : { precioNormal: d.normal, beneficio: d.beneficio }) : {}),
    ...(s?.prorrateo ? { prorrateo: { clases: s.prorrateo.clases, clasesMes: s.prorrateo.clasesMes } } : {}),
  };
}

export type ArticuloComprobante = {
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  subtotal: number;
  /** Precio unitario normal (de la lista); si se cobró menos, el comprobante muestra la rebaja. */
  precioNormal?: number;
};

export type ContenidoComprobante = {
  version: 1;
  tipo: "inscripcion" | "pago" | "venta";
  numero: string;
  emitidoEn: string;
  sucursal: {
    nombre: string;
    direccion: string | null;
    whatsapp: string | null;
    telefonos: string[];
    /** Enlace del grupo de WhatsApp de la sucursal: sale como QR en inscripciones y ventas. */
    grupoWhatsapp?: string | null;
  };
  cobradoPor: string;
  metodo: MetodoPago;
  tutor: { nombre: string; celular: string } | null;
  lineas: LineaComprobante[];
  totalPagado: number;
  saldoTotal: number;
  /** Motivo del descuento (opcional). */
  motivoDescuento?: string;
  /** Ventas (Bloque 3.10): artículos vendidos, cliente y montos. */
  venta?: {
    ventaIds: string[];
    cliente: string;
    articulos: ArticuloComprobante[];
    totalVenta: number;
    pagadoAntes: number;
  };
};

export type DatosComprobante = { id: string; numero: string; branchId: string; emitidoEn: string; contenido: ContenidoComprobante };

const redondear = (n: number) => Math.round(n * 100) / 100;

export function nuevoContenido(opciones: {
  tipo: ContenidoComprobante["tipo"];
  numero: string;
  emitidoEn: string;
  sucursal: Pick<SucursalLocal, "nombre" | "ubicacion" | "whatsapp" | "telefonos" | "grupo_whatsapp">;
  cobradoPor: string;
  metodo: MetodoPago;
  tutor: ContenidoComprobante["tutor"];
  lineas: LineaComprobante[];
  /** Libros comprados en el mismo registro (se suman al pagado y al saldo). */
  compras?: { cliente: string; articulos: ArticuloComprobante[]; total: number; pagado: number };
  motivoDescuento?: string;
}): ContenidoComprobante {
  const compras = opciones.compras && opciones.compras.articulos.length > 0 ? opciones.compras : null;
  return {
    version: 1,
    tipo: opciones.tipo,
    numero: opciones.numero,
    emitidoEn: opciones.emitidoEn,
    sucursal: {
      nombre: opciones.sucursal.nombre,
      direccion: opciones.sucursal.ubicacion ?? null,
      whatsapp: opciones.sucursal.whatsapp ?? null,
      telefonos: opciones.sucursal.telefonos ?? [],
      ...(opciones.sucursal.grupo_whatsapp ? { grupoWhatsapp: opciones.sucursal.grupo_whatsapp } : {}),
    },
    cobradoPor: opciones.cobradoPor,
    metodo: opciones.metodo,
    tutor: opciones.tutor,
    lineas: opciones.lineas,
    totalPagado: redondear(opciones.lineas.reduce((a, l) => a + l.pagadoAhora, 0) + (compras?.pagado ?? 0)),
    saldoTotal: redondear(opciones.lineas.reduce((a, l) => a + l.saldo, 0) + (compras ? compras.total - compras.pagado : 0)),
    ...(descuentoTotal(opciones.lineas) > 0 && opciones.motivoDescuento?.trim() ? { motivoDescuento: opciones.motivoDescuento.trim() } : {}),
    ...(compras
      ? { venta: { ventaIds: [], cliente: compras.cliente, articulos: compras.articulos, totalVenta: redondear(compras.total), pagadoAntes: 0 } }
      : {}),
  };
}

/** Comprobante de una venta (o del cobro del saldo de ventas). */
export function nuevoContenidoVenta(opciones: {
  numero: string;
  emitidoEn: string;
  sucursal: Pick<SucursalLocal, "nombre" | "ubicacion" | "whatsapp" | "telefonos" | "grupo_whatsapp">;
  cobradoPor: string;
  metodo: MetodoPago;
  tutor: ContenidoComprobante["tutor"];
  ventaIds: string[];
  cliente: string;
  articulos: ArticuloComprobante[];
  totalVenta: number;
  pagadoAntes: number;
  pagadoAhora: number;
}): ContenidoComprobante {
  return {
    version: 1,
    tipo: "venta",
    numero: opciones.numero,
    emitidoEn: opciones.emitidoEn,
    sucursal: {
      nombre: opciones.sucursal.nombre,
      direccion: opciones.sucursal.ubicacion ?? null,
      whatsapp: opciones.sucursal.whatsapp ?? null,
      telefonos: opciones.sucursal.telefonos ?? [],
      ...(opciones.sucursal.grupo_whatsapp ? { grupoWhatsapp: opciones.sucursal.grupo_whatsapp } : {}),
    },
    cobradoPor: opciones.cobradoPor,
    metodo: opciones.metodo,
    tutor: opciones.tutor,
    lineas: [],
    totalPagado: redondear(opciones.pagadoAhora),
    saldoTotal: redondear(opciones.totalVenta - opciones.pagadoAntes - opciones.pagadoAhora),
    venta: {
      ventaIds: opciones.ventaIds,
      cliente: opciones.cliente,
      articulos: opciones.articulos,
      totalVenta: redondear(opciones.totalVenta),
      pagadoAntes: redondear(opciones.pagadoAntes),
    },
  };
}

/** Suma de los descuentos de las líneas (0 si no hubo). */
export function descuentoTotal(lineas: readonly LineaComprobante[]): number {
  return redondear(lineas.reduce((a, l) => a + (l.descuento ?? 0), 0));
}

/** Suma de los beneficios por paquete o promoción (0 si no hubo). */
export function beneficioTotal(lineas: readonly LineaComprobante[]): number {
  return redondear(lineas.reduce((a, l) => a + (l.beneficio ?? 0), 0));
}

/** Suma de los meses gratis por la promoción de vacaciones (0 si no hubo). */
export function promoTotal(lineas: readonly LineaComprobante[]): number {
  return redondear(lineas.reduce((a, l) => a + (l.promo ?? 0), 0));
}

/** Todo lo que ahorra la familia en los cursos: combo + mes gratis + descuento. */
export function ahorroTotal(lineas: readonly LineaComprobante[]): number {
  return redondear(beneficioTotal(lineas) + promoTotal(lineas) + descuentoTotal(lineas));
}

/** Artículo del comprobante (con su precio normal, para mostrar la rebaja si se cobró menos). */
export function articuloComprobante(descripcion: string, cantidad: number, precioUnitario: number, precioNormal?: number): ArticuloComprobante {
  return {
    descripcion,
    cantidad,
    precioUnitario,
    subtotal: redondear(cantidad * precioUnitario),
    ...(precioNormal !== undefined && precioNormal > precioUnitario ? { precioNormal } : {}),
  };
}

/** Rebaja de un artículo: (precio normal − precio cobrado) × cantidad (0 si no hubo). */
export function rebajaArticulo(a: ArticuloComprobante): number {
  return redondear(Math.max(0, ((a.precioNormal ?? a.precioUnitario) - a.precioUnitario) * a.cantidad));
}

/** Suma de las rebajas de los artículos (0 si no hubo). */
export function rebajaArticulos(articulos: readonly ArticuloComprobante[]): number {
  return redondear(articulos.reduce((a, x) => a + rebajaArticulo(x), 0));
}

/** ¿Algún pago o venta de este comprobante fue anulado después? */
export function tieneAnulados(c: ContenidoComprobante, anulados: Set<string>): boolean {
  return c.lineas.some((l) => l.pagoId !== null && anulados.has(l.pagoId)) || (c.venta?.ventaIds ?? []).some((id) => anulados.has(id));
}

// ---------------------------------------------------------------------------
// PDF (tamaño carta, una página)
// ---------------------------------------------------------------------------

export function bs(n: number): string {
  return `Bs ${n.toLocaleString("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fecha(f: string): string {
  const [a, m, d] = f.split("-");
  return `${d}/${m}/${a}`;
}

export function fechaHoraBolivia(iso: string): string {
  return new Intl.DateTimeFormat("es-BO", {
    timeZone: "America/La_Paz",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function logo(): Promise<string | null> {
  return Promise.resolve(LOGO_CLUB);
}

/** Genera el PDF. `anulados`: ids de pagos anulados después (se marca en el comprobante). */
export async function generarPdf(c: ContenidoComprobante, anulados: Set<string> = new Set()): Promise<Buffer> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "letter", compress: true });
  const ancho = doc.internal.pageSize.getWidth();
  const izq = 15;
  const der = ancho - 15;
  let y = 15;

  // Encabezado: logo + datos del comprobante y de la sucursal
  const imagen = await logo();
  if (imagen) doc.addImage(imagen, "PNG", izq, y, 46, 35);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(
    c.tipo === "inscripcion" ? "COMPROBANTE DE INSCRIPCIÓN" : c.tipo === "venta" ? "COMPROBANTE DE VENTA" : "COMPROBANTE DE PAGO",
    der,
    y + 5,
    { align: "right" },
  );
  doc.setFontSize(13);
  doc.text(`N.º ${c.numero}`, der, y + 12, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  const contacto = [
    `Fecha: ${fechaHoraBolivia(c.emitidoEn)}`,
    `Sucursal: ${c.sucursal.nombre}`,
    ...(c.sucursal.direccion ? [`Dirección: ${c.sucursal.direccion}`] : []),
    ...(c.sucursal.whatsapp ? [`WhatsApp: ${c.sucursal.whatsapp}`] : []),
    ...(c.sucursal.telefonos.length ? [`Teléfonos: ${c.sucursal.telefonos.join(" / ")}`] : []),
  ];
  contacto.forEach((t, k) => doc.text(t, der, y + 19 + k * 4.6, { align: "right" }));
  y = Math.max(y + 38, y + 19 + contacto.length * 4.6) + 2;
  doc.setDrawColor(30, 64, 175);
  doc.setLineWidth(0.6);
  doc.line(izq, y, der, y);
  y += 7;

  // Datos generales
  doc.setFontSize(10);
  const dato = (etiqueta: string, valor: string, x: number) => {
    doc.setFont("helvetica", "bold");
    doc.text(`${etiqueta}:`, x, y);
    const desplazamiento = doc.getTextWidth(`${etiqueta}:`) + 1.5;
    doc.setFont("helvetica", "normal");
    doc.text(valor, x + desplazamiento, y);
  };
  if (c.venta && c.lineas.length === 0) {
    dato("Cliente", c.venta.cliente, izq);
    y += 5.5;
  }
  if (c.tutor) dato("Padre/madre/tutor", `${c.tutor.nombre} — Cel. ${c.tutor.celular}`, izq);
  y += c.tutor ? 5.5 : 0;
  dato("Atendido por", c.cobradoPor, izq);
  dato("Método de pago", c.metodo === "efectivo" ? "Efectivo" : "QR", 125);
  y += 8;

  const tablaArticulos = (venta: NonNullable<ContenidoComprobante["venta"]>) => {
    // Tabla de artículos
    doc.setFillColor(239, 246, 255);
    doc.rect(izq, y - 4.5, der - izq, 7, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("Artículo", izq, y);
    doc.text("Cantidad", 135, y, { align: "right" });
    doc.text("Precio unitario", 165, y, { align: "right" });
    doc.text("Subtotal", der, y, { align: "right" });
    y += 6;
    doc.setFont("helvetica", "normal");
    for (const a of venta.articulos) {
      const texto = doc.splitTextToSize(a.descripcion, 100);
      doc.text(texto, izq, y);
      doc.text(String(a.cantidad), 135, y, { align: "right" });
      doc.text(bs(a.precioUnitario), 165, y, { align: "right" });
      doc.text(bs(a.subtotal), der, y, { align: "right" });
      // Si se cobró menos que el precio normal: el precio normal y la rebaja, debajo.
      const rebaja = rebajaArticulo(a);
      if (rebaja > 0) {
        doc.setTextColor(21, 128, 61);
        doc.text(`Normal ${bs(a.precioNormal ?? a.precioUnitario)}`, 165, y + 3.8, { align: "right" });
        doc.text(`Desc. -${bs(rebaja)}`, der, y + 3.8, { align: "right" });
        doc.setTextColor(0, 0, 0);
      }
      y += Math.max(texto.length, rebaja > 0 ? 2 : 1) * 3.8 + 2.5;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(izq, y - 2, der, y - 2);
      y += 2;
    }
    const anulada = venta.ventaIds.some((id) => anulados.has(id));
    if (anulada) {
      doc.setTextColor(185, 28, 28);
      doc.setFont("helvetica", "bold");
      doc.text("VENTA ANULADA", izq, y + 2);
      doc.setTextColor(0, 0, 0);
      doc.setFont("helvetica", "normal");
      y += 6;
    }
  };
  if (c.venta && c.lineas.length === 0) tablaArticulos(c.venta);

  // Tabla de cursos: anchos en mm (suman el ancho útil de la hoja carta).
  const columnas: { titulo: string[]; ancho: number; derecha?: boolean }[] = [
    { titulo: ["Estudiante"], ancho: 38 },
    { titulo: ["Curso y horario"], ancho: 46 },
    { titulo: ["Periodo"], ancho: 22 },
    { titulo: ["Clases"], ancho: 11, derecha: true },
    { titulo: ["Total"], ancho: 18, derecha: true },
    { titulo: ["Pagado", "antes"], ancho: 18, derecha: true },
    { titulo: ["Paga", "ahora"], ancho: 17, derecha: true },
    { titulo: ["Saldo"], ancho: 16, derecha: true },
  ];
  let x = izq;
  const pos = columnas.map((c) => {
    const inicio = x;
    x += c.ancho;
    return { inicio, fin: x - (c.derecha ? 0 : 2) };
  });
  const ancla = (k: number) => (columnas[k].derecha ? pos[k].fin : pos[k].inicio);
  const muchas = c.lineas.length > 8;
  const tam = muchas ? 7.5 : 8.5;
  const alto = tam * 0.42;
  if (c.lineas.length > 0) {
    doc.setFillColor(239, 246, 255);
    doc.rect(izq, y - 4.5, der - izq, 10, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(tam);
    columnas.forEach((col, k) => doc.text(col.titulo, ancla(k), y, { align: col.derecha ? "right" : "left" }));
    y += 9;
  }
  doc.setFont("helvetica", "normal");
  // Muchas líneas (ej. 3 hermanos con varios cursos y meses): si no entran, siguen en otra hoja.
  const altoHoja = doc.internal.pageSize.getHeight();
  const saltoSi = (alto: number) => {
    if (y + alto <= altoHoja - 12) return;
    doc.addPage();
    y = 18;
  };
  for (const l of c.lineas) {
    saltoSi(alto * 5 + 4);
    const anulado = l.pagoId !== null && anulados.has(l.pagoId);
    const celdas = [
      doc.splitTextToSize(`${l.estudiante} (${l.numeroInscrito})`, pos[0].fin - pos[0].inicio),
      doc.splitTextToSize(`${l.curso} — ${l.grupo}`, pos[1].fin - pos[1].inicio),
      [fecha(l.periodoInicio), `a ${fecha(l.periodoFin)}`],
    ];
    const filas = Math.max(...celdas.map((t) => t.length));
    celdas.forEach((texto, k) => doc.text(texto, ancla(k), y));
    [String(l.clases), bs(l.total), bs(l.pagadoAntes), bs(l.pagadoAhora), bs(l.saldo)].forEach((t, k) =>
      doc.text(t, ancla(k + 3), y, { align: "right" }),
    );
    if (anulado) {
      doc.setTextColor(185, 28, 28);
      doc.text("PAGO ANULADO", ancla(6), y + alto + 0.8, { align: "right" });
      doc.setTextColor(0, 0, 0);
    }
    // Debajo del total: precio normal, beneficio por paquete/promoción y descuento a mano.
    const notas = [
      ...((l.beneficio ?? 0) > 0 || (l.promo ?? 0) > 0 ? [`Normal ${bs(l.precioNormal ?? l.total)}`] : []),
      ...((l.beneficio ?? 0) > 0 ? [`Benef. -${bs(l.beneficio ?? 0)}`] : []),
      ...((l.promo ?? 0) > 0 ? ["¡MES GRATIS!", `Promo -${bs(l.promo ?? 0)}`] : []),
      ...((l.descuento ?? 0) > 0 ? [`Desc. -${bs(l.descuento ?? 0)}`] : []),
      ...(l.prorrateo ? [`Prorr. ${l.prorrateo.clases}/${l.prorrateo.clasesMes} cl.`] : []),
    ];
    doc.setTextColor(21, 128, 61);
    notas.forEach((t, k) => doc.text(t, ancla(4), y + alto * (k + 1) + 0.8, { align: "right" }));
    doc.setTextColor(0, 0, 0);
    y += Math.max(filas, anulado ? 2 : 1, notas.length + 1) * alto + 2.5;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(izq, y - 2, der, y - 2);
    y += 2;
  }

  // Libros comprados en el mismo registro: debajo de los cursos.
  if (c.venta && c.lineas.length > 0) {
    saltoSi(30);
    y += 4;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text("Libros y artículos comprados", izq, y);
    y += 6;
    tablaArticulos(c.venta);
  }

  // Totales
  y += 3;
  doc.setDrawColor(30, 64, 175);
  doc.setLineWidth(0.4);
  const combinado = !!c.venta && c.lineas.length > 0;
  // Precio normal (costo real) − beneficio por combo/promoción − descuento = total de los cursos.
  const hayAjustes = descuentoTotal(c.lineas) > 0 || beneficioTotal(c.lineas) > 0 || promoTotal(c.lineas) > 0;
  const totalCursos = bs(c.lineas.reduce((a, l) => a + l.total, 0));
  // Artículos cobrados a menos de su precio normal: precio normal − rebaja = total de la venta.
  const rebaja = c.venta ? rebajaArticulos(c.venta.articulos) : 0;
  const filasRebaja = (normal: string, descuento: string): [string, string][] =>
    rebaja > 0 && c.venta
      ? [
          [normal, bs(c.venta.articulos.reduce((a, x) => a + x.subtotal, 0) + rebaja)],
          [descuento, `-${bs(rebaja)}`],
        ]
      : [];
  const filasTotales: [string, string][] = [
    ...(hayAjustes
      ? ([
          [combinado ? "Cursos a precio normal:" : "Precio normal:", bs(c.lineas.reduce((a, l) => a + (l.precioNormal ?? l.total + (l.descuento ?? 0)), 0))],
          ...(beneficioTotal(c.lineas) > 0 ? [["Beneficio por combo:", `-${bs(beneficioTotal(c.lineas))}`]] : []),
          ...(promoTotal(c.lineas) > 0 ? [["Promoción (mes gratis):", `-${bs(promoTotal(c.lineas))}`]] : []),
          ...(descuentoTotal(c.lineas) > 0 ? [["Descuento:", `-${bs(descuentoTotal(c.lineas))}`]] : []),
        ] as [string, string][])
      : []),
    ...(combinado
      ? ([
          ["Total cursos:", totalCursos],
          ...filasRebaja("Artículos a precio normal:", "Descuento en artículos:"),
          ["Total libros/artículos:", bs(c.venta!.totalVenta)],
        ] as [string, string][])
      : hayAjustes
        ? ([["Total:", totalCursos]] as [string, string][])
        : []),
    ...(c.venta && !combinado ? ([...filasRebaja("Precio normal:", "Descuento:"), ["Total de la venta:", bs(c.venta.totalVenta)]] as [string, string][]) : []),
    ...(c.venta && c.venta.pagadoAntes > 0 ? ([["Pagado antes:", bs(c.venta.pagadoAntes)]] as [string, string][]) : []),
    ["Pagado ahora:", `${bs(c.totalPagado)} (${c.metodo === "efectivo" ? "Efectivo" : "QR"})`],
    ["Saldo pendiente:", bs(c.saldoTotal)],
  ];
  // Códigos QR a la izquierda de los totales: el grupo de WhatsApp de la sucursal y el portal para
  // padres (en todos los comprobantes, para unirse y entrar rápido).
  const altoTotales = 5 + filasTotales.length * 7;
  // Totales, ahorro y pie juntos: si no entran en lo que queda de la hoja, pasan a la siguiente.
  saltoSi(Math.max(16 + filasTotales.length * 7, 26 + 22) + (ahorroTotal(c.lineas) > 0 ? 10 : 0) + 16);
  const qrs: { enlace: string; titulo: string; detalle: string; color: [number, number, number] }[] = [
    ...(c.sucursal.grupoWhatsapp
      ? [{ enlace: c.sucursal.grupoWhatsapp, titulo: "Grupo de WhatsApp", detalle: `Únete al grupo de ${c.sucursal.nombre}.`, color: [21, 128, 61] as [number, number, number] }]
      : []),
    { enlace: PORTAL_PADRES, titulo: "Portal para padres", detalle: "Pagos, avisos, licencias y comprobantes.", color: [29, 78, 216] },
  ];
  const ladoQr = 26;
  qrs.forEach((q, k) => {
    const x = izq + k * 47;
    const matriz = matrizQr(q.enlace);
    const celda = ladoQr / matriz.length;
    doc.setFillColor(0, 0, 0);
    matriz.forEach((fila, f) => fila.forEach((negro, n) => negro && doc.rect(x + n * celda, y + f * celda, celda, celda, "F")));
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(...q.color);
    doc.text(q.titulo, x, y + ladoQr + 4);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(doc.splitTextToSize(`${q.detalle} Escanea con la cámara del celular.`, 44), x, y + ladoQr + 7.5);
    doc.setTextColor(0, 0, 0);
  });
  doc.roundedRect(110, y, der - 110, altoTotales, 2, 2);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  filasTotales.forEach(([etiqueta, valor], k) => {
    doc.text(etiqueta, 114, y + 7 + k * 7);
    doc.text(valor, der - 4, y + 7 + k * 7, { align: "right" });
  });
  y += Math.max(16 + filasTotales.length * 7, ladoQr + 22);
  // ¡Lo que ahorra la familia! (combo + mes gratis + descuento), bien visible (pedido del Director, 2026-12-01).
  const ahorro = ahorroTotal(c.lineas);
  if (ahorro > 0) {
    doc.setFillColor(220, 252, 231);
    doc.roundedRect(110, y - 8, der - 110, 9, 2, 2, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(21, 128, 61);
    doc.text("¡Su familia ahorra:", 114, y - 2);
    doc.text(bs(ahorro), der - 4, y - 2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 10;
  }
  if (descuentoTotal(c.lineas) > 0 && c.motivoDescuento) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(`Motivo del descuento: ${c.motivoDescuento}`, der, y - 6, { align: "right" });
    y += 4;
  }

  // Pie
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text("Gracias por confiar en Club Infinity Chess.", ancho / 2, y, { align: "center" });
  doc.text("Comprobante interno (no es factura). Consérvelo para cualquier consulta.", ancho / 2, y + 5, { align: "center" });
  if (tieneAnulados(c, anulados)) {
    doc.setTextColor(185, 28, 28);
    doc.setFont("helvetica", "bold");
    doc.text("Atención: uno o más pagos de este comprobante fueron ANULADOS después de emitirlo.", ancho / 2, y + 11, { align: "center" });
  }
  return Buffer.from(doc.output("arraybuffer"));
}

/**
 * Completa el enlace del grupo de WhatsApp con el que la sucursal tiene HOY, si el
 * comprobante no lo guardó (se hizo antes de configurarlo). La sucursal se reconoce por
 * su nombre (y, si hay dos con el mismo nombre, también por su WhatsApp y dirección).
 */
export function conGrupoActual(
  c: ContenidoComprobante,
  sucursales: readonly Pick<SucursalLocal, "nombre" | "whatsapp" | "ubicacion" | "grupo_whatsapp">[],
): ContenidoComprobante {
  if (c.sucursal.grupoWhatsapp) return c;
  const mismas = sucursales.filter((s) => s.nombre === c.sucursal.nombre);
  const s =
    mismas.length > 1
      ? mismas.find((x) => (x.whatsapp ?? null) === c.sucursal.whatsapp && (x.ubicacion ?? null) === c.sucursal.direccion)
      : mismas[0];
  return s?.grupo_whatsapp ? { ...c, sucursal: { ...c.sucursal, grupoWhatsapp: s.grupo_whatsapp } } : c;
}

/** Celular boliviano para WhatsApp (8 números → con 591 adelante). */
export function numeroWhatsapp(celular: string): string {
  const n = celular.replace(/\D/g, "");
  return n.length === 8 ? `591${n}` : n;
}

const primerNombre = (n: string) => n.trim().split(/\s+/)[0] ?? "";

/** "Juan", "Juan y Ana" o "Juan, Ana y Luis": los estudiantes del comprobante (por su primer nombre). */
function nombresEstudiantes(c: ContenidoComprobante): string {
  const completos = c.lineas.length
    ? c.lineas.map((l) => l.estudiante)
    : c.tutor && c.venta
      ? [c.venta.cliente.replace(/\s*\(.*\)\s*$/, "")]
      : [];
  const nombres = [...new Set(completos.map(primerNombre).filter(Boolean))];
  if (nombres.length === 0) return "su hijo/a";
  return nombres.length === 1 ? nombres[0] : `${nombres.slice(0, -1).join(", ")} y ${nombres.at(-1)}`;
}

/**
 * Mensaje para el padre/madre con el resumen del comprobante y el enlace a su portal
 * (pedido del Director, 2026-10-21). Va como descripción del PDF al compartirlo y
 * cierra felicitando a la familia en lugar de un simple "gracias".
 */
export function mensajeWhatsapp(c: ContenidoComprobante): string {
  const saludo = `Hola${c.tutor ? ` ${primerNombre(c.tutor.nombre)}` : ""}, le enviamos su comprobante N.º ${c.numero} de Club Infinity Chess (${c.sucursal.nombre}).`;
  const ahorro = ahorroTotal(c.lineas);
  const montos = `Pagado: ${bs(c.totalPagado)}${c.saldoTotal > 0 ? ` · Saldo pendiente: ${bs(c.saldoTotal)}` : ""}.${ahorro > 0 ? ` ¡Su familia ahorra ${bs(ahorro)}!` : ""}`;
  const nombres = nombresEstudiantes(c);
  const felicitacion =
    c.tipo === "inscripcion"
      ? `¡Felicidades por dar este paso tan importante en el aprendizaje de ${nombres}! 🎉 Será un gusto acompañarlos en este camino.`
      : `¡Felicidades por seguir apostando por el aprendizaje de ${nombres}! 🎉`;
  return [saludo, montos, `También puede verlo y descargarlo en su portal (ingrese con su celular): ${PORTAL_PADRES}?ver=pagos`, felicitacion].join("\n");
}

/** Enlace para abrir el chat de WhatsApp del padre/madre (su número) con el mensaje listo. */
export function enlaceWhatsapp(c: ContenidoComprobante, texto = mensajeWhatsapp(c)): string {
  const numero = c.tutor ? numeroWhatsapp(c.tutor.celular) : "";
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}

/** Saludo corto para abrir el chat de un número nuevo antes de mandarle el PDF. */
export function saludoWhatsapp(c: ContenidoComprobante): string {
  return `Hola${c.tutor ? ` ${primerNombre(c.tutor.nombre)}` : ""} 👋, le escribimos de Club Infinity Chess (${c.sucursal.nombre}) para enviarle su comprobante N.º ${c.numero}.`;
}
