// Tipos del seguimiento automático (SígueloCRM), según database/siguelo.sql.
// Van aparte de types/dominio.ts (el del curso) para no mezclar archivos.

export type Paso = { horas: number; variantes: string[] };
export type Modo = 'origen' | 'encadenado';
export type Secuencia = { activa: boolean; modo: Modo; pasos: Paso[] };
export type AlTerminar = { etapa_id: string | null; dias: number };
export type Pie = { activo: boolean; variantes: string[] };

export type TipoSecuencia = 'rec' | 'react';

// Fase 4: citas y sus mensajes.
export type PasoCita = { ref: 'inicio' | 'fin'; horas: number; variantes: string[] };
export type ConfigCitas = { activa: boolean; desde: string; hasta: string; max_atraso_min: number; pasos: PasoCita[] };
export type CitaRow = { id: string; empresa_id: string; contacto_id: string; inicio: string; fin: string; nota: string | null; estado: 'agendada' | 'cancelada'; paso: number; creado_en: string; actualizado_en: string };

// Estado de cada contacto. Los tiempos van en milisegundos (Date.now()).
export type EstadoRec = {
  etapa_id: string;
  origen: number;
  paso: number;
  ultimo_envio: number | null;
  // Ya estaba en la etapa antes de activar el seguimiento: no recibe recordatorios.
  previo?: boolean;
};
export type EstadoReact = {
  etapa_id: string;
  activo: boolean;
  ciclo: number;
  inicio: number;
  origen: number;
  paso: number;
  ultimo_envio: number | null;
};

export type AjustesNumero = { maximo_diario?: number | null; pausa_min_seg?: number | null; pausa_max_seg?: number | null; pausado?: boolean };

export type AjustesRow = {
  empresa_id: string;
  activo: boolean;
  activado_en: string | null;
  pausado: boolean;
  motivo_pausa: string | null;
  zona_horaria: string;
  hora_inicio: string;
  hora_fin: string;
  pausa_min_seg: number;
  pausa_max_seg: number;
  maximo_diario: number;
  // Límites y pausa de cada número (sección 47): lo que no tenga, usa los generales.
  por_numero?: Record<string, AjustesNumero> | null;
  min_entre_misma_persona_min: number;
  no_recordar_si_escribio_horas: number;
  atraso_max_reactivacion_horas: number;
  ciclos_reactivacion_cada_horas: number;
  pie: Pie;
  // Fase 4: "stop" (sin la Fase 4 pegada, no viene).
  stop?: Stop | null;
  citas?: ConfigCitas | null;
  // La IA adapta cada recordatorio y reactivación a la conversación.
  adaptar?: Adaptar | null;
  actualizado_en: string;
};
export type Stop = { activo: boolean; palabras: string[]; parecidas: string[]; respuesta: string };
export type PalabrasEtapa = { cliente: string[]; parecidas: string[]; tuyas: string[]; respuesta: string };
export type Revisar = { etapa_id: string; texto: string; ts: number };
export type Deshacer = { etapa_antes: string; desde_antes: string | null; descripcion: string; ts: number };

export type EtapaConfigRow = {
  id: string;
  etapa_id: string;
  empresa_id: string;
  // Fase de negocios por número: textos propios de un negocio. null = los de todos.
  negocio_id: string | null;
  recordatorios: Secuencia;
  reactivacion: Secuencia;
  al_terminar: AlTerminar;
  // Fase 4: palabras que cambian de etapa.
  palabras?: Partial<PalabrasEtapa> | null;
  // Los de esta etapa ya concretaron (inscritos, van a asistir): sin recordatorios ni reactivaciones.
  sin_seguimiento?: boolean;
  actualizado_en: string;
};

export type SeguimientoRow = {
  contacto_id: string;
  empresa_id: string;
  rec: EstadoRec | null;
  react: EstadoReact | null;
  respondio: boolean;
  pausado: boolean;
  visto_cliente: string | null;
  visto_agente: string | null;
  ultimo_automatico: string | null;
  ultimo_texto_auto: string | null;
  // Fase 4: espera que lo revises / lo último que se movió solo.
  revisar?: Revisar | null;
  deshacer?: Deshacer | null;
  creado_en: string;
  actualizado_en: string;
};

export type EstadoCola = 'pendiente' | 'enviando' | 'enviado' | 'cancelado' | 'error';

export type ColaRow = {
  id: string;
  empresa_id: string;
  contacto_id: string;
  conversacion_id: string;
  linea_id: string;
  telefono: string;
  tipo: TipoSecuencia | 'cita';
  etapa_id: string | null;
  paso: number;
  token: string;
  nombre: string;
  variantes: string[];
  vence: string;
  max_atraso_ms: number | null;
  fijo: boolean;
  estado: EstadoCola;
  a_mano: boolean;
  texto: string | null;
  motivo: string | null;
  mensaje_id: string | null;
  whatsapp_id: string | null;
  creado_en: string;
  cerrado_en: string | null;
};

export type ContadorRow = { empresa_id: string; linea_id: string; fecha: string; enviados: number };

export type RegistroRow = {
  id: string;
  empresa_id: string;
  contacto_id: string | null;
  tipo: string;
  texto: string;
  creado_en: string;
};

// Lo que devuelve la función siguelo_actividad(p_empresa).
export type ActividadRow = {
  contacto_id: string;
  telefono: string;
  nombre: string | null;
  etapa_id: string;
  etapa_actualizada_en: string | null;
  contacto_creado_en: string;
  conversacion_id: string;
  linea_id: string;
  primer_mensaje: string | null;
  ultimo_cliente: string | null;
  ultimo_saliente: string | null;
  ultimo_manual: string | null;
};

// Fase 2: cada número trabaja como un negocio con su ficha.
export type NegocioRow = {
  id: string;
  empresa_id: string;
  nombre: string;
  sucursal: string | null;
  direccion: string | null;
  horario: string | null;
  info_ia: string;
  embudo_id: string | null;
  // Fase 3: la IA responde en este negocio, zonas que atiende y grupos a los que puede invitar.
  ia_activa: boolean;
  zonas: string | null;
  grupos: GrupoNegocio[];
  // Sucursal de este negocio en el sistema del club (null = no está conectado).
  club_sucursal_id?: string | null;
  // Link de Google Maps (o "latitud, longitud"): la IA manda el pin de la ubicación.
  ubicacion?: string | null;
  // Número al que le llegan los avisos de este negocio (vacío = el general de la IA).
  avisos_telefono?: string | null;
  // La secretaria de la sucursal: la IA le pasa su número al cliente que pide algo muy puntual
  // (para que llame o coordine directo y no se quede esperando). Vacío = no se da ningún número.
  secretaria_telefono?: string | null;
  secretaria_nombre?: string | null;
  // Varias secretarias (turno mañana y tarde). Si está vacía se usan las dos de arriba (sección 56).
  secretarias?: { nombre: string; telefono: string }[];
  // Reuniones virtuales que agenda la IA.
  reuniones?: ConfigReuniones | null;
  creado_en: string;
  actualizado_en: string;
};
export type FranjaReunion = { dias: number[]; desde: string; hasta: string };
export type ConfigReuniones = { activa: boolean; franjas: FranjaReunion[]; duracion_min: number; anticipacion_horas?: number; dias_adelante?: number; enlace?: string };
// padres: «grupo de padres» (club/grupoPadres.ts): cada día se añaden solas las familias nuevas del club de esas
// sucursales (sucursales_club; vacío = la del negocio). La IA no lo ofrece a los clientes.
export type GrupoNegocio = { id: string; nombre: string; link: string; cuando: string; padres?: boolean; sucursales_club?: string[] };
export type LineaNegocioRow = { linea_id: string; empresa_id: string; negocio_id: string };
export type BotNegocioRow = { regla_id: string; negocio_id: string };

// ---------- Fase 3: IA ----------
export type ModoIA = 'apagado' | 'borrador' | 'automatico';
export type TipoAviso = 'fuera' | 'compro' | 'pregunta' | 'molesto' | 'humano' | 'otro';
export type EstiloIA = { tono: string; trato: string; emojis: string; largo: string; saltos: string; usar_nombre: boolean };
export type AccionesIA = {
  mover_etapa: boolean;
  no_quiere_mas: boolean;
  respuestas_rapidas: boolean;
  pases: boolean;
  grupos: boolean;
  // Si un cliente te llama y nadie contesta, le escribe este mensaje (una vez cada 6 horas por cliente).
  llamadas?: { activo: boolean; texto: string };
};
export type AvisosIA = {
  activo: boolean;
  telefono: string;
  linea_id: string | null;
  // Más "pago" (Fase 5) y "redes" (comentarios): encendidos si no están.
  tipos: Partial<Record<TipoAviso | 'pago' | 'redes', boolean>>;
  max_dia: number;
  juntar_min: number;
};

export type IaRow = {
  empresa_id: string;
  activa: boolean;
  modo: ModoIA;
  modelo: string;
  clave_final: string | null;
  estilo: EstiloIA;
  firma: string;
  instrucciones: string;
  ejemplos: string;
  si_no_sabe: 'avisar' | 'espera';
  texto_espera: string;
  desde: string;
  hasta: string;
  espera_min_seg: number;
  espera_max_seg: number;
  max_por_cliente_dia: number;
  max_respuestas_dia: number;
  max_consultas_dia: number;
  pausa_si_escribes_min: number;
  acciones: AccionesIA;
  avisos: AvisosIA;
  actualizado_en: string;
};

export type AtencionIA = { tipo: TipoAviso; motivo: string; ts: number; hecho: number | null };

export type LecturaRow = {
  conversacion_id: string;
  empresa_id: string;
  contacto_id: string | null;
  linea_id: string | null;
  leido_hasta: string | null;
  fallos: number;
  reintentar_en: string | null;
  resumen: string | null;
  interes: string | null;
  atencion: AtencionIA | null;
  sin_respuestas: boolean;
  // Más "al_dia": hasta qué mensaje del cliente ya lo revisó "Ponerse al día" sin responderle (no vuelve a aparecer).
  avisado: Partial<Record<TipoAviso | 'al_dia', number>>;
  espera_enviada: string | null;
  actualizado_en: string;
};

export type OrigenSalida = 'respuesta' | 'respuesta_rapida' | 'grupo' | 'pase' | 'aviso' | 'qr' | 'pago' | 'bot';
export type SalidaRow = {
  id: string;
  empresa_id: string;
  conversacion_id: string | null;
  contacto_id: string | null;
  linea_id: string;
  telefono: string;
  origen: OrigenSalida;
  referencia: string | null;
  tipo: 'texto' | 'imagen' | 'pdf' | 'documento' | 'audio' | 'ubicacion';
  contenido: string;
  media_url: string | null;
  mimetype: string | null;
  vence: string;
  estado: 'borrador' | 'pendiente' | 'enviando' | 'enviado' | 'cancelado' | 'error';
  aprobado: boolean;
  base_cliente: string | null;
  motivo: string | null;
  lote: string | null;
  orden: number;
  mensaje_id: string | null;
  whatsapp_id: string | null;
  creado_en: string;
  cerrado_en: string | null;
};

export type PorLeerRow = { conversacion_id: string; linea_id: string; telefono: string; contacto_id: string | null; ultimo_cliente: string };

export type Adaptar = { activo: boolean; recordatorios: boolean; reactivaciones: boolean; instrucciones: string };

// Lo que propone el asistente (se hace al pulsar "Aplicar").
export type MensajeAsistenteRow = {
  id: string;
  empresa_id: string;
  usuario_id: string | null;
  rol: 'usuario' | 'asistente';
  texto: string;
  acciones: Record<string, unknown>[];
  aplicado_en: string | null;
  resultado: string | null;
  creado_en: string;
};

// ---------- Redes sociales (comentarios de Facebook e Instagram) ----------
export type RedSocial = 'facebook' | 'instagram';
export type CuentaRedRow = {
  id: string;
  empresa_id: string;
  red: RedSocial;
  externo_id: string;
  nombre: string;
  usuario: string | null;
  negocio_id: string | null;
  activo: boolean;
  responder: boolean;
  negativos: 'nada' | 'ocultar' | 'borrar';
  whatsapp: string;
  instrucciones: string;
  revisado_hasta: string | null;
  revisado_en: string | null;
  error: string | null;
  creado_en: string;
  actualizado_en: string;
};
export type AccionComentario = 'programado' | 'respondido' | 'oculto' | 'borrado' | 'ignorado' | 'preguntado' | 'error';
export type ComentarioRedRow = {
  id: string;
  empresa_id: string;
  cuenta_id: string;
  externo_id: string;
  publicacion_id: string | null;
  publicacion: string | null;
  autor: string | null;
  texto: string;
  publicado_en: string | null;
  tipo: string | null;
  accion: AccionComentario;
  respuesta: string | null;
  respaldo: string | null;
  motivo: string | null;
  codigo: number | null;
  responder_en: string | null;
  respondido_en: string | null;
  creado_en: string;
};

// ---------- Fase 5: inscripción con pago ----------
export type TextosCurso = { confirmado: string; pedir_datos: string; falta: string; link: string; revisar: string; rechazado: string; reservado: string; aula?: string; aula_ya?: string };
export type CursoRow = {
  id: string;
  empresa_id: string;
  negocio_id: string | null;
  nombre: string;
  activo: boolean;
  precio: number;
  moneda: string;
  qr_url: string | null;
  destinatario: string;
  cuenta: string;
  link_grupo: string;
  datos: string[];
  etapa_id: string | null;
  max_horas: number;
  textos: TextosCurso;
  // Al pagar, la inscripción queda como reserva en el sistema del club.
  club?: boolean;
  // Al pagar, el alumno queda inscrito en el Aula virtual.
  aula?: boolean;
  // Es un plan de tu agencia: al pagar se registra la venta (y su acceso al CRM si lo trae).
  plan_id?: string | null;
  creado_en: string;
  actualizado_en: string;
};

// Lo que la IA lee de un comprobante.
export type LecturaComprobante = {
  es_comprobante: boolean;
  // Un recibo de papel (o PDF) del club, con su logo: se verifica en tu sistema del club.
  es_recibo_club?: boolean;
  numero_recibo?: string | null;
  monto: number | null;
  moneda: string | null;
  fecha: string | null; // "YYYY-MM-DD HH:mm"
  transaccion: string | null;
  pagador: string | null;
  banco: string | null;
  destinatario: string | null;
  cuenta_destino: string | null;
  glosa: string | null;
  senales_edicion: string[];
  confianza: number;
};
export type ControlPago = { codigo: string; nombre: string; ok: boolean; detalle: string };
export type EstadoPago = 'leyendo' | 'no_es' | 'revisar' | 'rechazado' | 'datos' | 'reservado' | 'inscrito';
// Lo que se va juntando para la reserva en el club: grupo = id del grupo del club.
// curso_texto: "Ajedrez (Lunes/Miércoles/Viernes · 16:00 a 17:00)", se llena al dejar la reserva.
// Lo que se va juntando para inscribir en el Aula virtual (plan = id del plan del aula).
export type DatosAula = { alumno: string | null; plan: string | null; usuario_id?: string | null; usuario?: string | null; nueva?: boolean; inscrito_en?: string | null };
export type DatosClub = {
  tutor: string | null;
  estudiantes: { nombre: string | null; fecha_nacimiento: string | null; grupo: string | null; curso_texto?: string | null }[];
  // Comprobantes del club ya mandados al cliente (ids) y si ya no hay que buscar más.
  comprobantes?: string[];
  numeros?: string[];
  comprobante_listo?: boolean;
};
export type PagoRow = {
  id: string;
  empresa_id: string;
  contacto_id: string | null;
  conversacion_id: string | null;
  linea_id: string | null;
  telefono: string;
  curso_id: string | null;
  mensaje_id: string | null;
  media_url: string | null;
  estado: EstadoPago;
  lectura: LecturaComprobante | null;
  controles: ControlPago[];
  motivo: string | null;
  monto: number | null;
  transaccion: string | null;
  pagado_en: string | null;
  datos: Record<string, string>;
  datos_desde: string | null;
  datos_leido: string | null;
  rondas: number;
  accion: 'confirmar' | 'rechazar' | null;
  intentos: number;
  oportunidad_id: string | null;
  avisado: boolean;
  club?: DatosClub | null;
  club_reserva_id?: string | null;
  club_revisado_en?: string | null;
  aula?: DatosAula | null;
  // La venta automática de un plan de tu agencia (para no repetirla).
  agencia?: { venta_id: string; cuenta_id: string | null; usuario: string | null; hecho_en: string } | null;
  creado_en: string;
  actualizado_en: string;
};
export type PagoPorLeerRow = {
  mensaje_id: string;
  conversacion_id: string;
  linea_id: string;
  telefono: string;
  contacto_id: string | null;
  tipo: string;
  media_url: string;
  contenido: string | null;
  creado_en: string;
};

// Columnas de las tablas del curso que usa el seguimiento.
export type EtapaVentaRow = {
  id: string;
  empresa_id: string;
  nombre: string;
  tipo: 'normal' | 'ganada' | 'perdida';
  orden: number;
  probabilidad: number | null;
};

export type ContactoSigueloRow = {
  id: string;
  empresa_id: string;
  telefono: string;
  nombre: string | null;
  etapa_id: string | null;
  etapa_actualizada_en: string | null;
  motivo_perdida_id: string | null;
  probabilidad_cierre: number | null;
  origen?: string | null;
};

// Grupo de padres (sección 58): una fila por celular y grupo.
export type GrupoPadresRow = {
  id: string;
  empresa_id: string;
  negocio_id: string | null;
  grupo_codigo: string;
  telefono: string;
  nombre: string | null;
  hijos: string | null;
  sucursal: string | null;
  resultado: 'agregado' | 'ya_estaba' | 'link' | 'sin_whatsapp' | 'error';
  detalle: string | null;
  entro_en: string | null;
  creado_en: string;
  actualizado_en: string;
};

type Tabla<Row extends Record<string, unknown>> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

// Mensajes masivos (secciones 7b y 35 de database/siguelo.sql).
export type FiltroMasivo = {
  // chats: los que tienen chat con este número · todos: todos los contactos · lista: números pegados
  // grupos: se publica en los grupos · miembros: un mensaje privado a cada persona de los grupos elegidos
  origen: 'chats' | 'todos' | 'lista' | 'grupos' | 'miembros';
  etapas?: string[];
  etiquetas?: string[];
  // Los que están en estas etapas o tienen estas etiquetas no reciben el mensaje.
  excluir_etapas?: string[];
  excluir_etiquetas?: string[];
  // Qué tan interesados están (lo que la IA leyó de su chat): nada · interes · decidiendo · inscrito.
  niveles?: ('nada' | 'interes' | 'decidiendo' | 'inscrito')[];
  sin_perdidos?: boolean;
  // Solo con origen "lista": "59170000000" o "59170000000, Juan".
  lista?: string[];
  // Solo los que mostraron interés (lo que anotó la IA de su chat); con palabras, los que coinciden.
  con_interes?: boolean;
  intereses?: string[];
  // Grupos de WhatsApp del número donde también se publica (origen "grupos": solo ahí; origen "miembros":
  // los grupos cuyas personas reciben el mensaje en privado, y no se publica en ellos).
  grupos?: { id: string; nombre: string }[];
};
export type EstadoMasivo = 'programado' | 'enviando' | 'pausado' | 'terminado' | 'cancelado';
export type MasivoRow = {
  id: string;
  empresa_id: string;
  nombre: string;
  linea_id: string;
  textos: string[];
  media_tipo: 'imagen' | 'pdf' | null;
  media_url: string | null;
  media_nombre: string | null;
  filtro: FiltroMasivo;
  estado: EstadoMasivo;
  inicia_en: string;
  zona_horaria: string;
  hora_inicio: string;
  hora_fin: string;
  pausa_min_seg: number;
  pausa_max_seg: number;
  maximo_diario: number;
  total: number;
  enviados: number;
  errores: number;
  motivo: string | null;
  creado_por: string | null;
  creado_en: string;
  actualizado_en: string;
  terminado_en: string | null;
  armado_en?: string | null;
  adaptar?: boolean;
};
export type MasivoEnvioRow = {
  id: string;
  masivo_id: string;
  empresa_id: string;
  contacto_id: string | null;
  telefono: string;
  nombre: string | null;
  orden: number;
  estado: 'pendiente' | 'enviando' | 'enviado' | 'error' | 'cancelado';
  texto: string | null;
  motivo: string | null;
  mensaje_id: string | null;
  whatsapp_id: string | null;
  enviado_en: string | null;
};

export type SigueloDatabase = {
  public: {
    Tables: {
      siguelo_ajustes: Tabla<AjustesRow>;
      siguelo_etapas: Tabla<EtapaConfigRow>;
      siguelo_seguimientos: Tabla<SeguimientoRow>;
      siguelo_cola: Tabla<ColaRow>;
      siguelo_contador: Tabla<ContadorRow>;
      siguelo_registro: Tabla<RegistroRow>;
      siguelo_negocios: Tabla<NegocioRow>;
      siguelo_lineas: Tabla<LineaNegocioRow>;
      siguelo_bot_negocio: Tabla<BotNegocioRow>;
      siguelo_citas: Tabla<CitaRow>;
      tareas: Tabla<{ id: string; empresa_id: string; contacto_id: string; titulo: string; fecha: string | null; completada: boolean; asignado_a: string | null; creado_en: string }>;
      etapas_venta: Tabla<EtapaVentaRow>;
      contactos: Tabla<ContactoSigueloRow>;
      conversaciones: Tabla<{
        id: string;
        linea_id: string;
        contacto_telefono: string;
        contacto_nombre: string | null;
        estado: 'abierto' | 'pendiente' | 'cerrado';
        ultima_actividad: string;
        creado_en: string;
      }>;
      lineas_whatsapp: Tabla<{ id: string; empresa_id: string; nombre: string; estado: string; numero: string | null }>;
      siguelo_ia: Tabla<IaRow>;
      siguelo_ia_clave: Tabla<{ empresa_id: string; clave: string; actualizado_en: string }>;
      siguelo_ia_lecturas: Tabla<LecturaRow>;
      siguelo_ia_salida: Tabla<SalidaRow>;
      siguelo_ia_uso: Tabla<{ empresa_id: string; fecha: string; consultas: number; entrada: number; salida: number }>;
      siguelo_etapa_embudo: Tabla<{ etapa_id: string; embudo_id: string }>;
      siguelo_respuesta_negocio: Tabla<{ respuesta_id: string; negocio_id: string }>;
      respuestas_rapidas: Tabla<{ id: string; empresa_id: string; titulo: string; atajo: string | null; contenido: string; tipo: string; media_url: string | null; partes?: ParteRespuesta[] }>;
      notas: Tabla<{ id: string; contacto_id: string; autor_id: string | null; texto: string; creado_en: string }>;
      mensajes: Tabla<{
        id: string;
        conversacion_id: string;
        remitente: 'cliente' | 'agente';
        agente_id: string | null;
        tipo: string;
        contenido: string | null;
        media_url: string | null;
        whatsapp_id: string | null;
        creado_en: string;
        estado_entrega?: 'enviado' | 'error';
        error_entrega?: string | null;
      }>;
      motivos_perdida: Tabla<{ id: string; empresa_id: string; nombre: string }>;
      oportunidades: Tabla<{
        id: string;
        empresa_id: string;
        contacto_id: string;
        producto: string | null;
        monto: number;
        nota: string | null;
        creado_en: string;
        estado: 'abierta' | 'ganada' | 'perdida';
        probabilidad: number;
        motivo_perdida_id: string | null;
        cerrada_en: string | null;
        actualizado_en: string;
        creado_por?: string | null;
      }>;
      siguelo_cursos: Tabla<CursoRow>;
      siguelo_asistente: Tabla<MensajeAsistenteRow>;
      siguelo_cuando_ia: Tabla<{ empresa_id: string; tipo: 'respuesta' | 'bot'; item_id: string; cuando: string; actualizado_en: string }>;
      respuestas_automaticas: Tabla<{ id: string; empresa_id: string; nombre: string | null; palabra_clave: string; activo: boolean; tipo: string; flujo: unknown; pasos: unknown[] }>;
      bot_sesiones: Tabla<{ conversacion_id: string; regla_id: string; nodo_id: string; linea_id: string; telefono: string; actualizado_en: string }>;
      siguelo_club: Tabla<{ empresa_id: string; url: string; clave_publica: string; usuario: string; contrasena: string; actualizado_en: string }>;
      siguelo_aula: Tabla<{ empresa_id: string; url: string; clave_publica: string; usuario: string; contrasena: string; enlace: string; actualizado_en: string }>;
      siguelo_aula_info: Tabla<{ empresa_id: string; conectado: boolean; cuenta: string | null; enlace: string | null; planes: unknown[]; error: string | null; actualizado_en: string }>;
      siguelo_claves_claude: Tabla<{ id: string; empresa_id: string; usuario_id: string; nombre: string; huella: string; pista: string; activa: boolean; creado_en: string; usado_en: string | null }>;
      siguelo_club_enviados: Tabla<{ empresa_id: string; comprobante_id: string; numero: string; telefono: string | null; origen: string; creado_en: string }>;
      siguelo_club_avisos: Tabla<{ empresa_id: string; activo: boolean; desde: string; revisado_en: string | null; actualizado_en: string }>;
      siguelo_club_info: Tabla<{ empresa_id: string; conectado: boolean; vendedor: string | null; sucursales: { id: string; nombre: string; departamento?: string | null }[]; error: string | null; actualizado_en: string; grupos_corte?: string | null; grupos_dia?: string | null; grupos_resumen?: string | null }>;
      siguelo_grupo_padres: Tabla<GrupoPadresRow>;
      usuarios: Tabla<{ id: string; empresa_id: string; nombre: string; rol: 'dueno' | 'supervisor' | 'vendedor' | 'atendedor_online'; linea_id: string | null; activo: boolean; creado_en: string }>;
      siguelo_accesos: Tabla<{ usuario_id: string; empresa_id: string; jefe_id: string | null; principal: boolean; todas_lineas: boolean; lineas: string[]; vence_en: string | null; actualizado_en: string }>;
      siguelo_meta_app: Tabla<{ empresa_id: string; app_id: string; app_secret: string; config_id: string | null; actualizado_en: string }>;
      siguelo_meta_info: Tabla<{ empresa_id: string; app_id: string | null; config_id: string | null; error: string | null; leido_dueno: string | null; actualizado_en: string }>;
      siguelo_redes_cuentas: Tabla<CuentaRedRow>;
      siguelo_redes_tokens: Tabla<{ cuenta_id: string; token: string; actualizado_en: string }>;
      siguelo_redes_comentarios: Tabla<ComentarioRedRow>;
      siguelo_ia_preguntas: Tabla<{ id: string; empresa_id: string; codigo: number; conversacion_id: string | null; contacto_id: string | null; linea_id: string; negocio_id: string | null; telefono: string; nombre: string | null; pregunta: string; estado: 'esperando' | 'respondida'; respuesta: string | null; creado_en: string; respondido_en: string | null; aprender?: boolean }>;
      siguelo_aprendido: Tabla<{ id: string; empresa_id: string; negocio_id: string | null; pregunta: string; respuesta: string; creado_en: string }>;
      siguelo_embudos: Tabla<{ id: string; empresa_id: string; nombre: string; creado_en: string }>;
      siguelo_masivos: Tabla<MasivoRow>;
      siguelo_masivo_envios: Tabla<MasivoEnvioRow>;
      siguelo_anuncio_chats: Tabla<{ id: string; empresa_id: string; linea_id: string | null; conversacion_id: string | null; contacto_id: string | null; telefono: string; red: string; como: 'anuncio' | 'frase'; anuncio: string | null; anuncio_id: string | null; texto: string | null; creado_en: string }>;
      siguelo_anuncio_ajustes: Tabla<{ empresa_id: string; frases: unknown; actualizado_en: string }>;
      siguelo_nivel_interes: Tabla<{ conversacion_id: string; empresa_id: string; contacto_telefono: string; nivel: string; hasta: string; actualizado_en: string }>;
      etiquetas_whatsapp: Tabla<{ id: string; linea_id: string; whatsapp_id: string; nombre: string; color: number | null; eliminada: boolean }>;
      contacto_etiquetas: Tabla<{ contacto_id: string; etiqueta_id: string; creado_en: string }>;
      siguelo_pagos: Tabla<PagoRow>;
      campos_personalizados: Tabla<{ id: string; empresa_id: string; nombre: string; tipo: string; opciones: string[]; orden: number }>;
      contacto_campos: Tabla<{ contacto_id: string; campo_id: string; valor: string | null }>;
      empresas: Tabla<{ id: string; nombre: string; logo_url: string | null; color_primario: string | null; color_acento: string | null; creado_en: string }>;
      siguelo_agencias: Tabla<{ empresa_id: string; creado_en: string }>;
      siguelo_planes: Tabla<PlanRow>;
      siguelo_cuentas: Tabla<CuentaRow>;
      siguelo_ventas: Tabla<VentaRow>;
      contacto_documentos: Tabla<{ id: string; contacto_id: string; nombre: string; ruta: string; url: string; tamano: number | null; subido_por: string | null; creado_en: string }>;
    };
    Views: Record<string, never>;
    Functions: {
      siguelo_actividad: { Args: { p_empresa: string }; Returns: ActividadRow[] };
      siguelo_actividad_de: { Args: { p_empresa: string; p_contactos: string[] }; Returns: ActividadRow[] };
      siguelo_cola_siguientes: { Args: { p_empresa: string; p_ahora: string; p_por_linea: number }; Returns: ColaRow[] };
      siguelo_ia_por_leer: { Args: { p_empresa: string; p_quieto_seg: number; p_linea?: string }; Returns: PorLeerRow[] };
      siguelo_pagos_por_leer: { Args: { p_empresa: string }; Returns: PagoPorLeerRow[] };
      siguelo_redes_codigo: { Args: Record<string, never>; Returns: number };
      siguelo_datos_resumen: { Args: { p_empresa: string; p_lineas: string[]; p_desde: string; p_hasta: string }; Returns: Record<string, unknown> };
      siguelo_datos_buscar: { Args: { p_empresa: string; p_lineas: string[]; p_desde: string; p_hasta: string; p_remitente: string | null; p_palabras: string[] }; Returns: Record<string, unknown> };
      siguelo_datos_etapa: { Args: { p_empresa: string; p_lineas: string[]; p_etapa: string; p_desde: string; p_hasta: string }; Returns: Record<string, unknown> };
    };
  };
};

// ---------- Agencia: planes, cuentas de clientes y ventas (sección 41) ----------
export type PlanRow = {
  id: string;
  empresa_id: string;
  nombre: string;
  precio: number;
  moneda: string;
  duracion_dias: number;
  incluye: string[];
  con_crm: boolean;
  activo: boolean;
  // Cuántos números y negocios puede tener la cuenta del cliente (null = sin límite).
  max_numeros?: number | null;
  max_negocios?: number | null;
  // La IA de esas cuentas usa tu clave de OpenAI.
  usar_mi_clave?: boolean;
  creado_en: string;
  actualizado_en: string;
};
export type CuentaRow = {
  empresa_id: string;
  agencia_id: string;
  nombre: string;
  contacto: string | null;
  telefono: string | null;
  usuario: string | null;
  usuario_id: string | null;
  plan_id: string | null;
  vence_en: string | null;
  pausada: boolean;
  propia: boolean;
  notas: string | null;
  max_numeros?: number | null;
  max_negocios?: number | null;
  creado_en: string;
  actualizado_en: string;
};
export type VentaRow = {
  id: string;
  empresa_id: string;
  plan_id: string | null;
  plan_nombre: string | null;
  cliente: string;
  telefono: string | null;
  monto: number;
  moneda: string;
  fecha: string;
  desde: string | null;
  hasta: string | null;
  cuenta_id: string | null;
  contacto_id: string | null;
  notas: string | null;
  creado_por: string | null;
  creado_en: string;
};

// Los mensajes que siguen al primero en una respuesta rápida (sección 44): texto, o archivo con su texto.
export type ParteRespuesta = { tipo: 'texto' | 'imagen' | 'pdf' | 'documento' | 'audio'; contenido: string; media_url: string | null };
