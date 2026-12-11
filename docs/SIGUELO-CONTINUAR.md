# SígueloCRM: dónde quedamos y cómo seguir

Este archivo es para ti y para cualquier IA que siga el trabajo (otra cuenta de Claude u otra sesión).
Se actualiza al terminar cada fase. **Última actualización (29/10/2026): las Fases 1 a 5 están terminadas, más la IA que
adapta el seguimiento, el Asistente, el "cuándo la usa la IA" de respuestas rápidas y del bot, y la conexión con tu
sistema del club (Infinity Chess Gestión), y los usuarios con jerarquía, números por persona y vencimiento. El CRM ya
está publicado en https://siguelocrm.app.mapse.club (el usuario hace el push). Mira `git log` para ver qué está guardado.**

---

## 1. Lo que tienes que hacer tú

### Cada vez que cambie `database/siguelo.sql`
1. Entra a tu Supabase → **SQL Editor**.
2. Pega **todo** el archivo [`database/siguelo.sql`](../database/siguelo.sql) y pulsa **Run**.
   Es seguro repetirlo: no borra nada y agrega lo nuevo.

### Para usar el CRM en tu compu
```bash
npm install
```
```bash
npm run dev
```
Entra a http://localhost:5173. Los envíos automáticos los hace el **servidor**: tiene que estar prendido (`npm run dev`).

### Configurar, en este orden
1. **Administrar → Negocios**: un negocio por sucursal y uno por cada negocio distinto. En cada ficha: sus números,
   dirección, horario, zonas, **información para la IA** (qué vendes, precios, lo que no debe decir) y los grupos de
   WhatsApp a los que la IA puede invitar. En **Embudos**, el embudo propio del negocio que lo necesite.
2. **Automatizar → IA → Ajustes**: pega tu clave de OpenAI ("Guardar y probar"), deja el modo **Para aprobar** al
   principio y prueba en **Probar** con preguntas reales. Cuando te gusten las respuestas, pásalo a **Automática**.
3. **Automatizar → IA → Asistente**: pregúntale lo que quieras ("¿cómo funciona el seguimiento?", "¿por qué no salió un
   mensaje hoy?") o pídele cambios con tus palabras ("pon las reactivaciones de 1, 3, 5 y 8 horas y los recordatorios al
   día 1, 3 y 5", "escríbeme los textos con la información de mi negocio"). Te muestra los cambios y se hacen **solo
   cuando pulsas "Aplicar"**.
4. **Automatizar → Seguimiento**: revisa los mensajes por etapa (o pídeselos al Asistente) y actívalo en **Ajustes**.
   Ahí mismo, **"La IA adapta cada mensaje a la conversación"**: antes de enviar cada recordatorio o reactivación, la IA
   lo reescribe para que siga lo que hablaron (tu texto es la base). En **Citas** agendas citas y sus recordatorios salen solos.
5. **Administrar → Negocios → Respuestas rápidas / Bot**: en cada una puedes escribir **"Cuándo la usa la IA"** (por
   ejemplo, el QR "cuando el cliente quiere inscribirse"). La IA la manda, o activa esa regla o flujo del bot, en esa situación.
6. **Tu sistema del club** (Automatizar → Inscripciones → **Sistema del club**):
   1. En tu sistema del club, **Vendedores** → crea un vendedor para el CRM (ej. "WhatsApp") con acceso a todas las sucursales.
   2. En el **Supabase de tu sistema del club** → Project Settings → API: copia la **Project URL** y la clave **anon public**.
   3. Pégalos en "Sistema del club" con el usuario y la contraseña de ese vendedor → **Conectar y probar**.
   4. En **Administrar → Negocios**, en cada negocio elige su **sucursal del club**: desde ahí la IA responde con los
      horarios, cupos y precios en vivo de esa sucursal.
   5. En **Inscripciones → Cursos**, crea un curso con **"Dejar la inscripción como reserva en mi sistema del club"** (precio 0
      si el total depende de cuántos cursos toma), con el QR y el link del grupo.
   Al pagar, la IA junta el nombre del tutor, del niño, su fecha de nacimiento y el curso y horario, y deja la reserva en
   **Reservas de vendedores** de tu sistema. La confirmas con un clic y al cliente le llega el link solo.
7. **Automatizar → Inscripciones → Cursos** (cursos que no son del club): precio, QR, titular y cuenta, link del grupo y los
   datos a pedir (los datos extra, como el carnet, se crean en **Administrar → Mi empresa**). Lo dudoso aparece en **Pagos**,
   y en **Inscritos** ves cuántos y cuánto por mes (se puede bajar en Excel).
8. **Administrar → Usuarios**: tú eres el **Dueño principal** (el primer usuario de la empresa: nadie puede editarte ni
   quitarte el rol). Crea Dueños de negocio, Gerentes y Vendedores; a cada uno le eliges sus **números** (todos, algunos o
   ninguno) y **hasta cuándo** tiene acceso (1 mes, 1 año, una fecha). Cada uno solo administra a los que están debajo de él
   y solo ve los chats de sus números. Al vencer, queda desactivado solo; para renovarlo, cambia la fecha.
9. **Automatizar → Redes sociales** (Facebook e Instagram), pestaña **Cuentas**:
   1. En **developers.facebook.com** (con el Facebook que administra tus páginas) → **Mis apps → Crear app**, tipo **Empresa**.
   2. Agrega **Inicio de sesión con Facebook para empresas** y en **URI de redireccionamiento de OAuth válidos** pega la
      dirección que te muestra el CRM (`https://tu-crm/siguelo/meta/volver`). Si te pide una **Configuración**, créala con
      los permisos que lista el CRM y copia su ID.
   3. En **Configuración de la app → Básica**: copia el **Identificador** y la **Clave secreta**; en política de privacidad y
      en instrucciones para eliminar datos pega `https://tu-crm/siguelo/privacidad` (la sirve el CRM). Pasa la app a **Activo**.
   4. En el CRM pega el ID, la clave (y el ID de configuración si hay) → **Guardar y probar** → **Conectar con Facebook**.
   5. Activa cada página o Instagram y elige su **negocio** (la IA usa su ficha y su WhatsApp). Negativos: ocultar o borrar.
   Instagram tiene que ser cuenta **profesional** conectada a su página. Lo que la IA no sabe te lo pregunta a tu WhatsApp
   personal (avisos de IA → Ajustes, tipo "Redes sociales") con un código: respondes **"R12 tu respuesta"** y lo publica y
   aprende (pestaña **Lo que aprendió**). Si no respondes en 6 h, publica una respuesta que lo lleva a tu WhatsApp.
10. **Automatizar → Mensajes masivos** → **Nuevo envío**: nombre, desde qué número, a quiénes (los que tienen chat con
    ese número, todos tus contactos o una lista pegada; se puede filtrar por etapa y etiqueta de WhatsApp, y por defecto no
    les llega a los de **Venta perdida**), el mensaje (2 o 3 **versiones**: a cada uno le llega una al azar; con `{nombre}`,
    `{sucursal}`… y una imagen o PDF si quieres), **"Enviar prueba"** a tu número y el ritmo (horario, pausa al azar entre
    mensajes y máximo por día **por número**). Sale de a uno; lo puedes pausar, reanudar o cancelar, y ver a quién le llegó.
11. **Tu Aula virtual** (Automatizar → Inscripciones → **Aula virtual**):
    1. En tu aula, **Personas → Crear cuenta**: una cuenta para el CRM (ej. "whatsapp") de tipo **Profesor** o **Director**;
       entra una vez con ella para elegir su contraseña.
    2. En el **Supabase de tu aula** → Project Settings → API Keys: copia la **Project URL** y la clave pública.
    3. Pégalos en "Aula virtual" con el usuario y la contraseña de esa cuenta → **Conectar y probar** (muestra los planes).
    4. En **Inscripciones → Cursos**, crea un curso "Aula virtual" con **precio 0**, el QR y el titular de la cuenta, y marca
       **"Inscribir en mi Aula virtual"**.
    La IA ofrece los planes del aula en vivo. Al pagar, elige el plan (por lo que dijo el cliente o por el monto), pide el
    nombre de quien tomará las clases si falta, crea su cuenta en el aula (o usa la que ya tiene con ese celular y nombre),
    lo inscribe con su pago y le manda el link, su usuario y su contraseña temporal.
12. **Grupo de padres** (Administrar → Negocios → la ficha de la sucursal → Grupos de WhatsApp): agrega el grupo de padres
    con su link y marca **"Grupo de padres"** y las sucursales del club de esas familias (por ejemplo Quillacollo y
    Quillacollo Vacaciones). Antes: pega la **sección 59** de `database/siguelo.sql`; en tu sistema del club marca
    **"Consultas del CRM"** en el vendedor del CRM (con esas sucursales), y haz **administrador del grupo** al número de
    ese negocio. Cada día a las 18:30 el CRM revisa las inscripciones nuevas: pasa a «Venta ganada» a quien ya tenía chat,
    lo añade al grupo o, si WhatsApp no deja, le manda el link una sola vez, y te manda un resumen (quién entró, a quién
    le llegó el link, números sin WhatsApp) a tu WhatsApp de avisos. La primera revisión toma a todas las familias vigentes.
13. Prueba todo con un **número secundario** (automatizar WhatsApp tiene riesgo de bloqueo).

### Guardar el trabajo (git)
Pídele a la IA: *"haz el commit de lo que hay (sin push)"*. No hagas `git push` mientras no tengas la ficha del profe o tu
propio servidor: GitHub intentaría publicar y fallaría (no rompe nada, pero da error).

---

## 2. Cómo seguir con otra cuenta (cuando se acaben los créditos)

1. **Antes de cambiar**, si puedes, pide: *"haz el commit de lo que hay (sin push)"*. Si no alcanzas, no pasa nada: los
   archivos quedan en tu compu igual, y la otra cuenta los ve.
2. En la app de Claude, **cierra sesión** y entra con la otra cuenta (o usa Claude Code en una terminal y escribe `/login`).
3. Abre **esta misma carpeta** del proyecto (`SigueloCRM`).
4. Pega este mensaje:

> Lee `docs/SIGUELO-CONTINUAR.md` y continúa desde ahí. Primero mira `git status` y `git log -5`, y corre las pruebas
> (`cd pruebas-siguelo`, `npm install`, `npm test`). Explícame en español, con "tú", paso a paso: no soy programador.
> No hagas `git push` ni pegues nada en mi Supabase: eso lo hago yo.

Con otra IA que no sea Claude sirve lo mismo, siempre que pueda leer y editar los archivos de esta carpeta.

---

## 3. Estado de cada fase

| Fase | Qué es | Estado |
|---|---|---|
| 1 | Seguimiento: recordatorios y reactivación por etapa, cola segura (horario, tope y pausas **por número**) | ✅ commit `e6edea0` |
| 2 | Negocios por número: ficha, embudos propios, respuestas rápidas, bot y textos por negocio | ✅ commit `1d877ff` |
| 3 | IA que responde con la ficha: respuestas, respuestas rápidas, avisos a tu WhatsApp, pase entre sucursales, grupos | ✅ commit `644d2d9` |
| 4a | Palabras que cambian de etapa ("stop", "ya estoy"), frases parecidas para revisar, frases tuyas y deshacer | ✅ commit `644d2d9` |
| 4b | Citas con sus mensajes (antes y después de la cita) | ✅ commit `644d2d9` |
| 5 | Inscripción con pago: QR, la IA lee el comprobante, controles, datos a la ficha, link del grupo, reporte | ✅ commit `644d2d9` |
| + | La IA adapta cada recordatorio y reactivación a la conversación | ✅ commit `644d2d9` |
| + | Asistente: le preguntas y te propone cambios de configuración ("Aplicar") | ✅ commit `644d2d9` |
| + | "Cuándo la usa la IA" en respuestas rápidas y reglas/flujos del bot | ✅ commit `7297fd0` |
| + | Sistema del club: horarios, cupos y precios en vivo; inscripción pagada → reserva de vendedor | ✅ commits `7297fd0` y `6fbb92d` |
| + | Usuarios: dueño principal, jerarquía, números por persona, vencimiento; el servidor pide sesión y acceso al número | ✅ (ver `git log`) |
| ⏳ | Clientes que compran el CRM, planes y cobros | por decidir (ver "Pendientes") |
| + | Facebook e Instagram: la IA responde comentarios, oculta/borra negativos, te pregunta y aprende | ✅ (ver `git log`) |
| ⏳ | Mensajes privados de Facebook e Instagram | falta la revisión de Meta (ver "Pendientes") |
| + | Aula virtual: planes en vivo para la IA; al pagar, cuenta nueva o la que tiene, inscripción con su pago y datos de acceso | ✅ (ver `git log`) |
| + | Mensajes masivos: a quiénes (filtros o lista), versiones, prueba, horario, pausas y tope por número | ✅ (ver `git log`) |

---

## 4. Para la IA que continúe

### Reglas del proyecto
- Es el CRM de un **curso** (repo del profe). Para poder seguir trayendo sus mejoras, **todo lo nuevo va aparte** y los
  archivos del profe se tocan lo mínimo. Prefijo `siguelo_` en tablas.
- Lo nuevo vive en:
  - `database/siguelo.sql` — un solo archivo, **idempotente** (`if not exists`, `drop policy if exists`...), con secciones
    numeradas (1–26). El usuario lo vuelve a pegar entero en Supabase. Nunca tocar `instalar.sql`, `actualizar.sql` ni `esquema_version`.
  - `server/src/siguelo/` (motor, cola, citas, palabras, negocios, `ia/`, `pagos/`) — con su propio cliente tipado `db.ts`.
  - `client/src/features/seguimiento/`, `negocios/`, `ia/`, `inscripciones/`.
- Archivos del profe tocados (pocas líneas cada uno): `server/src/index.ts` (arranque y router de la IA),
  `server/src/whatsapp/bot-automatico.ts` (reglas por número), `client/src/features/bandeja/constantes.ts` y `Bandeja.tsx`
  (secciones Seguimiento, IA, Inscripciones, Negocios y filtro de respuestas por negocio), `client/src/features/pipeline/Pipeline.tsx`.
- El usuario **no es programador**: español con "tú" (Bolivia, America/La_Paz). Explicar en pasos simples.
- **No** hacer `git push` (dispara el workflow del curso, que falla sin secretos). **No** ejecutar SQL en su Supabase.
  Commit solo cuando lo pida.

### Cómo probar sin tocar nada real
```bash
cd pruebas-siguelo
npm install
npm test
```
- `calculo.test.mts`: horarios, textos y cálculo del embudo.
- `probar-sql.mjs`: instala `instalar.sql` + `siguelo.sql` en un Postgres en memoria (PGlite): permisos, disparadores, volver a pegar.
- `integracion.mts`: motor + cola del seguimiento, negocios, palabras y citas, con WhatsApp y reloj falsos.
- `integracion-ia.mts`: la IA con una OpenAI falsa (respuestas, respuestas rápidas, avisos, pases, grupos, errores).
- `integracion-pagos.mts`: comprobantes (confirmar, pedir datos, link, rechazos, revisar, QR, reintentos).
- `integracion-asistente.mts`: la IA que adapta el seguimiento y el asistente (proponer y aplicar cambios).
- `integracion-club.mts`: el sistema del club con un club falso (conectar, horarios en vivo, reserva, aprobada/rechazada).
- `integracion-usuarios.mts`: jerarquía, números por persona y vencimiento (reglas del servidor).
- `integracion-redes.mts`: comentarios de Facebook/Instagram con una Meta y una OpenAI falsas (responder, ocultar, borrar,
  preguntarte "R12", tu respuesta por WhatsApp, lo aprendido, respuesta de respaldo).
- `integracion-masivos.mts`: mensajes masivos (filtros y lista pegada, pausas, horario, tope por número, sin WhatsApp,
  pausa sola por errores y que no arranquen el seguimiento como "le escribiste").
- `integracion-aula.mts`: el Aula virtual con un aula falsa (conectar, planes para la IA, cuenta nueva o la que tiene,
  fechas como el aula, pedir nombre o plan, reintento sin inscribir dos veces).
- `hooks.mjs` cambia `db.js` y `whatsapp/sesiones.js` por los de prueba; las pruebas fuerzan una URL de Supabase falsa.
- Pantallas: `npm run banco` y abre http://localhost:5199/banco?vista=seguimiento (o `negocios`, `embudo`, `ia`,
  `inscripciones`, `usuarios`, `redes`, `masivos`): la pantalla real con datos de ejemplo en memoria (`banco/mock-supabase.ts`).
- `mock-bot.mjs` reemplaza al bot del profe en las pruebas (anota qué regla o flujo activó la IA).

### Cómo funciona (resumen)
- **Seguimiento** (`motor.ts`, `cola.ts`): cada 60 s el motor revisa los contactos en etapas con mensajes (función SQL
  `siguelo_actividad`), detecta "respondió" / "le escribiste", aplica las palabras (`palabras.ts`) y deja en `siguelo_cola`
  lo que toca. La cola (cada 5 s) envía uno por número por vuelta, con horario, pausa al azar, tope diario y mínimo por
  persona contados por número. Las citas (`citas.ts`) van por la misma cola con prioridad y su propia franja.
- **Adaptar** (`ia/adaptar.ts`): si `siguelo_ajustes.adaptar.activo`, la cola le pasa a la IA el texto elegido, la ficha
  del negocio y los últimos 20 mensajes; sale lo que devuelve. Si dice que no corresponde, el paso se cancela (y se salta);
  si falla, sale el texto original.
- **Negocios** (`negocios.ts`): número → negocio (ficha). Embudos propios con `siguelo_etapa_embudo`; un disparador
  pone a cada contacto nuevo en el embudo de su negocio. Textos de seguimiento propios por negocio (`siguelo_etapas.negocio_id`).
- **IA** (`ia/`): `lector.ts` lee cada conversación 45 s después de que el cliente deja de escribir
  (`siguelo_ia_por_leer`), llama a OpenAI (`openai.ts`, JSON) con la ficha (`contexto.ts`) y decide; `salida.ts` envía lo que
  quedó en `siguelo_ia_salida` (o espera aprobación si es "borrador"). También manda el QR de un curso (origen `qr`).
  La clave está en `siguelo_ia_clave` (sin permisos para la página; solo la escribe el servidor por `/siguelo/ia/clave`).
  **Responder con IA** (bandeja, `ResponderIA.tsx` → `/siguelo/ia/responder` → `responderAhora` en `index.ts` →
  `responderConversacion` en `lector.ts`): lee ese chat a pedido, sin los frenos (modo, horario, espera, mensaje viejo,
  ya escribió una persona, flujo o pago en curso), y lo que decide sale al momento (`aprobado`). Al lado se ve por qué no
  respondió sola (último registro `ia`/`ia_error` del contacto). Antes de ir a OpenAI se quitan los medios emojis.
  **Notas de voz** (`ia/audios.ts`, `transcribir` en `openai.ts`): antes de leer un chat, los audios del cliente sin
  texto (últimas 48 h, hasta 4) se pasan a texto (`gpt-4o-mini-transcribe`, si no `whisper-1`) y quedan en
  `mensajes.contenido`; la IA los ve como "[nota de voz] …" y la bandeja muestra la transcripción. También tus audios
  de respuesta a una pregunta (R12). Si no se puede, queda `ia_error` y la IA pide que lo escriba.
- **Varias cuentas y Agencia** (`agencia/`, sección 41): ya no hay "una sola empresa". Cada cuenta es una empresa aparte
  (números, contactos, IA, usuarios) y los permisos de la base (`usuario_actual`, `siguelo_ve_linea`) ya filtraban por
  empresa; `siguelo_ve_linea` además exige que el número sea de la misma cuenta, y en el servidor `conNumero` también.
  `siguelo_agencias` = cuentas que pueden crear cuentas (la primera empresa y las marcadas "propia"); solo su dueño principal
  ve Agencia (`/siguelo/agencia`): planes (`siguelo_planes`, `con_crm`), ventas (`siguelo_ventas`; con teléfono, el cliente
  queda en esa cuenta como ganado + oportunidad + nota) y cuentas (`siguelo_cuentas`: crear con usuario sin @ →
  `usuario@siguelocrm.app.mapse.club`, vencer, pausar, nueva contraseña). Vencida o en pausa (`siguelo_cuenta_bloqueada`):
  nadie de esa cuenta ve nada (también `requiereRol` y `accesoDe`), y su IA, seguimiento y masivos se detienen
  (`agencia/bloqueo.ts`). Cambiar de cuenta: `client/src/lib/cuentas.ts` guarda en el navegador la sesión de las cuentas de
  agencia (nunca las de clientes) y `setSession` + recargar. La página de entrada no muestra marca si hay varias cuentas.
- **La IA vende tus planes** (sección 42): un curso con QR puede tener `plan_id` (Inscripciones → "Es un plan de mi
  agencia"). Al confirmarse el pago, `completarAgencia` (pagos/inscripcion.ts) lee los datos del cliente con la IA,
  `ventaPorPago` (agencia.ts) registra la venta y crea la cuenta (usuario libre a partir del negocio, contraseña nueva) o
  renueva la de su WhatsApp; al cliente le llegan usuario y contraseña (o "renovado") y "ya quedaste registrado"; a ti un
  aviso con rubro, correo, qué necesita, lo acordado, el acceso y el siguiente paso. Pagar otra vez un plan es renovar (no
  "ya estaba inscrito"). Límites por cuenta (`max_numeros`, `max_negocios`; null = sin límite; propias sin límite) con
  triggers en `lineas_whatsapp` y `siguelo_negocios`; vienen del plan.
- **Reuniones** (`ia/reuniones.ts`, `siguelo_negocios.reuniones`): franjas por días, duración, aviso mínimo, días adelante y
  link fijo. El lector le pasa a la IA los huecos libres (sin citas agendadas) por día; con `reunion` agenda la cita
  (`siguelo_citas`, nota "Reunión virtual…"), la actividad en `tareas` del dueño principal, manda el link y te avisa; si ya
  tenía una, la cambia. Los recordatorios son los de Seguimiento → Citas (el botón de la ficha pone 24 h, 1 h y 15 min y
  enciende el seguimiento).
- **Preguntas sobre tus datos** (IA → Asistente, `ia/datos.ts`, sección 43): el asistente puede devolver `consultas`
  (resumen / buscar / etapa, con negocio = sede y período); el servidor las cuenta con `siguelo_datos_resumen`,
  `siguelo_datos_buscar` y `siguelo_datos_etapa` (solo service_role, por los números de esa sede, en personas distintas)
  y una segunda llamada responde con los resultados. Índice nuevo en `mensajes (conversacion_id, creado_en)`.
  También por WhatsApp: lo que escribes desde tu número principal de avisos (a cualquier número del CRM) y no es la
  respuesta a un cliente (`usarRespuesta` devuelve false) va a `conversar(..., 'whatsapp')` y la respuesta te llega por ese
  número (aviso `referencia: 'asistente'`, sin encabezado). "ok/gracias" no se responden; el número de un encargado no ve datos.
- **Consumo de Supabase (plan gratis):** cada consulta deja un registro (límite 1 GB de "Log Ingestion" al mes) y
  cuenta para el "Egress" (5 GB). Por eso las vueltas son de respaldo y lentas: salida 20 s (una consulta para todas las
  cuentas), lector 2 min, pagos 1 min (solo cuentas con algo en curso; todas cada 10 min), masivos 5 s solo si hay uno en
  marcha (si no, 1 min), cola 20 s, motor 1 min en horario de envío (5 min fuera), redes 3 min, programados 1 min; caché de la IA, fichas y bloqueos 2 min.
  Lo urgente va por eventos: al llegar un mensaje, `responderRapido` lee, envía y revisa pagos. No volver a bajar estos
  tiempos sin mirar el uso en Supabase → Usage.
- **Cola por número** (sección 45, `siguelo_cola_siguientes`): trae los próximos 8 de CADA número (citas primero, sin los que
  esperan a propósito), así uno con muchos pendientes no atrasa a los demás. La cola se programa sola: vuelve cuando el
  primer número con mensajes listos termina su pausa (mín. 3 s), o cada 20 s. 3 errores seguidos pausan solo ese número
  30 minutos (antes pausaban todo el seguimiento).
- **Cada número** (sección 47, `siguelo_ajustes.por_numero`): su propio máximo por día y su pausa entre mensajes (vacío =
  los generales) y "Pausar" solo ese número (no manda recordatorios ni reactivaciones; las citas sí). `delNumero` en
  `cola.ts` (y su copia en `client/src/features/seguimiento/tipos.ts` para la hora estimada de la Cola).
- **Historial al volver a vincular** (`whatsapp/mensajes-entrantes.ts → importarHistorial`): con un número desconectado
  (por ejemplo restringido por WhatsApp), lo que llega solo queda en el teléfono. Al conectarlo de nuevo (incluso con QR
  nuevo) WhatsApp manda lo reciente como historial (`messaging-history.set` y `messages.upsert` tipo `append`): se guarda lo
  de los últimos 4 días que falta (cliente y lo tuyo desde el teléfono; fotos y audios quedan como nota, sin descargar), con su hora real y sin bot ni IA al momento. Prueba:
  `integracion-historial.mts` (hooks redirige `../supabase/client.js` de `server/src/whatsapp/` a la base de prueba).
- **Ponerse al día** (`ia/alDia.ts`, IA → arriba "Chats que quedaron sin respuesta"): si un número estuvo desconectado o
  restringido por WhatsApp, lo que llegó mientras tanto tiene más de 2 horas y la IA no lo responde sola. El botón busca los
  chats de las últimas 48 h donde el cliente fue el último en escribir y la IA los lee uno por uno (45 a 90 s entre cada
  uno, cada número con su propia fila y a la vez) con `responderConversacion(c, id, true)`: lectura normal con todos sus frenos, solo sin el límite de 2 horas. El
  progreso vive en memoria del servidor (`progresoAlDia`); si el servidor se reinicia, se vuelve a pulsar.
- **Motor por partes** (sección 46, `siguelo_actividad_de`): Supabase devuelve como mucho 1000 filas por pedido y corta el
  resto sin avisar. El motor leía todos los contactos y estados de un solo pedido: con más de 1000, cada minuto veía un grupo
  distinto y cancelaba o reprogramaba los mensajes de los demás ("Ya no corresponde"). Ahora cada minuto revisa solo los
  contactos con novedades (chat con movimiento, cambio de etapa, estado o cola que cambió desde la vuelta anterior) y una vez
  por hora, o cuando cambian etapas, textos o ajustes, a todos, de a grupos (`todas` y `porGrupos` en `siguelo/db.ts`). Sin la
  sección 46 lee todo de a 1000 con `siguelo_actividad`. En las pruebas, `db.maxFilas` baja el tope para verlo con pocos contactos.
- **Cola del seguimiento:** toma hasta 500 vencidos y deja de lado los que esperan a propósito (recordatorios de quien
  respondió, contactos en pausa) antes de los 60 que procesa: antes 50 de esos tapaban todo. `asegurarContactos` solo trae
  chats con movimiento desde la vuelta anterior. Diagnóstico con datos reales: `docs/diagnosticos/seguimiento.sql`.
- **"Connection Closed" al enviar** (`siguelo/reintento.ts`): WhatsApp corta la conexión un momento y se reconecta solo. Cola,
  citas, salida de la IA, avisos, masivos, "stop" y programados usan `enviarConReintento` (espera la conexión nueva y
  reintenta una vez); si no vuelve, el mensaje vuelve a pendiente y no cuenta para la pausa automática.
  Cada envío tiene tiempo máximo (`limites.envioMs`, 90 s; `onWhatsApp` 20 s): si WhatsApp no responde, falla como
  "Timed Out". Los candados de las tareas (`candadoConVigia` en index.ts) se liberan solos a los 10 minutos: antes una
  promesa colgada dejaba trabados los masivos o el seguimiento hasta reiniciar el servidor.
- **Respuestas rápidas con varios mensajes** (sección 44, `respuestas_rapidas.partes`): la IA y el chat mandan el primero
  y los que siguen en orden. El asistente también ve números, respuestas rápidas (y en qué sucursales), bot y extras de
  cada negocio.
- **Bandeja por partes** (sección 48, `siguelo_bandeja` y `siguelo_bandeja_conteos`, `bandeja/hooks/useConversaciones.ts`):
  antes la página pedía todos los chats y todos sus mensajes (Supabase corta en 1000: se veían "1000" chats y casi todos
  "Sin mensajes") y lo volvía a pedir todo en cada cambio de cualquier chat (con un masivo, en cada envío: mucho Egress).
  Ahora pide de a 100, ya filtrados en la base (pestaña, número, búsqueda, etiqueta, sin leer, sin responder, más antiguos
  primero), con el último mensaje, sin leer, ficha y etiquetas; los cambios en vivo piden solo esos chats (`p_ids`, juntados
  800 ms) y los números de las pestañas se recuentan cada 8 s como mucho. "Hoy" usa `misEsperando`. Sin la sección 48
  (PGRST202) funciona como antes (`modoAntiguo`, recarga juntada cada 3 s). Lista estilo WhatsApp Web (`formatoFechaLista`).
  Pruebas: `probar-sql.mjs` (sección 48) y `npm run banco` → `?vista=bandeja`.
- **Editar un masivo en marcha** (acción `editar` en `/siguelo/masivos/:id/accion`, `EditarMasivo.tsx`): nombre, versiones del
  mensaje, horario, pausas, máximo por día y "que la IA adapte"; `inicia_en` solo si todavía no empezó. `procesarMasivos` relee
  la fila antes de cada mensaje, así que vale desde el próximo; a quiénes, el número y la imagen no se cambian (el avance).
- **Masivo a cada persona de un grupo** (origen `miembros`, `miembrosDeGrupos` en masivos.ts): un mensaje privado a cada
  participante de los grupos elegidos (`groupMetadata`), sin este número; usa `phoneNumber` si viene, si no el LID. Los filtros
  de siempre aplican; no se publica en el grupo. La pantalla avisa del riesgo (gente a la que quizás nunca le escribiste).
- **Confirmaciones de R12 siempre llegan** (`enviarAvisos` en ia/salida.ts): lo que te responde a ti (referencias
  `respuesta`, `asistente`, `pendientes`, `orden`) no cuenta para `avisos.max_dia` y sale aunque se haya llegado al máximo.
  Antes, con muchas preguntas, al pasar los 30 avisos del día se cancelaban también las confirmaciones.
- **"Déjame consultarlo" una sola vez** (lector.ts, `Contexto.consultando`): si el chat tiene una pregunta `esperando`
  (24 h), no se repite el texto de espera ni se crea otro código; lo nuevo que escribe el cliente se suma a esa pregunta
  y te llega un recordatorio con el mismo código (como mucho cada 10 min). La IA lo sabe por el prompt (`consultando`).
  Mientras espera, la conversación sigue: el prompt le pide responder todo lo demás normalmente, y solo ve la pregunta
  original (sin los "Después escribió", que la hacían callarse con todo). Si no tiene nada más que decir, sale un
  "Sigo consultándolo 🙏" como mucho cada `SIGO_CONSULTANDO_MS` (15 min). Antes de esto se quedaba callada hasta tu respuesta.
- **Respondiste directo en el chat** (`ia/preguntas.ts → respondidaEnElChat`): un mensaje desde el teléfono del
  negocio (`procesarMensajeSaliente`) o desde la Bandeja (`/enviar`) cierra las preguntas `esperando` de ese chat.
- **Órdenes desde tu WhatsApp** (`ia/ordenes.ts`, llamadas desde `leerDueno`): "pendientes" (o "pendientes de Cercado")
  lista las preguntas sin responder (72 h) con sus códigos; "mándale los horarios y la bienvenida al 7…" / "dile al 7…
  que…" (empieza con el verbo; el número antes del "que") deja en `siguelo_ia_salida` la respuesta rápida, la regla del bot
  o el texto, por el número del chat del cliente (o el que nombres; un encargado solo usa los de su negocio) y te confirma.
  "R12 mándale los horarios" hace lo mismo con el cliente de esa pregunta (no se aprende).
- **Llamadas perdidas** (`siguelo/llamadas.ts`, evento `call` en whatsapp/conexion.ts): offer → timeout/reject/terminate
  sin `accept` = no contestada; si `siguelo_ia.acciones.llamadas.activo`, le escribe `acciones.llamadas.texto` (una vez
  cada 6 h por cliente y número; referencia `llamada`). Se activa en IA → Ajustes → Qué puede hacer. Si WhatsApp no
  avisara el `accept` de una llamada contestada en el teléfono, también le escribiría: revisar con una llamada real.
- **Escribir a un número** (Bandeja, `NuevoChat.tsx`, botón junto a "Chats"): número, desde qué número, mensaje y una
  respuesta automática opcional (la bienvenida viene elegida); usa `/enviar` y `/respuestas-automaticas/:id/disparar`.
- **Ponerse al día sin repetidos** (`chatsSinRespuesta` en ia/alDia.ts): no lista los chats con la IA apagada, los de
  "Venta perdida" ni los que ya revisó sin responder (`siguelo_ia_lecturas.avisado.al_dia` = el último mensaje del cliente
  que vio; lo guarda `responderConversacion(…, atrasado)` cuando no responde). Si el cliente vuelve a escribir, aparece.
- **Editar masivo: imagen o PDF** también (`media_tipo`/`media_url`/`media_nombre` en la acción `editar`).
- **Varios masivos del mismo número a la vez** (`procesarMasivos`/`enviarUno` en masivos.ts): cada masivo tiene su propio
  ritmo (`ritmos`, por masivo); entre dos mensajes masivos del mismo número pasan al menos `ritmoMasivos.separacionMs` (15 s),
  así nunca salen juntos. Antes cada número mandaba solo el masivo más antiguo y los demás esperaban. El máximo por día
  (`enviadosHoy`) cuenta aparte los mensajes a personas y las publicaciones en grupos (`@g.us`). Prueba en `integracion-masivos.mts`.
- **Avisos con código no son "consultando"** (`ia/lector.ts`, `pagos/inscripcion.ts`): todo aviso (se inscribió, pagó,
  molesto) trae un código R para contestarle, pero solo las preguntas (`aprender = true`) dejan a la IA "consultando". Antes
  un "ya lo inscribí, gracias" la dejaba diciendo "sigo consultándolo". Los avisos de pago de un mismo chat sin contestar
  (24 h) usan el mismo código (se suma "Además: …") y el "⏳ no mandó sus datos" no se repite. `ver_pendientes` de Claude
  separa preguntas y avisos.
- **Clientes que llegan por anuncios** (`siguelo/anuncios.ts`, `anunciosRutas.ts`, Reportes → Anuncios, sección 57,
  tablas `siguelo_anuncio_chats` y `siguelo_anuncio_ajustes`): cada mensaje de un cliente pasa por `revisarAnuncio`
  (desde `whatsapp/origen-anuncio.ts`, después de guardarse). Se reconoce por el dato del anuncio de Meta
  (`contextInfo.externalAdReply` o `conversionSource`, en cualquier tipo de mensaje y dentro de temporales, con
  `normalizeMessageContent`; Instagram por `sourceApp`/enlace) o por una de las "frases del anuncio" (sin mayúsculas,
  tildes ni signos; sirve para TikTok). Se anota una vez por día por chat, con su número, y el contacto lleva la red en
  `origen` si no tenía. Al guardar frases se revisan los chats de los últimos 90 días (`revisarChatsAnteriores`). El
  reporte (`reporteAnuncios`) cuenta por número (de cuántos chats nuevos), por red, por anuncio y cuántos compraron
  (oportunidad ganada); también sale en `ver_reporte` de Claude. Las secretarias ahora son una lista (`secretarias`, una por
  turno); las columnas de la sección 56 quedan con la primera.
- **Secretaria de cada sucursal** (Negocios, `secretaria_telefono` y `secretaria_nombre`, sección 56): si el negocio
  la tiene, va en la ficha que lee la IA (con la regla de darla cuando el cliente pide algo muy puntual: un caso especial,
  coordinar una fecha, hablar o llamar a alguien) y en la lista de otras sucursales. Además, el "déjame consultarlo" y el
  "sigo consultándolo" llevan al final la línea "📞 Si prefieres coordinarlo directo, puedes llamar o escribir a … al …"
  (`lineaSecretaria` en `textos.ts`; no se agrega si la respuesta ya trae el número). El aviso al dueño sale igual. Se
  cambia también desde el Asistente o Claude (acción `ficha`).
- **Conectar con Claude** (Mi empresa → Conectar con Claude, `claude/`, tabla `siguelo_claves_claude`, sección 55): servidor
  MCP en `POST /mcp` (HTTP sin sesión, JSON-RPC: initialize, ping, tools/list, tools/call). La clave (`sgl_…`, se guarda
  solo su sha256) va en `Authorization: Bearer`, `X-Api-Key` o al final de la dirección (`/mcp/<clave>`). Solo dueño o
  supervisor, cuenta no bloqueada, ve solo sus líneas; 120 pedidos por minuto por clave; hasta 5 claves por usuario.
  Herramientas: ver_numeros, ver_etiquetas, ver_grupos, contar_destinatarios, leer_niveles, mandar_prueba, crear_masivo
  (queda **en pausa** con motivo "Creado desde Claude"), ver_masivos, cambiar_masivo (empezar/pausar/cancelar),
  editar_masivo, ver_pendientes, responder_pendiente, ver_configuracion (el mismo estado que ve el Asistente + contactos por
  etapa) y cambiar_configuracion (las acciones del Asistente: valida con `validar` y aplica con `aplicarUna` solo con
  `aplicar: true`). El Asistente ahora también cambia el stop (`seguimiento.stop`) y las acciones de la IA (`ia.acciones`).
  Más herramientas (cada grupo en su archivo, lo común en `claude/comun.ts`): `contactos.ts` (buscar_contacto, ver_chat,
  mandar_mensaje a una persona a nombre del usuario, cambiar_etapa, agregar_nota, ia_para_cliente), `pagos.ts` (ver_cursos,
  ver_pagos, revisar_pago = lo mismo que el botón de Pagos: deja `accion` y el servidor lo hace, ver_inscritos,
  revisar_inscritos de a 36 chats con `saltar`), `reportes.ts` (ver_reporte por número y período) y `respuestas.ts`
  (ver/guardar respuestas rápidas con negocios y "cuándo", ver_bot, cambiar_bot: prender/apagar y "cuándo"). No hay
  herramientas para borrar. Reusa los manejadores de `masivos/rutas.ts` (`manejarCrear`, …) con
  un req/res de mentira. Prueba: `npm run claude`.
- **Revisar inscritos** (Inscripciones → Revisar inscritos, `pagos/revisar.ts`, rutas `/siguelo/inscritos/candidatos` y
  `/siguelo/inscritos/leer`): de un curso y desde una fecha, junta los pagos (con el plan y el horario del grupo del aula, y si
  tiene cuenta en el aula por su celular) y los chats donde el cliente mandó foto/PDF o escribió algo de pagar o inscribirse.
  La IA lee esos chats de a 6 (el navegador los pide de a 12) y dice si dijo estar inscrito, alumno, nivel, horario y una nota.
  Muestra "Dijo que pagó · no hay pago", "Pago por revisar", los inscritos, un resumen por nivel y horario, y baja un CSV.
- **Masivos según qué tan interesados están** (`masivos/nivel.ts`, tabla `siguelo_nivel_interes`, sección 54): filtro
  `niveles` (nada · interes · decidiendo · inscrito). La IA lee los chats sin nivel o con actividad después de `hasta`, de a
  25 por consulta (los chats donde el cliente nunca escribió son "nada" sin la IA) y no usa más del 70 % del máximo de
  consultas del día. El navegador pide `/siguelo/masivos/leer-niveles` por tandas hasta que no falte ninguno; un masivo
  programado lee los que falten al empezar (`armar`). Con origen "chats" vale el chat de ese número; con otros, el más
  avanzado de sus chats; sin ningún chat = "nada"; chats sin leer quedan afuera. También `excluir_etapas` y
  `excluir_etiquetas` ("A todos menos estos"); en los niveles, "A todos menos estos" lo resuelve la pantalla mandando los otros niveles.
- **Código R**: si respondes un código que ya se respondió o no existe, te lo dice (antes, silencio). El encargado que escribe
  desde un chat guardado con LID se reconoce por su número real (`telefonoReal` en lector.ts, con `jidDestino`).
- **Versión de WhatsApp Web** (`versionVigente` en whatsapp/conexion.ts): desde el 1/12/2026 WhatsApp rechaza con 405
  (sin QR ni código, y todas las líneas se caen) la versión que publica Baileys (`fetchLatestBaileysVersion`,
  2.3000.1043857760). Ahora se pide la de `web.whatsapp.com/sw.js` (`fetchLatestWaWebVersion`), guardada 1 h; con un 405 se
  vuelve a preguntar; si no se puede, la de Baileys. Prueba: `integracion-version.mts`.
- **ID interno de WhatsApp (LID)** (`whatsapp/destino.ts`, sección 53): si un mensaje llega con `@lid` y no se sabe el
  número real, `contacto_telefono` queda con el LID (14-15 dígitos). Antes todos los envíos armaban `LID@s.whatsapp.net`
  (un número que no existe): WhatsApp aceptaba y no llegaba (y los masivos decían "no tiene WhatsApp"). Ahora todos los
  envíos usan `jidDestino(sock, telefono)`: número real con `signalRepository.lidMapping.getPNForLID`, si no `onWhatsApp`
  (¿teléfono largo de verdad?), si no `LID@lid`. Lo nuestro con `estado_entrega = 'error'` no cuenta como respuesta (alDia y
  `clienteUltimo`). `siguelo_marcar_no_entregados(hora del arreglo)` (una sola vez) marca lo viejo como no entregado y
  devuelve a la fila los envíos de masivos en marcha que fallaron por eso. En la Bandeja se ve "Sin número · ID de WhatsApp …1234".
  Pruebas: `integracion-destino.mts` y `probar-sql.mjs`.
- **La IA no responde encima de la bienvenida del bot**: si el bot eligió una regla de "primer mensaje" o "primer mensaje del
  día", `marcarBienvenida(conversacionId)` (whatsapp/mensajes-enviados-por-crm.ts) lo anota al elegirla (antes de su demora) y
  en cada paso, y sus mensajes quedan con origen `bot · bienvenida` (sección 49). La IA (`bienvenidaDespues` en lector.ts) no
  responde si el último mensaje del cliente es de antes del último paso de la bienvenida (+5 s); cuando el cliente vuelve a
  escribir, sigue normal. "Responder con IA" y "ponerse al día" no se frenan por esto. Otros envíos del bot (palabras clave)
  no cambian: la IA igual responde la pregunta.
- **"Déjame consultarlo" + seguir la conversación** (`ia/contexto.ts` campo `seguir`, `gestionarRespuesta` en lector.ts,
  `redactar` en dueno.ts): si la IA no sabe algo (modo "espera"), manda el texto de espera + "Mientras tanto, ¿…?" (algo de la
  ficha relacionado con lo que conversan). Si el "déjame consultarlo" salió hace < 2 min, manda solo el "mientras tanto". Cuando
  el dueño responde con el código, la IA retoma la pregunta ("Justo me confirmaron sobre…") con los últimos 8 mensajes del chat.
- **La IA lee cada número por separado** (sección 51, `siguelo/candados.ts`): antes había un solo candado de lectura para
  todo el CRM (un chat a la vez, de cualquier número) y "Responder con IA" se rendía a los 10 s. Ahora `lectorDe(lineaId)` da
  un candado por número: números distintos leen a la vez; el botón espera su turno hasta 1 min; "ponerse al día" cede el paso
  solo a lo nuevo de su número. `siguelo_ia_por_leer(p_empresa, p_quieto_seg, p_linea)`: la vuelta de respaldo pide número
  por número (sin número trae solo los 20 más viejos de todo el CRM). Sin la sección 51, `pendientesPorLeer` filtra en código.
  Pruebas: `integracion-candados.mts` y `probar-sql.mjs`.
- **Permisos livianos** (sección 50): `mensajes_select/insert`, `mensajes_programados_todo` y `contacto_etiquetas_*` decían
  "conversacion_id in (todos los chats que puedes ver)": Supabase Realtime revisa la política en cada cambio y por cada
  pestaña, y con miles de chats eso era ~1 s por vez (74 % del tiempo de la base, la consulta `wal->>…` de Realtime en
  Query Performance) y abrir un chat tardaba segundos. Ahora `siguelo_ve_conversacion(id)` y `siguelo_ve_contacto_id(id)`
  (security definer) revisan solo ese chat o contacto. Mismos permisos (los prueba probar-sql.mjs).
- **De dónde salió cada mensaje** (sección 49, `siguelo_origenes`, `siguelo/origen.ts`, `BurbujaMensaje.tsx`): debajo de cada
  mensaje nuestro, en chiquito: Seguimiento · etapa y paso (siguelo_cola.mensaje_id), Cita, Masivo · nombre
  (siguelo_masivo_envios), IA / respuesta rápida / QR / grupo / pase / inscripción (siguelo_ia_salida), Bot, Programado,
  Desde el teléfono, Automático (`siguelo_mensaje_origen`, lo escribe el servidor con `marcarOrigen`) o el nombre de quien
  lo escribió (agente_id). La página lo pide al abrir un chat y 2,5 s después de cada mensaje nuevo. Sin la sección 49,
  sin etiquetas. Pruebas: `probar-sql.mjs` y `npm run banco` → `?vista=burbujas`.
- **Links de grupo con tarjeta** (`siguelo/linkDeGrupo.ts`): un texto con un link `chat.whatsapp.com/…` sale en el mismo
  mensaje (el link sigue en el texto) con la tarjeta del grupo (`linkPreview`: nombre y participantes con
  `groupGetInviteInfo`, foto con `profilePictureUrl` + `extractImageThumb`; guardada 6 h por link, 10 min si WhatsApp no
  contestó). WhatsApp pone la tarjeta arriba del texto. Sin mensajes de más. El pie de una imagen no lleva tarjeta.
  Lo hacen `enviarConReintento`, `enviarPaso` del bot, la bandeja y la prueba de masivos. Prueba: `integracion-grupo.mts`.
- **Pagos** (`pagos/`): cada 10 s, `inscripcion.ts` toma las fotos/PDF nuevas de clientes en números con cursos
  (`siguelo_pagos_por_leer`), las manda a la IA con visión, y `comprobante.ts` decide sin IA (monto, destinatario, fecha,
  transacción repetida, señales de edición). Confirmado → documento en la ficha, oportunidad ganada, etapa ganada, pide los
  datos (`campos_personalizados` / `contacto_campos`) y manda el link. Los mensajes salen por `siguelo_ia_salida` (origen `pago`).
  Mientras hay un pago en curso, el lector no le responde a ese cliente. Desde la pantalla se pide `accion` = confirmar/rechazar.
- **Asistente** (`ia/asistente.ts`, rutas `/siguelo/ia/asistente` y `/aplicar`): arma el estado real (etapas con sus
  textos, ajustes, negocios, IA, cursos, registro) más un manual del CRM; la IA responde y propone acciones (`secuencia`,
  `seguimiento`, `adaptar`, `ia`, `ficha`, `palabras`) que se validan en el servidor y se guardan en `siguelo_asistente`.
  Se hacen solo con "Aplicar" (una sola vez).

- **Cuándo la usa la IA** (`siguelo_cuando_ia`, sección 27): el texto de cada respuesta rápida o regla del bot va al prompt
  del lector; la IA devuelve `bot` y `salida.ts` lanza la regla con `enviarPasos` / `iniciarFlujo` del bot del profe
  (origen `bot`). Si un flujo espera la respuesta del cliente (`bot_sesiones`), el lector no responde.
- **Sistema del club** (`club/`, sección 28): `club.ts` llama a las funciones públicas del club (`publico_sucursales`,
  `publico_cursos` con el cupo de cada grupo, `publico_tarifas`) y, como vendedor (correo `usuario@usuarios.infinitychess.local`),
  a `vendedor_yo`, `vendedor_reservar` y `vendedor_reservas`, y sube la foto al almacenamiento `reservas`. La clave y la
  contraseña están en `siguelo_club` (sin permisos para la página). `pagos/reserva.ts` arma la reserva igual que el panel de
  vendedores (total sugerido con las tarifas, celular sin 591, fecha de inicio). En `inscripcion.ts`, un curso con `club`
  junta los datos (`completarClub`), deja la reserva (`crearReserva`, estado `reservado`) y cada 2 min revisa si la
  aprobaste (`revisarReservas`) para mandar el link.

- **Usuarios** (`usuarios/`, secciones 29 a 31): `siguelo_accesos` guarda jefe, dueño principal, números y vencimiento.
  Las funciones `siguelo_ve_linea`, `siguelo_ve_contacto`, `siguelo_es_subordinado` y `siguelo_nivel` reemplazan los
  permisos del curso (contactos, chats, mensajes, programados, números y usuarios); `usuario_actual()` ahora no devuelve
  a un usuario desactivado o vencido. En el servidor, `usuarios/rutas.ts` crea/edita/elimina con la jerarquía y
  `usuarios/proteger.ts` (`conNumero`) exige sesión y acceso al número en `/enviar`, `/etiquetas`, `/lineas/*` y el bot;
  la página manda el token con `conSesion()` (lib/backend.ts). La ruta del curso `POST /usuarios` quedó cerrada (410).

- **Redes sociales** (`redes/`, secciones 32 a 34): `meta.ts` habla con la Graph API (v26.0, firma `appsecret_proof`):
  login (`config_id` o `scope`), token largo, páginas e Instagram de `/me/accounts`, comentarios (FB `/{página}/feed`,
  IG `/{ig}/media`), responder, ocultar y borrar. No usa webhooks (piden modo Live + acceso avanzado): cada 60 s
  `revisarRedes` revisa cada cuenta activa cada 3 min. `redes.ts` decide con la IA (responder / preguntar / negativo / spam /
  ignorar) usando la ficha, el club en vivo y `siguelo_aprendido`; las respuestas salen con 1 a 6 min de espera y distintas
  a las últimas. "Preguntar" manda un aviso con código `R{n}` (`siguelo_redes_codigo()`); `leerRespuestasDueno` lee tu
  respuesta en el chat con tu número personal, la IA la redacta, se publica y queda en `siguelo_aprendido` (que también usa
  el lector de WhatsApp). App y tokens en `siguelo_meta_app` / `siguelo_redes_tokens` (sin permisos para la página).
  Rutas en `redes/rutas.ts`: `/siguelo/meta/app`, `/iniciar`, `/volver` (sin sesión, validada con `state`), `/token`
  (plan B), `/siguelo/redes/responder` y la página pública `/siguelo/privacidad`.

- **Mensajes masivos** (`masivos/`, secciones 7b y 35): `siguelo_masivos` (número, versiones del texto, imagen/PDF,
  filtro, horario, pausa y tope) y `siguelo_masivo_envios` (una fila por teléfono, en orden al azar). Las tablas van en la
  7b porque `siguelo_actividad` (sección 8) no cuenta un masivo como "le escribiste" (tampoco `motor.ts` ni
  `hayNovedadSinRevisar` de `cola.ts`). `masivos.ts`: cada 5 s, un envío por número (el masivo más antiguo primero), solo en
  su horario, pausa al azar, tope por día por número sumando todos sus masivos, revisa `onWhatsApp` antes de enviar, crea
  el contacto y el chat si no existen, y se pausa solo con 3 errores seguidos. `motivo` = `fuera` / `tope` /
  `desconectado` (la pantalla lo explica) o el texto de la pausa. Rutas en `masivos/rutas.ts` (dueños y gerentes, con
  acceso al número): `/siguelo/masivos/contar`, `/siguelo/masivos`, `/:id/accion`, `/prueba` y `/grupos`.
  Sección 40: con filtros (no una lista pegada) la lista se arma AL EMPEZAR (`armado_en` null → `armar()` en
  `procesarMasivos`, con todos los que correspondan en ese momento). Filtro `con_interes` / `intereses` (lo que anotó la IA
  en `siguelo_ia_lecturas.interes`), `grupos` (jid `@g.us`: se publica tal cual, sin contacto ni chat; origen `grupos` =
  solo grupos). `adaptar`: `masivos/adaptar.ts` reescribe cada mensaje fiel al original con lo que el cliente contó.
- **Avisos por negocio y códigos** (secciones 38 y 40): `siguelo_negocios.avisos_telefono` (vacío = el general);
  `negocios.ts` → `telefonoAvisosDe` y `numerosDeAvisos` (todos tus números: la IA no les responde y leen "R12"). Todo
  aviso de la IA sobre un cliente y los de pagos que piden intervención (⚠️ ❌ ⏳) traen código; `aprender` solo en
  preguntas ("pregunta"/"fuera"). La confirmación va al número que respondió.

- **Aula virtual** (`aula/`, sección 36): otro proyecto de Supabase (Aula Infinity Chess). `aula.ts` entra con una cuenta de
  profesor o director (correo `usuario@aula.infinitychess.local`), lee `planes` y `grupos` (REST), busca al alumno con
  `listar_personas` (mismo celular y nombre; hermanos con el mismo celular = cuentas distintas), crea la cuenta con la
  función `cuentas` (`accion: 'crear'`, usuario = nombre + apellido + 3 últimos dígitos, contraseña temporal de 6 números)
  y llama `registrar_inscripcion` con las fechas como la página del aula (si tiene una vigente, empieza al día siguiente;
  con clases y grupo, hasta la última clase; si no, desde + días − 1). Credenciales en `siguelo_aula`; la página ve
  `siguelo_aula_info`. Un curso con `aula` (precio 0): en `inscripcion.ts`, `completarAula` lee la conversación con la IA
  (alumno y plan; si no, el único plan o el único con ese precio), pide lo que falta y `inscribirAula` anota
  `pago.aula.inscrito_en` (nunca se inscribe dos veces; la contraseña no se guarda). `datosAulaParaIA` va al lector, a
  "Probar" y a Redes (solo si hay un curso del aula para ese negocio). Rutas en `aula/rutas.ts`.

- **Ubicación y silencios de la IA** (sección 37): cada negocio tiene `ubicacion` (link de Google Maps o "lat, lng"). La IA
  ve "UBICACIONES EN EL MAPA" (`u0` = este negocio, `u1`… otras sucursales) y devuelve `"ubicacion"`; `salida.ts` manda el
  pin (`ia/ubicacion.ts`: lee las coordenadas del link, sigue los links cortos `maps.app.goo.gl`; si no puede, manda el
  link) y en el chat queda "📍 Ubicación de …: link". Se puede mandar todas las veces. Si la IA no sabe algo: siempre te
  avisa (tipo "pregunta") y el registro dice por qué no respondió; el "déjame consultarlo" se repite como mucho cada 30 min.
  La IA espera 20 s (antes 45 s) a que el cliente termine de escribir. Reglas del prompt: ante horarios u opciones en
  general, primero pregunta qué le interesa; cada opción en su línea.

- **Pagado a otra cuenta → para revisar** (sin SQL): en `pagos/comprobante.ts` el control `destinatario` ya no es grave.
  Antes, un comprobante pagado a otra cuenta se rechazaba solo ("el pago no fue hecho a nuestra cuenta") y eso rechazó
  pagos reales hechos a la cuenta de otra sucursal (había un solo curso del club con la cuenta de Quillacollo para todas)
  y recibos de pagos en la sucursal. Ahora queda "revisar" con el detalle "Pagado a: …" y al cliente se le dice que se está
  revisando. Lo correcto a largo plazo: un curso por sucursal con su cuenta y su QR.

- **Frases comunes de anuncios** (sin SQL): `FRASES_COMUNES` en `anuncios.ts` (los textos que WhatsApp deja escritos al tocar
  "Enviar mensaje": "Quiero más información", "Vi su anuncio"…) se reconocen siempre junto con las tuyas. Una frase solo
  cuenta si inicia el chat (`esInicioDeChat`: el cliente no escribió en esa conversación el día anterior). Claude y el
  asistente guardan tus frases con la acción `frases_anuncio`. El contacto directo de una sucursal puede ser un encargado
  ("Prof. Gustavo"): si el nombre empieza con un cargo no se le llama secretaria (`textos.ts`).

- **Consultas al sistema del club (2026-12-10):** el sistema del club tiene funciones `crm_*` (migración
  `20261211000000_consultas_crm.sql` de ese repositorio) que solo responden si el Director marca «Consultas del CRM de
  WhatsApp» en el vendedor con que entra el CRM (pantalla Vendedores); cada consulta queda en la auditoría del club y solo
  ve las sucursales del vendedor. En el CRM: `club/consultas.ts` (sin permiso devuelven null y todo sigue como antes).
  1) **Comprobante en PDF:** al aprobarse una reserva se busca el comprobante con el celular del chat
  (`crm_comprobantes_por_celular`) y se le manda el mensaje del club + el PDF (`club/comprobantePdf.ts` es copia del
  generador del club, commit 804a68b; el logo va en `club/logoClub.ts`; el PDF se sube a `media/comprobantes/…`). Si aún
  no está, se busca cada 10 min durante un día (`club.comprobante_listo` / `club.comprobantes` en el pago).
  2) **La IA ve a la familia:** si el celular del chat es de un papá o mamá del club, el contexto trae a sus hijos con
  curso, horario, hasta cuándo pagó y saldo (`familiaParaIA`, 10 min en memoria).
  3) **Recibos de papel:** la lectura marca `es_recibo_club` (logo del club) y `numero_recibo`; se verifica con
  `crm_verificar_recibo`. Si está y no se anuló: venta ganada sin reserva y se le agradece. Si no está, se ve editado, está
  anulado o no se puede verificar: queda para revisar (nunca se rechaza solo); sin número legible se le pregunta la
  sucursal. Confirmar a mano un recibo no crea reserva. El mismo recibo (o el PDF que le mandamos) no cuenta dos veces.
  4) **Comprobantes registrados directo en el sistema** (`club/avisos.ts`, sección 58): cada minuto, solo mientras
  atiende el club (`atiendeElClub`: en `VACACIONES` —hoy hasta el 31/01/2027— de lunes a sábado 8–19; en clases,
  lunes, miércoles y viernes 14–19 y sábado 9–12; las vacaciones de invierno hay que agregarlas), se piden los nuevos (`crm_comprobantes_nuevos`: inscripciones, pagos de
  mensualidad o saldo y ventas, de los últimos 4 días como mucho, desde `siguelo_club_avisos.desde` y con 15 min de
  margen) y al papá o mamá se le manda, desde el número de su sucursal (negocio con ese `club_sucursal_id`), el mensaje
  del club y el PDF; solo en una inscripción, además el link del grupo (el de la sucursal en el sistema o el del curso
  del CRM). Lo registrado fuera de horario sale cuando el club vuelve a atender. El contacto pasa a la etapa ganada. Sin celular del tutor
  (p. ej. una venta a alguien de afuera) no se manda nada.
  `siguelo_club_enviados` evita mandar un comprobante dos veces (también entre esto y las reservas del CRM). Lo
  registrado antes de pegar la sección 58 no se manda.
  Una renovación ("Dar de alta / renovar" también emite comprobante de inscripción) recibe el comprobante sin repetir el
  link del grupo si ya se le mandó uno antes. Cuesta una consulta al club por minuto en horario (no usa la IA).
- **Ponerse al día desde Claude:** herramientas `ver_al_dia` y `ponerse_al_dia` del conector (`claude/alDia.ts`), igual que el botón.
- **Comentarios de anuncios (2026-12-11):** `meta.ts` también lee `/{página}/ads_posts` (las publicaciones de los
  anuncios no salen en el feed). Pide `pages_manage_ads` y `ads_management`: las cuentas conectadas antes deben volver a
  conectarse (y si la app usa una Configuración de Facebook Login para empresas, agregarle esos permisos).
  `ver_configuracion` (Claude) ahora muestra las cuentas de Redes sociales y lo que hizo la IA con sus comentarios.

- **Grupo de padres (`club/grupoPadres.ts`, sección 59):** cada 5 min revisa si ya son las 18:30 (zona de Ajustes) y si hoy
  no se hizo. Pide `crm_familias_nuevas(p_desde)` al club (migración 20261212000000 del sistema; la primera vez sin fecha =
  todas las vigentes; después desde el `corte` anterior menos 1 hora). Por cada grupo marcado `padres` de un negocio, con
  las familias de sus `sucursales_club`: `groupGetInviteInfo` + `groupMetadata` (¿está?, ¿somos admin?), venta ganada
  (`cambiarEtapa`), `groupParticipantsUpdate(add)` (200 añadido · 409 ya estaba · 403/408/otro → link) y, si no, el link
  (no se repite si un masivo ya se lo mandó en 7 días). Una fila por celular y grupo en `siguelo_grupo_padres`; los de
  `link` se revisan 30 días para ver si entraron. Si el número está desconectado no guarda el corte (reintenta). Resumen:
  `siguelo_ia_salida` (aviso `grupo_padres`) y `siguelo_club_info.grupos_resumen`. La IA no ofrece grupos `padres`.
  Prueba: `pruebas-siguelo/integracion-grupo-padres.mts`.

### Pendientes conocidos e ideas
- La IA no ve las fotos del cliente (salvo comprobantes en Pagos).
- El selector de etapa dentro del chat (curso: `HiloMensajes`/`PanelContacto`) lista etapas de todos los embudos.
- Dashboard y Reportes no separan por embudo.
- El seguimiento es uno por cliente (por el número de su chat principal).
- Las respuestas del Bot y lo escrito desde el teléfono cuentan como "le escribiste" (arrancan la reactivación).
- Pagos: no hay "esperar a que el dinero llegue al banco" (el otro proyecto lo tiene); los comprobantes en PDF dependen de
  que el modelo de OpenAI elegido acepte archivos.
- El Asistente todavía no crea cursos, etapas ni campos (dice en qué pantalla se hace).
- Archivos (bucket `media`): son públicos por su enlace (rutas con ids difíciles de adivinar) y cualquier usuario con
  sesión puede subir ahí, como en el CRM del curso. Si algún día hace falta, separar por cuenta (carpeta por empresa).
- **Mensajes privados de Facebook e Instagram (fase B):** responder DMs a clientes pide **acceso avanzado** a
  `pages_messaging` / `instagram_manage_messages`, con **revisión de la app** y **verificación del negocio** en Meta, y
  se responde dentro de las 24 h del último mensaje del cliente. Con eso, se agregaría como otro "canal" del lector de IA.
- **TikTok:** su API de comentarios y mensajes no está abierta a cuentas comunes (pide aprobación de desarrollador y
  responder mensajes depende del país). Por ahora no se puede.
- Aula: no revisa cupos de los grupos ni deja la inscripción "para aprobar" (se inscribe sola al confirmarse el pago; si
  algo falla queda en Pagos). Si un alumno ya tiene cuenta con otro celular o con otro nombre, se le crea otra.
- Masivos: con PDF, en el chat del CRM se ve el archivo (el texto va como leyenda en WhatsApp y queda en el detalle del
  envío). No hay "darse de baja" propio: los que dicen "stop" pasan a Venta perdida (si el stop está activo en Seguimiento)
  y el filtro por defecto los deja fuera. Máximo 5000 personas por envío.
- Redes: si hay más de 10 comentarios nuevos en 3 min, el resto sale en la vuelta siguiente; solo mira las últimas 10
  publicaciones de cada cuenta.
- Sistema del club: si el comprobante llega en PDF, la reserva queda sin foto y con "pagado por QR" en 0 (la nota lo dice);
  el total sugerido es aproximado (tu sistema lo recalcula al registrar). Una reserva es de una sucursal.
