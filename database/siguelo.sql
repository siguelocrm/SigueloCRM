-- =========================================================
-- SígueloCRM: seguimiento automático (Fase 1), negocios por número (Fase 2),
-- IA que responde (Fase 3), palabras y citas (Fase 4), inscripción con pago (Fase 5),
-- la IA en el seguimiento y el asistente
--
-- Recordatorios y reactivaciones por etapa del embudo, con una cola segura
-- (horario, tope diario y pausas al azar), traídos de la extensión SígueloCRM.
-- Varios números en el mismo CRM, cada uno con su negocio (sección 9 en adelante).
-- Y la IA que responde con la ficha de cada negocio (sección 13 en adelante).
--
-- Cómo usarlo: en tu proyecto de Supabase entra a "SQL Editor", pega TODO
-- este archivo y pulsa "Run". Es seguro repetirlo: no borra nada.
--
-- Va aparte de instalar.sql y actualizar.sql (los del curso) para que puedas
-- seguir trayendo las mejoras del profe sin mezclar los archivos.
-- =========================================================

-- ---------- 1. Ajustes generales (uno por empresa) ----------
create table if not exists siguelo_ajustes (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  -- Apagado hasta que lo actives en la pantalla "Seguimiento".
  activo boolean not null default false,
  -- Los contactos que ya estaban en su etapa antes de esta fecha no reciben
  -- recordatorios (así no le llegan mensajes a todo tu historial de golpe).
  activado_en timestamptz,
  -- "Pausar todo": la cola no envía nada hasta que lo quites.
  pausado boolean not null default false,
  motivo_pausa text,
  zona_horaria text not null default 'America/La_Paz',
  hora_inicio text not null default '08:00',
  hora_fin text not null default '20:00',
  -- El tope diario y las pausas se cuentan por cada número de WhatsApp.
  pausa_min_seg integer not null default 45 check (pausa_min_seg between 0 and 3600),
  pausa_max_seg integer not null default 120 check (pausa_max_seg between 0 and 3600),
  maximo_diario integer not null default 30 check (maximo_diario between 0 and 1000),
  min_entre_misma_persona_min integer not null default 60 check (min_entre_misma_persona_min between 0 and 10080),
  no_recordar_si_escribio_horas numeric not null default 24 check (no_recordar_si_escribio_horas >= 0),
  atraso_max_reactivacion_horas numeric not null default 12 check (atraso_max_reactivacion_horas >= 0),
  ciclos_reactivacion_cada_horas numeric not null default 24 check (ciclos_reactivacion_cada_horas >= 0),
  -- Pie que se agrega al final de cada mensaje automático: { activo, variantes: [] }
  pie jsonb not null default '{"activo": false, "variantes": []}'::jsonb,
  actualizado_en timestamptz not null default now()
);

-- ---------- 2. Mensajes de cada etapa del embudo ----------
-- recordatorios / reactivacion: { activa, modo: 'origen' | 'encadenado', pasos: [{ horas, variantes: [] }] }
-- al_terminar: { etapa_id, dias } → pasar sola a otra etapa al terminar sin respuesta.
-- En los textos se puede usar {nombre} y {sucursal} (el nombre del número en Conexiones).
create table if not exists siguelo_etapas (
  id uuid primary key default gen_random_uuid(),
  etapa_id uuid not null references etapas_venta (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  -- Para la fase de negocios por número: textos propios de un negocio que
  -- reemplazan a los generales. null = los de todos (hoy siempre es null).
  negocio_id uuid,
  recordatorios jsonb not null default '{"activa": false, "modo": "origen", "pasos": []}'::jsonb,
  reactivacion jsonb not null default '{"activa": false, "modo": "encadenado", "pasos": []}'::jsonb,
  al_terminar jsonb not null default '{"etapa_id": null, "dias": 0}'::jsonb,
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_etapas_empresa_idx on siguelo_etapas (empresa_id);
-- Una sola configuración general por etapa, y una por negocio.
create unique index if not exists siguelo_etapas_unica_idx
  on siguelo_etapas (etapa_id, coalesce(negocio_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ---------- 3. En qué va cada contacto ----------
-- rec:   { etapa_id, origen, paso, ultimo_envio, previo }          (tiempos en milisegundos)
-- react: { etapa_id, activo, ciclo, inicio, origen, paso, ultimo_envio }
create table if not exists siguelo_seguimientos (
  contacto_id uuid primary key references contactos (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  rec jsonb,
  react jsonb,
  -- El cliente respondió y espera que lo atiendas: los recordatorios esperan.
  respondio boolean not null default false,
  pausado boolean not null default false,
  -- Último mensaje del cliente y último tuyo ya revisados por el motor.
  visto_cliente timestamptz,
  visto_agente timestamptz,
  ultimo_automatico timestamptz,
  ultimo_texto_auto text,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_seguimientos_empresa_idx on siguelo_seguimientos (empresa_id);

-- ---------- 4. Cola de envío ----------
create table if not exists siguelo_cola (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_id uuid not null references contactos (id) on delete cascade,
  conversacion_id uuid not null references conversaciones (id) on delete cascade,
  linea_id uuid not null,
  telefono text not null,
  tipo text not null check (tipo in ('rec', 'react')),
  etapa_id uuid,
  paso integer not null,
  token text not null,
  -- Ej. "Primer Contacto · Recordatorio 1"
  nombre text not null,
  variantes text[] not null default '{}',
  vence timestamptz not null,
  max_atraso_ms bigint,
  -- Adelantado a mano: el motor ya no le cambia la hora.
  fijo boolean not null default false,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'enviando', 'enviado', 'cancelado', 'error')),
  -- Cancelado por una persona desde la pantalla: ese paso se salta.
  a_mano boolean not null default false,
  texto text,
  motivo text,
  mensaje_id uuid,
  whatsapp_id text,
  creado_en timestamptz not null default now(),
  cerrado_en timestamptz
);
create index if not exists siguelo_cola_pendientes_idx on siguelo_cola (empresa_id, estado, vence);
create index if not exists siguelo_cola_contacto_idx on siguelo_cola (contacto_id);
create index if not exists siguelo_cola_mensaje_idx on siguelo_cola (mensaje_id) where mensaje_id is not null;
create index if not exists siguelo_cola_whatsapp_idx on siguelo_cola (whatsapp_id) where whatsapp_id is not null;

-- ---------- 5. Cuántos salieron cada día por número (para el tope diario) ----------
create table if not exists siguelo_contador (
  empresa_id uuid not null references empresas (id) on delete cascade,
  linea_id uuid not null references lineas_whatsapp (id) on delete cascade,
  fecha text not null,
  enviados integer not null default 0,
  primary key (empresa_id, linea_id, fecha)
);

-- ---------- 6. Registro: lo último que hizo el seguimiento ----------
create table if not exists siguelo_registro (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete cascade,
  tipo text not null,
  texto text not null,
  creado_en timestamptz not null default now()
);
create index if not exists siguelo_registro_empresa_idx on siguelo_registro (empresa_id, creado_en desc);

-- ---------- 7. Permisos (Row Level Security) ----------
-- El servidor usa la clave secreta y no pasa por estas reglas. Desde la página:
-- todos los de la empresa ven; los ajustes y los mensajes de cada etapa solo
-- los cambian el dueño y los supervisores.
alter table siguelo_ajustes enable row level security;
alter table siguelo_etapas enable row level security;
alter table siguelo_seguimientos enable row level security;
alter table siguelo_cola enable row level security;
alter table siguelo_contador enable row level security;
alter table siguelo_registro enable row level security;

drop policy if exists "siguelo_ajustes_select" on siguelo_ajustes;
create policy "siguelo_ajustes_select" on siguelo_ajustes for select
  using (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_ajustes_admin" on siguelo_ajustes;
create policy "siguelo_ajustes_admin" on siguelo_ajustes for all
  using (
    empresa_id = (select empresa_id from usuario_actual())
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  )
  with check (
    empresa_id = (select empresa_id from usuario_actual())
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  );

drop policy if exists "siguelo_etapas_select" on siguelo_etapas;
create policy "siguelo_etapas_select" on siguelo_etapas for select
  using (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_etapas_admin" on siguelo_etapas;
create policy "siguelo_etapas_admin" on siguelo_etapas for all
  using (
    empresa_id = (select empresa_id from usuario_actual())
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  )
  with check (
    empresa_id = (select empresa_id from usuario_actual())
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  );

-- Pausar un contacto o marcarlo como atendido lo puede hacer cualquiera de la empresa.
drop policy if exists "siguelo_seguimientos_select" on siguelo_seguimientos;
create policy "siguelo_seguimientos_select" on siguelo_seguimientos for select
  using (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_seguimientos_update" on siguelo_seguimientos;
create policy "siguelo_seguimientos_update" on siguelo_seguimientos for update
  using (empresa_id = (select empresa_id from usuario_actual()))
  with check (empresa_id = (select empresa_id from usuario_actual()));

-- Cancelar o adelantar un mensaje de la cola, también.
drop policy if exists "siguelo_cola_select" on siguelo_cola;
create policy "siguelo_cola_select" on siguelo_cola for select
  using (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_cola_update" on siguelo_cola;
create policy "siguelo_cola_update" on siguelo_cola for update
  using (empresa_id = (select empresa_id from usuario_actual()))
  with check (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_contador_select" on siguelo_contador;
create policy "siguelo_contador_select" on siguelo_contador for select
  using (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_registro_select" on siguelo_registro;
create policy "siguelo_registro_select" on siguelo_registro for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- ---------- 7b. Mensajes masivos (van acá porque la sección 8 los usa; el resto en la sección 35) ----------
-- Un envío masivo: desde qué número, el mensaje (varias versiones: sale una al
-- azar), a quiénes (filtro) y a qué ritmo (horario, pausa al azar, tope por día).
create table if not exists siguelo_masivos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  nombre text not null,
  linea_id uuid not null references lineas_whatsapp (id) on delete cascade,
  textos text[] not null default '{}',
  -- Imagen o PDF (opcional): el texto va como leyenda de la imagen o en un mensaje aparte del PDF.
  media_tipo text check (media_tipo is null or media_tipo in ('imagen', 'pdf')),
  media_url text,
  media_nombre text,
  filtro jsonb not null default '{}'::jsonb,
  estado text not null default 'programado'
    check (estado in ('programado', 'enviando', 'pausado', 'terminado', 'cancelado')),
  inicia_en timestamptz not null default now(),
  zona_horaria text not null default 'America/La_Paz',
  hora_inicio text not null default '08:00',
  hora_fin text not null default '20:00',
  pausa_min_seg integer not null default 40 check (pausa_min_seg >= 10),
  pausa_max_seg integer not null default 120 check (pausa_max_seg >= 10),
  maximo_diario integer not null default 150 check (maximo_diario between 1 and 1000),
  total integer not null default 0,
  enviados integer not null default 0,
  errores integer not null default 0,
  motivo text,
  creado_por uuid references usuarios (id) on delete set null,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  terminado_en timestamptz
);

-- A quién le toca: una fila por número de teléfono.
create table if not exists siguelo_masivo_envios (
  id uuid primary key default gen_random_uuid(),
  masivo_id uuid not null references siguelo_masivos (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete set null,
  telefono text not null,
  nombre text,
  orden integer not null default 0,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'enviando', 'enviado', 'error', 'cancelado')),
  texto text,
  motivo text,
  mensaje_id uuid,
  whatsapp_id text,
  enviado_en timestamptz,
  unique (masivo_id, telefono)
);
create index if not exists siguelo_masivo_envios_pendientes_idx on siguelo_masivo_envios (masivo_id, estado, orden);
create index if not exists siguelo_masivo_envios_mensaje_idx on siguelo_masivo_envios (mensaje_id) where mensaje_id is not null;
create index if not exists siguelo_masivo_envios_whatsapp_idx on siguelo_masivo_envios (whatsapp_id) where whatsapp_id is not null;

-- ---------- 8. Actividad de cada contacto (la usa el servidor) ----------
-- Por cada contacto que está en una etapa con mensajes configurados: su chat
-- (la conversación abierta o la más reciente) y cuándo fue el primer mensaje,
-- el último del cliente, el último nuestro y el último nuestro escrito a mano
-- (sin contar los que mandó el propio seguimiento ni los mensajes masivos).
create or replace function siguelo_actividad(p_empresa uuid)
returns table (
  contacto_id uuid,
  telefono text,
  nombre text,
  etapa_id uuid,
  etapa_actualizada_en timestamptz,
  contacto_creado_en timestamptz,
  conversacion_id uuid,
  linea_id uuid,
  primer_mensaje timestamptz,
  ultimo_cliente timestamptz,
  ultimo_saliente timestamptz,
  ultimo_manual timestamptz
)
language sql
stable
set search_path = public
as $$
  with contactos_en_seguimiento as (
    select c.id, c.telefono, c.nombre, c.etapa_id, c.etapa_actualizada_en, c.creado_en
    from contactos c
    where c.empresa_id = p_empresa
      and (
        c.etapa_id in (select se.etapa_id from siguelo_etapas se where se.empresa_id = p_empresa)
        -- Las etapas normales sin mensajes propios usan los de la primera etapa de su embudo (motor.ts).
        or (
          c.etapa_id in (select ev.id from etapas_venta ev where ev.empresa_id = p_empresa and ev.tipo = 'normal')
          and exists (select 1 from siguelo_etapas se2 where se2.empresa_id = p_empresa)
        )
      )
  ),
  chats as (
    select cv.id, cv.linea_id, cv.contacto_telefono, cv.estado, cv.ultima_actividad
    from conversaciones cv
    join lineas_whatsapp l on l.id = cv.linea_id
    where l.empresa_id = p_empresa
      and cv.contacto_telefono in (select telefono from contactos_en_seguimiento)
  ),
  chat_principal as (
    select distinct on (contacto_telefono) contacto_telefono, id, linea_id
    from chats
    order by contacto_telefono, (estado = 'abierto') desc, ultima_actividad desc
  ),
  tiempos as (
    select
      ch.contacto_telefono,
      min(m.creado_en) as primer_mensaje,
      max(m.creado_en) filter (where m.remitente = 'cliente') as ultimo_cliente,
      max(m.creado_en) filter (where m.remitente = 'agente') as ultimo_saliente,
      max(m.creado_en) filter (
        where m.remitente = 'agente'
          and not exists (select 1 from siguelo_cola q where q.mensaje_id = m.id)
          and (m.whatsapp_id is null or not exists (select 1 from siguelo_cola q where q.whatsapp_id = m.whatsapp_id))
          and not exists (select 1 from siguelo_masivo_envios x where x.mensaje_id = m.id)
      ) as ultimo_manual
    from chats ch
    join mensajes m on m.conversacion_id = ch.id
    group by ch.contacto_telefono
  )
  select
    c.id, c.telefono, c.nombre, c.etapa_id, c.etapa_actualizada_en, c.creado_en,
    cp.id, cp.linea_id,
    t.primer_mensaje, t.ultimo_cliente, t.ultimo_saliente, t.ultimo_manual
  from contactos_en_seguimiento c
  join chat_principal cp on cp.contacto_telefono = c.telefono
  left join tiempos t on t.contacto_telefono = c.telefono;
$$;

-- Solo el servidor la usa: desde la página no se puede llamar.
revoke execute on function siguelo_actividad(uuid) from public, anon, authenticated;
grant execute on function siguelo_actividad(uuid) to service_role;

-- =========================================================
-- Fase 2: negocios por número
-- Un solo CRM con varios números, y cada número trabaja como un negocio con
-- su ficha (datos e información para la IA), sus respuestas rápidas, sus
-- reglas del bot, sus textos de seguimiento y, si hace falta, su propio embudo.
-- =========================================================

-- ---------- 9. Embudos propios ----------
-- Las etapas que NO están en siguelo_etapa_embudo son del embudo principal
-- (el de siempre). Un negocio con embudo propio usa solo las etapas de ese embudo.
create table if not exists siguelo_embudos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  nombre text not null,
  creado_en timestamptz not null default now()
);

create table if not exists siguelo_etapa_embudo (
  etapa_id uuid primary key references etapas_venta (id) on delete cascade,
  embudo_id uuid not null references siguelo_embudos (id) on delete cascade
);
create index if not exists siguelo_etapa_embudo_embudo_idx on siguelo_etapa_embudo (embudo_id);

-- ---------- 10. Negocios (la ficha de cada uno) ----------
create table if not exists siguelo_negocios (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  nombre text not null,
  -- Variables de los textos: {negocio}, {sucursal}, {direccion}, {horario}.
  sucursal text,
  direccion text,
  horario text,
  -- Lo que la IA sabe de este negocio: qué vende, precios, horarios, lo que no debe decir.
  info_ia text not null default '',
  -- null = usa el embudo principal.
  embudo_id uuid references siguelo_embudos (id) on delete set null,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_negocios_empresa_idx on siguelo_negocios (empresa_id);

-- De qué negocio es cada número (un número sin fila no es de ningún negocio).
create table if not exists siguelo_lineas (
  linea_id uuid primary key references lineas_whatsapp (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  negocio_id uuid not null references siguelo_negocios (id) on delete cascade
);

-- Respuestas rápidas y reglas del bot que son solo de algunos negocios.
-- Una respuesta o regla sin filas acá sirve para todos.
create table if not exists siguelo_respuesta_negocio (
  respuesta_id uuid not null references respuestas_rapidas (id) on delete cascade,
  negocio_id uuid not null references siguelo_negocios (id) on delete cascade,
  primary key (respuesta_id, negocio_id)
);

create table if not exists siguelo_bot_negocio (
  regla_id uuid not null references respuestas_automaticas (id) on delete cascade,
  negocio_id uuid not null references siguelo_negocios (id) on delete cascade,
  primary key (regla_id, negocio_id)
);

-- Los textos de seguimiento propios de un negocio se borran con él.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'siguelo_etapas_negocio_fk') then
    alter table siguelo_etapas
      add constraint siguelo_etapas_negocio_fk foreign key (negocio_id) references siguelo_negocios (id) on delete cascade;
  end if;
end $$;

-- ---------- 11. Permisos de la Fase 2 ----------
-- Todos los de la empresa ven; el dueño y los supervisores cambian.
alter table siguelo_embudos enable row level security;
alter table siguelo_etapa_embudo enable row level security;
alter table siguelo_negocios enable row level security;
alter table siguelo_lineas enable row level security;
alter table siguelo_respuesta_negocio enable row level security;
alter table siguelo_bot_negocio enable row level security;

drop policy if exists "siguelo_embudos_select" on siguelo_embudos;
create policy "siguelo_embudos_select" on siguelo_embudos for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_embudos_admin" on siguelo_embudos;
create policy "siguelo_embudos_admin" on siguelo_embudos for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

drop policy if exists "siguelo_negocios_select" on siguelo_negocios;
create policy "siguelo_negocios_select" on siguelo_negocios for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_negocios_admin" on siguelo_negocios;
create policy "siguelo_negocios_admin" on siguelo_negocios for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

drop policy if exists "siguelo_lineas_select" on siguelo_lineas;
create policy "siguelo_lineas_select" on siguelo_lineas for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_lineas_admin" on siguelo_lineas;
create policy "siguelo_lineas_admin" on siguelo_lineas for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

drop policy if exists "siguelo_etapa_embudo_select" on siguelo_etapa_embudo;
create policy "siguelo_etapa_embudo_select" on siguelo_etapa_embudo for select
  using (embudo_id in (select id from siguelo_embudos where empresa_id = (select empresa_id from usuario_actual())));
drop policy if exists "siguelo_etapa_embudo_admin" on siguelo_etapa_embudo;
create policy "siguelo_etapa_embudo_admin" on siguelo_etapa_embudo for all
  using (
    embudo_id in (select id from siguelo_embudos where empresa_id = (select empresa_id from usuario_actual()))
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  )
  with check (
    embudo_id in (select id from siguelo_embudos where empresa_id = (select empresa_id from usuario_actual()))
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  );

drop policy if exists "siguelo_respuesta_negocio_select" on siguelo_respuesta_negocio;
create policy "siguelo_respuesta_negocio_select" on siguelo_respuesta_negocio for select
  using (negocio_id in (select id from siguelo_negocios where empresa_id = (select empresa_id from usuario_actual())));
drop policy if exists "siguelo_respuesta_negocio_admin" on siguelo_respuesta_negocio;
create policy "siguelo_respuesta_negocio_admin" on siguelo_respuesta_negocio for all
  using (
    negocio_id in (select id from siguelo_negocios where empresa_id = (select empresa_id from usuario_actual()))
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  )
  with check (
    negocio_id in (select id from siguelo_negocios where empresa_id = (select empresa_id from usuario_actual()))
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  );

drop policy if exists "siguelo_bot_negocio_select" on siguelo_bot_negocio;
create policy "siguelo_bot_negocio_select" on siguelo_bot_negocio for select
  using (negocio_id in (select id from siguelo_negocios where empresa_id = (select empresa_id from usuario_actual())));
drop policy if exists "siguelo_bot_negocio_admin" on siguelo_bot_negocio;
create policy "siguelo_bot_negocio_admin" on siguelo_bot_negocio for all
  using (
    negocio_id in (select id from siguelo_negocios where empresa_id = (select empresa_id from usuario_actual()))
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  )
  with check (
    negocio_id in (select id from siguelo_negocios where empresa_id = (select empresa_id from usuario_actual()))
    and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[])
  );

-- ---------- 12. Un cliente nuevo entra al embudo de su negocio ----------
-- La base del curso pone a todo contacto nuevo en la primera etapa de la
-- empresa. Este disparador (corre después de ese, por orden alfabético) lo
-- pasa a la primera etapa del embudo del negocio del número por el que
-- escribió. Si la ficha se creó con una etapa elegida a mano, no la toca.
create or replace function siguelo_contacto_embudo() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_embudo uuid;
  v_defecto uuid;
  v_actual uuid;
  v_etapa uuid;
begin
  -- La etapa que pone la base del curso cuando no se eligió ninguna.
  select id into v_defecto from etapas_venta
  where empresa_id = new.empresa_id and tipo = 'normal'
  order by orden asc limit 1;
  if new.etapa_id is distinct from v_defecto then return new; end if;

  -- Embudo del negocio de su primer chat (null = principal, también si no hay negocio).
  select n.embudo_id into v_embudo
  from conversaciones c
  join lineas_whatsapp l on l.id = c.linea_id and l.empresa_id = new.empresa_id
  join siguelo_lineas sl on sl.linea_id = c.linea_id
  join siguelo_negocios n on n.id = sl.negocio_id
  where c.contacto_telefono = new.telefono
  order by c.creado_en asc
  limit 1;

  select embudo_id into v_actual from siguelo_etapa_embudo where etapa_id = new.etapa_id;
  if v_actual is not distinct from v_embudo then return new; end if;

  select e.id into v_etapa
  from etapas_venta e
  left join siguelo_etapa_embudo ee on ee.etapa_id = e.id
  where e.empresa_id = new.empresa_id and e.tipo = 'normal' and ee.embudo_id is not distinct from v_embudo
  order by e.orden asc
  limit 1;
  if v_etapa is not null then
    new.etapa_id := v_etapa;
    new.etapa_actualizada_en := now();
  end if;
  return new;
end;
$$;

drop trigger if exists siguelo_contactos_embudo on contactos;
create trigger siguelo_contactos_embudo before insert on contactos
  for each row execute function siguelo_contacto_embudo();

-- =========================================================
-- Fase 3: la IA responde con la ficha de cada negocio
-- Lee cada conversación cuando el cliente termina de escribir y, con la
-- información del negocio de ese número: responde (o deja la respuesta para
-- que la apruebes), manda respuestas rápidas, mueve de etapa, invita a un
-- grupo, pasa al cliente a otra sucursal y te avisa por WhatsApp lo importante.
-- =========================================================

-- ---------- 13. Ajustes de la IA (uno por empresa) ----------
create table if not exists siguelo_ia (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  activa boolean not null default false,
  -- apagado: solo lee y anota · borrador: la respuesta espera que la apruebes · automatico: responde sola
  modo text not null default 'borrador' check (modo in ('apagado', 'borrador', 'automatico')),
  modelo text not null default 'gpt-6-luna',
  -- Los últimos 4 caracteres de la clave, para saber cuál está guardada (la clave no se puede leer desde la página).
  clave_final text,
  estilo jsonb not null default '{"tono": "amable", "trato": "tu", "emojis": "pocos", "largo": "medio", "saltos": "normal", "usar_nombre": true}'::jsonb,
  firma text not null default '',
  instrucciones text not null default '',
  ejemplos text not null default '',
  -- Si no sabe la respuesta: avisar (no responde y te avisa) o espera (manda texto_espera y te avisa).
  si_no_sabe text not null default 'avisar' check (si_no_sabe in ('avisar', 'espera')),
  texto_espera text not null default 'Déjame consultarlo y te respondo en un momento 🙏',
  -- Franja en que responde (fuera de ella, la respuesta sale al abrir la franja).
  desde text not null default '07:00',
  hasta text not null default '22:00',
  espera_min_seg integer not null default 20 check (espera_min_seg between 0 and 3600),
  espera_max_seg integer not null default 60 check (espera_max_seg between 0 and 3600),
  max_por_cliente_dia integer not null default 10 check (max_por_cliente_dia >= 0),
  max_respuestas_dia integer not null default 150 check (max_respuestas_dia >= 0),
  max_consultas_dia integer not null default 500 check (max_consultas_dia >= 0),
  -- Si una persona escribió desde el CRM hace menos de esto, la IA no responde encima (deja borrador).
  pausa_si_escribes_min integer not null default 30 check (pausa_si_escribes_min >= 0),
  acciones jsonb not null default '{"mover_etapa": true, "no_quiere_mas": true, "respuestas_rapidas": true, "pases": true, "grupos": true}'::jsonb,
  -- Avisos a tu WhatsApp personal: desde qué número se mandan, qué casos, cuántos por día y cuántos minutos juntar.
  avisos jsonb not null default '{"activo": false, "telefono": "", "linea_id": null, "tipos": {"fuera": true, "compro": true, "pregunta": true, "molesto": true, "humano": true, "otro": false}, "max_dia": 30, "juntar_min": 5}'::jsonb,
  actualizado_en timestamptz not null default now()
);

-- La clave de OpenAI: solo la lee y la escribe el servidor (sin permisos para la página).
create table if not exists siguelo_ia_clave (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  clave text not null,
  actualizado_en timestamptz not null default now()
);

-- La ficha de cada negocio suma lo que la IA usa para orientar al cliente.
alter table siguelo_negocios
  add column if not exists ia_activa boolean not null default true,
  -- Zonas o barrios que atiende cada sucursal (para sugerir la más cercana).
  add column if not exists zonas text,
  -- Grupos de WhatsApp a los que la IA puede invitar (solo manda el link, si el cliente acepta):
  -- [{ id, nombre, link, cuando }]
  add column if not exists grupos jsonb not null default '[]'::jsonb;

-- ---------- 14. Lo que la IA leyó de cada conversación ----------
create table if not exists siguelo_ia_lecturas (
  conversacion_id uuid primary key references conversaciones (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete cascade,
  linea_id uuid,
  -- Último mensaje del cliente que la IA ya leyó.
  leido_hasta timestamptz,
  fallos integer not null default 0,
  reintentar_en timestamptz,
  resumen text,
  interes text,
  -- Lo que necesita que lo veas: { tipo, motivo, ts, hecho }
  atencion jsonb,
  -- "La IA no le responde" a este cliente en este número.
  sin_respuestas boolean not null default false,
  -- Último aviso de cada tipo (para no repetirlo en 6 h): { tipo: milisegundos }
  avisado jsonb not null default '{}'::jsonb,
  espera_enviada timestamptz,
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_ia_lecturas_empresa_idx on siguelo_ia_lecturas (empresa_id);

-- ---------- 15. Lo que la IA manda (y lo que espera tu aprobación) ----------
create table if not exists siguelo_ia_salida (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  -- null en los avisos a tu WhatsApp personal.
  conversacion_id uuid references conversaciones (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete cascade,
  linea_id uuid not null,
  telefono text not null,
  origen text not null check (origen in ('respuesta', 'respuesta_rapida', 'grupo', 'pase', 'aviso')),
  -- Id de la respuesta rápida o del grupo: cada una se manda una sola vez a cada cliente.
  referencia text,
  tipo text not null default 'texto' check (tipo in ('texto', 'imagen', 'pdf', 'documento', 'audio')),
  contenido text not null default '',
  media_url text,
  mimetype text,
  vence timestamptz not null default now(),
  estado text not null default 'pendiente'
    check (estado in ('borrador', 'pendiente', 'enviando', 'enviado', 'cancelado', 'error')),
  -- Aprobado a mano: sale aunque la conversación haya seguido.
  aprobado boolean not null default false,
  -- Último mensaje del cliente que la IA leyó para armar esta respuesta: si
  -- después escribió otra cosa, la respuesta ya no sale (la IA vuelve a leer).
  base_cliente timestamptz,
  motivo text,
  -- Los mensajes de una misma respuesta (texto, foto, link...) salen juntos y en orden.
  lote uuid,
  orden integer not null default 0,
  mensaje_id uuid,
  whatsapp_id text,
  creado_en timestamptz not null default now(),
  cerrado_en timestamptz
);
create index if not exists siguelo_ia_salida_pendientes_idx on siguelo_ia_salida (empresa_id, estado, vence);
create index if not exists siguelo_ia_salida_conversacion_idx on siguelo_ia_salida (conversacion_id);
create index if not exists siguelo_ia_salida_mensaje_idx on siguelo_ia_salida (mensaje_id) where mensaje_id is not null;

-- ---------- 16. Consultas a la IA por día (uso y freno) ----------
create table if not exists siguelo_ia_uso (
  empresa_id uuid not null references empresas (id) on delete cascade,
  fecha text not null,
  consultas integer not null default 0,
  entrada bigint not null default 0,
  salida bigint not null default 0,
  primary key (empresa_id, fecha)
);

-- ---------- 17. Permisos de la Fase 3 ----------
alter table siguelo_ia enable row level security;
alter table siguelo_ia_clave enable row level security; -- sin políticas: solo el servidor
alter table siguelo_ia_lecturas enable row level security;
alter table siguelo_ia_salida enable row level security;
alter table siguelo_ia_uso enable row level security;

drop policy if exists "siguelo_ia_select" on siguelo_ia;
create policy "siguelo_ia_select" on siguelo_ia for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_ia_admin" on siguelo_ia;
create policy "siguelo_ia_admin" on siguelo_ia for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

-- Marcar como visto, "La IA no le responde", aprobar o descartar respuestas: cualquiera de la empresa.
drop policy if exists "siguelo_ia_lecturas_select" on siguelo_ia_lecturas;
create policy "siguelo_ia_lecturas_select" on siguelo_ia_lecturas for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_ia_lecturas_update" on siguelo_ia_lecturas;
create policy "siguelo_ia_lecturas_update" on siguelo_ia_lecturas for update
  using (empresa_id = (select empresa_id from usuario_actual()))
  with check (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_ia_salida_select" on siguelo_ia_salida;
create policy "siguelo_ia_salida_select" on siguelo_ia_salida for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_ia_salida_update" on siguelo_ia_salida;
create policy "siguelo_ia_salida_update" on siguelo_ia_salida for update
  using (empresa_id = (select empresa_id from usuario_actual()))
  with check (empresa_id = (select empresa_id from usuario_actual()));

drop policy if exists "siguelo_ia_uso_select" on siguelo_ia_uso;
create policy "siguelo_ia_uso_select" on siguelo_ia_uso for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- ---------- 18. Conversaciones con mensajes del cliente que la IA no leyó ----------
-- Las de las últimas 48 h cuyo cliente dejó de escribir hace al menos p_quieto_seg
-- segundos (suelen mandar varios mensajes seguidos). La usa el servidor.
create or replace function siguelo_ia_por_leer(p_empresa uuid, p_quieto_seg integer default 45)
returns table (
  conversacion_id uuid,
  linea_id uuid,
  telefono text,
  contacto_id uuid,
  ultimo_cliente timestamptz
)
language sql
stable
set search_path = public
as $$
  select cv.id, cv.linea_id, cv.contacto_telefono, c.id, max(m.creado_en)
  from mensajes m
  join conversaciones cv on cv.id = m.conversacion_id
  join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = p_empresa
  left join contactos c on c.empresa_id = p_empresa and c.telefono = cv.contacto_telefono
  left join siguelo_ia_lecturas lec on lec.conversacion_id = cv.id
  where m.remitente = 'cliente'
    and m.creado_en > now() - interval '48 hours'
  group by cv.id, cv.linea_id, cv.contacto_telefono, c.id, lec.leido_hasta, lec.reintentar_en
  having max(m.creado_en) > coalesce(lec.leido_hasta, '-infinity'::timestamptz)
     and max(m.creado_en) < now() - make_interval(secs => p_quieto_seg)
     and (lec.reintentar_en is null or lec.reintentar_en < now())
  order by max(m.creado_en) asc
  limit 20;
$$;

revoke execute on function siguelo_ia_por_leer(uuid, integer) from public, anon, authenticated;
grant execute on function siguelo_ia_por_leer(uuid, integer) to service_role;
-- (La sección 51 la reemplaza por una que también filtra por número.)

-- =========================================================
-- Fase 4: palabras que cambian de etapa
-- =========================================================

-- ---------- 19. Palabras por etapa y "stop" ----------
-- En cada etapa (textos generales): { cliente: [], parecidas: [], tuyas: [], respuesta: "" }
--   cliente:   palabras del cliente que lo pasan solo a esta etapa (en un mensaje de 5 palabras o menos)
--   parecidas: frases que no actúan solas: piden que revises, sugiriendo esta etapa
--   tuyas:     frases tuyas (al principio de tu mensaje) que lo pasan a esta etapa
--   respuesta: lo que se le responde al llegar por una palabra del cliente (opcional)
alter table siguelo_etapas
  add column if not exists palabras jsonb not null default '{"cliente": [], "parecidas": [], "tuyas": [], "respuesta": ""}'::jsonb;

-- "stop": el cliente pide no recibir más mensajes → pasa a la etapa "perdida" de su embudo.
alter table siguelo_ajustes
  add column if not exists stop jsonb not null default '{"activo": true, "palabras": ["stop"], "parecidas": ["no me interesa", "ya no me interesa", "no quiero mas mensajes", "no me escriban", "no me escribas", "dejen de escribir", "no molesten"], "respuesta": "Listo, no te enviaremos más mensajes. ¡Gracias!"}'::jsonb;

-- Lo que espera tu decisión ({ etapa_id, texto, ts }: los mensajes automáticos se pausan)
-- y lo último que se movió solo, para poder deshacerlo ({ etapa_antes, desde_antes, descripcion, ts }).
alter table siguelo_seguimientos
  add column if not exists revisar jsonb,
  add column if not exists deshacer jsonb;

-- ---------- 20. Citas y sus mensajes ----------
-- Una cita agendada por contacto (agendar otra reemplaza la anterior).
create table if not exists siguelo_citas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_id uuid not null references contactos (id) on delete cascade,
  inicio timestamptz not null,
  fin timestamptz not null,
  nota text,
  estado text not null default 'agendada' check (estado in ('agendada', 'cancelada')),
  -- Cuántos mensajes de la cita ya salieron (o se saltaron).
  paso integer not null default 0,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_citas_empresa_idx on siguelo_citas (empresa_id, estado, inicio);

-- Mensajes de la cita: ref "inicio" o "fin" y horas (negativo = antes). Salen en su propia franja,
-- sin contar para el tope del día, y se cancelan si se atrasan más de max_atraso_min.
-- En los textos: {nombre}, {hora} (16:30) y {cuando} (hoy / mañana / el viernes 30/10), más las del negocio.
alter table siguelo_ajustes
  add column if not exists citas jsonb not null default '{
    "activa": true, "desde": "07:00", "hasta": "21:00", "max_atraso_min": 45,
    "pasos": [
      {"ref": "inicio", "horas": -2, "variantes": ["Hola {nombre}, te recuerdo tu cita {cuando} a las {hora}. ¡Te esperamos!", "{nombre}, ¡hola! Tu cita es {cuando} a las {hora}. Te esperamos."]},
      {"ref": "inicio", "horas": -1, "variantes": ["{nombre}, en una hora es tu cita. ¿Todo listo?"]},
      {"ref": "inicio", "horas": 0, "variantes": ["Ya estamos listos para tu cita, {nombre}. Te esperamos."]},
      {"ref": "fin", "horas": 2, "variantes": ["Hola {nombre}, ¿pudiste venir hoy? Cuéntame cómo te fue."]}
    ]
  }'::jsonb;

-- La cola ahora también lleva los mensajes de las citas.
alter table siguelo_cola drop constraint if exists siguelo_cola_tipo_check;
alter table siguelo_cola add constraint siguelo_cola_tipo_check check (tipo in ('rec', 'react', 'cita'));

alter table siguelo_citas enable row level security;
drop policy if exists "siguelo_citas_todo" on siguelo_citas;
create policy "siguelo_citas_todo" on siguelo_citas for all
  using (empresa_id = (select empresa_id from usuario_actual()))
  with check (empresa_id = (select empresa_id from usuario_actual()));

-- =========================================================
-- Fase 5: inscripción con pago
-- El cliente paga con el QR del curso y manda la foto (o el PDF) del
-- comprobante. La IA lo lee y se controla solo: monto, destinatario, fecha y
-- número de transacción no repetido. Si todo está bien se le confirma, se le
-- piden sus datos, se guardan en su ficha (campos, comprobante y una
-- oportunidad ganada) y se le manda el link del grupo. Si algo no cuadra,
-- queda "para revisar" y te avisa. Necesita la IA (Fase 3) activa con su clave.
-- =========================================================

-- ---------- 21. Cursos (o lo que se cobra) ----------
create table if not exists siguelo_cursos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  -- De qué negocio es (sus números reciben los comprobantes). null = de todos.
  negocio_id uuid references siguelo_negocios (id) on delete set null,
  nombre text not null,
  activo boolean not null default true,
  precio numeric not null default 0 check (precio >= 0),
  moneda text not null default 'Bs',
  -- Imagen del QR de pago (la IA la manda cuando el cliente quiere pagar).
  qr_url text,
  -- A quién le llega el pago: nombre(s) del titular separados por coma y número de cuenta.
  destinatario text not null default '',
  cuenta text not null default '',
  link_grupo text not null default '',
  -- Datos que se le piden al inscribirse: ids de campos_personalizados, o "nombre" (nombre del contacto).
  datos jsonb not null default '[]'::jsonb,
  -- Etapa a la que pasa al pagar (null = la etapa "ganada" del embudo de su negocio).
  etapa_id uuid references etapas_venta (id) on delete set null,
  -- Antigüedad máxima del comprobante.
  max_horas integer not null default 72 check (max_horas between 1 and 720),
  -- Textos que recibe el cliente. Variables: {nombre}, {curso}, {monto}, {datos}, {link}, {motivo}.
  textos jsonb not null default '{
    "confirmado": "¡Listo, {nombre}! Recibimos tu pago de {monto} para {curso}. ✅",
    "pedir_datos": "Para completar tu inscripción, envíame por favor:\n{datos}",
    "falta": "¡Gracias! Solo me falta:\n{datos}",
    "link": "¡Ya estás inscrito en {curso}! 🎉 Únete al grupo aquí:\n{link}",
    "revisar": "Recibimos tu comprobante 🙌 Lo estamos revisando y en un momento te confirmamos.",
    "rechazado": "No pudimos validar tu comprobante: {motivo}. Si crees que es un error, escríbenos por aquí."
  }'::jsonb,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_cursos_empresa_idx on siguelo_cursos (empresa_id);

-- ---------- 22. Pagos (un comprobante por fila) ----------
-- estado: leyendo (la IA lo está leyendo) · no_es (no era un comprobante) · revisar (te toca verlo)
--         rechazado · datos (pagó; faltan sus datos) · inscrito (listo, se le mandó el link)
create table if not exists siguelo_pagos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete cascade,
  conversacion_id uuid references conversaciones (id) on delete set null,
  linea_id uuid,
  telefono text not null,
  curso_id uuid references siguelo_cursos (id) on delete set null,
  -- La foto o el PDF del comprobante en el chat: cada uno se lee una sola vez.
  mensaje_id uuid unique,
  media_url text,
  estado text not null default 'leyendo'
    check (estado in ('leyendo', 'no_es', 'revisar', 'rechazado', 'datos', 'reservado', 'inscrito')),
  -- Lo que leyó la IA y cada control ({ codigo, nombre, ok, detalle }).
  lectura jsonb,
  controles jsonb not null default '[]'::jsonb,
  motivo text,
  monto numeric,
  transaccion text,
  pagado_en timestamptz,
  -- Datos que mandó el cliente ({ campo_id: valor }); datos_leido = hasta qué mensaje suyo se leyeron.
  datos jsonb not null default '{}'::jsonb,
  datos_desde timestamptz,
  datos_leido timestamptz,
  rondas integer not null default 0,
  -- Lo que pediste desde la pantalla (confirmar o rechazar); lo hace el servidor.
  accion text check (accion in ('confirmar', 'rechazar')),
  intentos integer not null default 0,
  oportunidad_id uuid,
  avisado boolean not null default false,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_pagos_empresa_idx on siguelo_pagos (empresa_id, estado, creado_en);
create index if not exists siguelo_pagos_transaccion_idx on siguelo_pagos (empresa_id, transaccion) where transaccion is not null;
create index if not exists siguelo_pagos_conversacion_idx on siguelo_pagos (conversacion_id);

-- La IA también manda el QR del curso, los mensajes del pago y activa reglas del bot (sección 27).
alter table siguelo_ia_salida drop constraint if exists siguelo_ia_salida_origen_check;
alter table siguelo_ia_salida add constraint siguelo_ia_salida_origen_check
  check (origen in ('respuesta', 'respuesta_rapida', 'grupo', 'pase', 'aviso', 'qr', 'pago', 'bot'));

-- ---------- 23. Permisos de la Fase 5 ----------
alter table siguelo_cursos enable row level security;
alter table siguelo_pagos enable row level security;

drop policy if exists "siguelo_cursos_select" on siguelo_cursos;
create policy "siguelo_cursos_select" on siguelo_cursos for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_cursos_admin" on siguelo_cursos;
create policy "siguelo_cursos_admin" on siguelo_cursos for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

-- Ver los pagos: cualquiera de la empresa. Confirmar o rechazar: supervisor o dueño.
drop policy if exists "siguelo_pagos_select" on siguelo_pagos;
create policy "siguelo_pagos_select" on siguelo_pagos for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_pagos_update" on siguelo_pagos;
create policy "siguelo_pagos_update" on siguelo_pagos for update
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

-- ---------- 24. Fotos y PDF de clientes que todavía no se revisaron ----------
-- De las últimas 48 h, en números de negocios con algún curso activo. La usa el servidor.
create or replace function siguelo_pagos_por_leer(p_empresa uuid)
returns table (
  mensaje_id uuid,
  conversacion_id uuid,
  linea_id uuid,
  telefono text,
  contacto_id uuid,
  tipo text,
  media_url text,
  contenido text,
  creado_en timestamptz
)
language sql
stable
set search_path = public
as $$
  select m.id, cv.id, cv.linea_id, cv.contacto_telefono, c.id, m.tipo::text, m.media_url, m.contenido, m.creado_en
  from mensajes m
  join conversaciones cv on cv.id = m.conversacion_id
  join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = p_empresa
  left join siguelo_lineas sl on sl.linea_id = cv.linea_id
  left join contactos c on c.empresa_id = p_empresa and c.telefono = cv.contacto_telefono
  where m.remitente = 'cliente'
    and m.tipo in ('imagen', 'pdf')
    and m.media_url is not null
    and m.creado_en > now() - interval '48 hours'
    and not exists (select 1 from siguelo_pagos p where p.mensaje_id = m.id)
    and exists (
      select 1 from siguelo_cursos k
      where k.empresa_id = p_empresa and k.activo and (k.negocio_id is null or k.negocio_id = sl.negocio_id)
    )
  order by m.creado_en
  limit 10;
$$;

revoke execute on function siguelo_pagos_por_leer(uuid) from public, anon, authenticated;
grant execute on function siguelo_pagos_por_leer(uuid) to service_role;

-- =========================================================
-- La IA en el seguimiento y el asistente
-- La IA adapta cada recordatorio y reactivación a la conversación antes de
-- enviarlo, y un asistente responde tus preguntas y te propone cambios en la
-- configuración (se hacen solo cuando pulsas "Aplicar").
-- =========================================================

-- ---------- 25. La IA adapta los recordatorios y reactivaciones ----------
-- { activo, recordatorios, reactivaciones, instrucciones }: con activo, cada mensaje
-- se reescribe con la conversación y la ficha del negocio justo antes de salir.
-- Si la IA falla, sale el texto que escribiste.
alter table siguelo_ajustes
  add column if not exists adaptar jsonb not null default '{"activo": false, "recordatorios": true, "reactivaciones": true, "instrucciones": ""}'::jsonb;

-- ---------- 26. Conversación con el asistente ----------
create table if not exists siguelo_asistente (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  usuario_id uuid references usuarios (id) on delete set null,
  rol text not null check (rol in ('usuario', 'asistente')),
  texto text not null default '',
  -- Cambios que propone ({ tipo, descripcion, ... }); se hacen solo al pulsar "Aplicar".
  acciones jsonb not null default '[]'::jsonb,
  aplicado_en timestamptz,
  resultado text,
  creado_en timestamptz not null default now()
);
create index if not exists siguelo_asistente_empresa_idx on siguelo_asistente (empresa_id, creado_en);

-- La leen (y la borran) el supervisor y el dueño; la escribe el servidor.
alter table siguelo_asistente enable row level security;
drop policy if exists "siguelo_asistente_select" on siguelo_asistente;
create policy "siguelo_asistente_select" on siguelo_asistente for select
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));
drop policy if exists "siguelo_asistente_delete" on siguelo_asistente;
create policy "siguelo_asistente_delete" on siguelo_asistente for delete
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

-- ---------- 27. Cuándo usa la IA cada respuesta rápida o regla del bot ----------
-- tipo 'respuesta' (respuestas_rapidas) o 'bot' (respuestas_automaticas). Con "cuándo", la IA
-- manda esa respuesta rápida en esa situación, o activa esa regla o flujo del bot
-- (además de sus palabras clave).
create table if not exists siguelo_cuando_ia (
  empresa_id uuid not null references empresas (id) on delete cascade,
  tipo text not null check (tipo in ('respuesta', 'bot')),
  item_id uuid not null,
  cuando text not null default '',
  actualizado_en timestamptz not null default now(),
  primary key (tipo, item_id)
);

alter table siguelo_cuando_ia enable row level security;
drop policy if exists "siguelo_cuando_ia_select" on siguelo_cuando_ia;
create policy "siguelo_cuando_ia_select" on siguelo_cuando_ia for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_cuando_ia_admin" on siguelo_cuando_ia;
create policy "siguelo_cuando_ia_admin" on siguelo_cuando_ia for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

-- =========================================================
-- Tu sistema del club (Infinity Chess Gestión)
-- La IA consulta en vivo los horarios, cupos y precios de cada sucursal (con las
-- funciones públicas del sistema), y cada inscripción pagada queda como
-- "Reserva de vendedor" para que la confirmes con un clic. El CRM entra como un
-- vendedor (una cuenta que creas tú en tu sistema): solo puede hacer lo que hace
-- un vendedor.
-- =========================================================

-- ---------- 28. Conexión con el sistema del club ----------
-- Dirección y clave pública de su Supabase, y usuario/contraseña del vendedor del CRM.
-- Sin políticas: solo la lee el servidor (la página nunca ve la contraseña).
create table if not exists siguelo_club (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  url text not null,
  clave_publica text not null,
  usuario text not null,
  contrasena text not null,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_club enable row level security;

-- Lo que sí ve la página: si está conectado, con qué vendedor y las sucursales.
create table if not exists siguelo_club_info (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  conectado boolean not null default false,
  vendedor text,
  sucursales jsonb not null default '[]'::jsonb,
  error text,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_club_info enable row level security;
drop policy if exists "siguelo_club_info_select" on siguelo_club_info;
create policy "siguelo_club_info_select" on siguelo_club_info for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- Cada negocio del CRM es una sucursal del club.
alter table siguelo_negocios add column if not exists club_sucursal_id text;

-- Un curso "del club": al pagar, la inscripción queda como reserva en el sistema del club
-- (con precio 0, el monto lo decide el sistema del club y no se controla contra un precio fijo).
alter table siguelo_cursos add column if not exists club boolean not null default false;

-- El pago guarda los datos de la reserva ({ tutor, estudiantes: [{ nombre, fecha_nacimiento, grupo }] })
-- y el id y estado de la reserva en el club. "reservado" = espera que la confirmes en el club.
alter table siguelo_pagos
  add column if not exists club jsonb,
  add column if not exists club_reserva_id text,
  add column if not exists club_revisado_en timestamptz;
alter table siguelo_pagos drop constraint if exists siguelo_pagos_estado_check;
alter table siguelo_pagos add constraint siguelo_pagos_estado_check
  check (estado in ('leyendo', 'no_es', 'revisar', 'rechazado', 'datos', 'reservado', 'inscrito'));

-- =========================================================
-- Usuarios: jerarquía y acceso por número
-- Roles: dueño principal (el primer usuario de la empresa; nadie lo puede
-- editar), dueño de negocio (rol 'dueno'), gerente ('supervisor') y vendedor.
-- Cada uno solo administra a los que están debajo de él, y solo ve los chats,
-- contactos y mensajes de los números que tiene asignados.
-- =========================================================

-- ---------- 29. Quién está debajo de quién y qué números ve ----------
create table if not exists siguelo_accesos (
  usuario_id uuid primary key references usuarios (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  -- Quién lo creó / a quién responde (null = el dueño principal).
  jefe_id uuid references usuarios (id) on delete set null,
  principal boolean not null default false,
  -- true = todos los números (también los que se agreguen después); si no, solo "lineas".
  todas_lineas boolean not null default true,
  lineas uuid[] not null default '{}',
  actualizado_en timestamptz not null default now()
);
create unique index if not exists siguelo_accesos_principal_idx on siguelo_accesos (empresa_id) where principal;
-- Hasta cuándo tiene acceso (null = sin vencimiento). Al dueño principal no le vence nunca.
alter table siguelo_accesos add column if not exists vence_en timestamptz;

-- El primer usuario de cada empresa (el que creó la empresa) es el dueño principal, y vuelve a ser dueño.
insert into siguelo_accesos (usuario_id, empresa_id, principal, todas_lineas)
select distinct on (u.empresa_id) u.id, u.empresa_id, true, true
from usuarios u
where not exists (select 1 from siguelo_accesos a where a.empresa_id = u.empresa_id and a.principal)
order by u.empresa_id, u.creado_en
on conflict (usuario_id) do nothing;
update usuarios u set rol = 'dueno', activo = true from siguelo_accesos a where a.usuario_id = u.id and a.principal and (u.rol <> 'dueno' or not u.activo);

-- Los demás quedan debajo del dueño principal, con los números que ya tenían.
insert into siguelo_accesos (usuario_id, empresa_id, jefe_id, todas_lineas, lineas)
select u.id, u.empresa_id, p.usuario_id, u.rol <> 'vendedor',
       case when u.rol = 'vendedor' and u.linea_id is not null then array[u.linea_id] else '{}'::uuid[] end
from usuarios u
join siguelo_accesos p on p.empresa_id = u.empresa_id and p.principal
on conflict (usuario_id) do nothing;

alter table siguelo_accesos enable row level security;
drop policy if exists "siguelo_accesos_select" on siguelo_accesos;
create policy "siguelo_accesos_select" on siguelo_accesos for select
  using (empresa_id = (select empresa_id from usuario_actual()));
-- Se escribe solo por el servidor (Usuarios en el CRM), que revisa la jerarquía.

-- ---------- 30. Funciones de permisos ----------
-- El usuario actual, solo si está activo y su acceso no venció (reemplaza la de instalar.sql):
-- así un usuario desactivado o vencido no ve nada en ninguna pantalla.
create or replace function usuario_actual()
returns usuarios
language sql
stable
security definer
set search_path = public
as $function$
  select u.* from usuarios u
  left join siguelo_accesos a on a.usuario_id = u.id
  where u.id = auth.uid() and u.activo and (a.vence_en is null or a.vence_en > now() or a.principal);
$function$;

-- Cada uno puede leer su propia fila (para que la página le avise si está desactivado o vencido).
drop policy if exists "usuarios_select_propio" on usuarios;
create policy "usuarios_select_propio" on usuarios for select using (id = auth.uid());

-- Nivel: 4 dueño principal · 3 dueño de negocio · 2 gerente · 1 vendedor.
create or replace function siguelo_nivel_rol(p_rol rol_usuario) returns integer
language sql immutable as $$
  select case p_rol when 'dueno' then 3 when 'supervisor' then 2 else 1 end;
$$;

create or replace function siguelo_nivel(p_usuario uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case
    when a.principal then 4
    when not u.activo or (a.vence_en is not null and a.vence_en <= now()) then 0
    else siguelo_nivel_rol(u.rol)
  end
  from usuarios u left join siguelo_accesos a on a.usuario_id = u.id
  where u.id = p_usuario;
$$;

-- ¿El usuario actual ve este número? (sin fila en siguelo_accesos: como antes, el vendedor solo su línea)
create or replace function siguelo_ve_linea(p_linea uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when a.usuario_id is null then u.rol <> 'vendedor' or p_linea = u.linea_id
      when a.principal or a.todas_lineas then true
      else p_linea = any (a.lineas)
    end
    from usuarios u left join siguelo_accesos a on a.usuario_id = u.id
    where u.id = auth.uid() and u.activo and (a.vence_en is null or a.vence_en > now() or a.principal)
  ), false);
$$;

-- ¿Ve todos los números?
create or replace function siguelo_ve_todo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when a.usuario_id is null then u.rol <> 'vendedor' else a.principal or a.todas_lineas end
    from usuarios u left join siguelo_accesos a on a.usuario_id = u.id
    where u.id = auth.uid() and u.activo and (a.vence_en is null or a.vence_en > now() or a.principal)
  ), false);
$$;

-- ¿Ese usuario está debajo del usuario actual? (el dueño principal: todos menos él mismo)
create or replace function siguelo_es_subordinado(p_usuario uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with recursive cadena as (
    select a.jefe_id, 1 as n from siguelo_accesos a where a.usuario_id = p_usuario
    union all
    select a.jefe_id, c.n + 1 from siguelo_accesos a join cadena c on a.usuario_id = c.jefe_id where c.n < 30
  )
  select p_usuario <> auth.uid()
     and siguelo_nivel(auth.uid()) >= 2
     and (select empresa_id from usuarios where id = p_usuario) = (select empresa_id from usuarios where id = auth.uid())
     and not coalesce((select principal from siguelo_accesos where usuario_id = p_usuario), false)
     and (
       coalesce((select principal from siguelo_accesos where usuario_id = auth.uid()), false)
       or exists (select 1 from cadena where jefe_id = auth.uid())
     );
$$;

-- ¿Ve este contacto? Si ve todos los números, o si tiene un chat en uno de sus números, o si no tiene ningún chat
-- (cargado a mano). Mira todos los chats, también los que el usuario no ve.
create or replace function siguelo_ve_contacto(p_telefono text) returns boolean
language sql stable security definer set search_path = public as $$
  select siguelo_ve_todo()
    or exists (
      select 1 from conversaciones c join lineas_whatsapp l on l.id = c.linea_id
      where c.contacto_telefono = p_telefono and l.empresa_id = (select empresa_id from usuarios where id = auth.uid()) and siguelo_ve_linea(c.linea_id)
    )
    or not exists (
      select 1 from conversaciones c join lineas_whatsapp l on l.id = c.linea_id
      where c.contacto_telefono = p_telefono and l.empresa_id = (select empresa_id from usuarios where id = auth.uid())
    );
$$;

revoke execute on function siguelo_nivel(uuid) from public, anon;
revoke execute on function siguelo_ve_linea(uuid) from public, anon;
revoke execute on function siguelo_ve_todo() from public, anon;
revoke execute on function siguelo_es_subordinado(uuid) from public, anon;
grant execute on function siguelo_nivel(uuid) to authenticated, service_role;
grant execute on function siguelo_ve_linea(uuid) to authenticated, service_role;
grant execute on function siguelo_ve_todo() to authenticated, service_role;
grant execute on function siguelo_es_subordinado(uuid) to authenticated, service_role;
revoke execute on function siguelo_ve_contacto(text) from public, anon;
grant execute on function siguelo_ve_contacto(text) to authenticated, service_role;

-- ---------- 31. Permisos del CRM según los números de cada uno ----------
-- Reemplazan los del curso (instalar.sql), que solo limitaban al vendedor a una línea.
drop policy if exists "lineas_select" on lineas_whatsapp;
create policy "lineas_select" on lineas_whatsapp for select
  using (empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(id));

drop policy if exists "lineas_admin" on lineas_whatsapp;
-- Los dueños administran los números que ven (agregar uno nuevo: solo quien ve todos).
create policy "lineas_admin" on lineas_whatsapp for all
  using ((select rol from usuario_actual()) = 'dueno' and empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(id))
  with check ((select rol from usuario_actual()) = 'dueno' and empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(id));

-- Usuarios: se crean, editan y eliminan solo a los de abajo, y nunca con un rol igual o más alto que el propio.
drop policy if exists "usuarios_insert" on usuarios;
create policy "usuarios_insert" on usuarios for insert
  with check (
    empresa_id = (select empresa_id from usuario_actual())
    and siguelo_nivel(auth.uid()) >= 2
    and siguelo_nivel_rol(rol) < siguelo_nivel(auth.uid())
  );

drop policy if exists "usuarios_update" on usuarios;
create policy "usuarios_update" on usuarios for update
  using (empresa_id = (select empresa_id from usuario_actual()) and siguelo_es_subordinado(id))
  with check (
    empresa_id = (select empresa_id from usuario_actual())
    and siguelo_nivel_rol(rol) < siguelo_nivel(auth.uid())
  );

drop policy if exists "contactos_select" on contactos;
create policy "contactos_select" on contactos for select
  using (empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_contacto(telefono));

drop policy if exists "contactos_update" on contactos;
create policy "contactos_update" on contactos for update
  using (empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_contacto(telefono));

drop policy if exists "conversaciones_select" on conversaciones;
create policy "conversaciones_select" on conversaciones for select
  using (
    linea_id in (select id from lineas_whatsapp where empresa_id = (select empresa_id from usuario_actual()))
    and siguelo_ve_linea(linea_id)
  );

drop policy if exists "conversaciones_update" on conversaciones;
create policy "conversaciones_update" on conversaciones for update
  using (
    linea_id in (select id from lineas_whatsapp where empresa_id = (select empresa_id from usuario_actual()))
    and siguelo_ve_linea(linea_id)
  );

drop policy if exists "mensajes_select" on mensajes;
create policy "mensajes_select" on mensajes for select
  using (
    conversacion_id in (
      select c.id from conversaciones c
      join lineas_whatsapp l on l.id = c.linea_id
      where l.empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(c.linea_id)
    )
  );

drop policy if exists "mensajes_insert" on mensajes;
create policy "mensajes_insert" on mensajes for insert
  with check (
    conversacion_id in (
      select c.id from conversaciones c
      join lineas_whatsapp l on l.id = c.linea_id
      where l.empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(c.linea_id)
    )
  );

drop policy if exists "mensajes_programados_todo" on mensajes_programados;
create policy "mensajes_programados_todo" on mensajes_programados for all
  using (
    conversacion_id in (
      select c.id from conversaciones c
      join lineas_whatsapp l on l.id = c.linea_id
      where l.empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(c.linea_id)
    )
  )
  with check (
    conversacion_id in (
      select c.id from conversaciones c
      join lineas_whatsapp l on l.id = c.linea_id
      where l.empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(c.linea_id)
    )
  );

-- =========================================================
-- Redes sociales: comentarios de Facebook e Instagram
-- La IA lee los comentarios nuevos de tus páginas y cuentas, responde con la
-- ficha del negocio (cada vez distinto) llevando a la gente a tu WhatsApp,
-- oculta o borra los negativos, y lo que no sabe te lo pregunta por WhatsApp:
-- tu respuesta se publica y queda aprendida para la próxima.
-- =========================================================

-- ---------- 32. Tu App de Meta y las cuentas conectadas ----------
-- Sin políticas: el secreto de la app y los tokens solo los lee el servidor.
create table if not exists siguelo_meta_app (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  app_id text not null,
  app_secret text not null,
  config_id text,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_meta_app enable row level security;

-- Lo que ve la página: el id de la app y si está lista; leido_dueno = último mensaje tuyo ya leído.
create table if not exists siguelo_meta_info (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  app_id text,
  config_id text,
  error text,
  leido_dueno timestamptz,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_meta_info enable row level security;
drop policy if exists "siguelo_meta_info_select" on siguelo_meta_info;
create policy "siguelo_meta_info_select" on siguelo_meta_info for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- Cada página de Facebook o cuenta de Instagram, con su negocio y qué hace la IA.
create table if not exists siguelo_redes_cuentas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  red text not null check (red in ('facebook', 'instagram')),
  externo_id text not null,
  nombre text not null default '',
  usuario text,
  negocio_id uuid references siguelo_negocios (id) on delete set null,
  activo boolean not null default false,
  responder boolean not null default true,
  -- Comentarios negativos (critican, no recomiendan, insultan) y spam: nada, ocultar o borrar.
  negativos text not null default 'ocultar' check (negativos in ('nada', 'ocultar', 'borrar')),
  -- WhatsApp al que lleva a la gente (vacío = el del número del negocio).
  whatsapp text not null default '',
  instrucciones text not null default '',
  -- Hasta dónde ya se leyeron los comentarios (al conectar: desde ese momento).
  revisado_hasta timestamptz,
  revisado_en timestamptz,
  error text,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  unique (empresa_id, red, externo_id)
);
create table if not exists siguelo_redes_tokens (
  cuenta_id uuid primary key references siguelo_redes_cuentas (id) on delete cascade,
  token text not null,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_redes_tokens enable row level security;

-- ---------- 33. Cada comentario y lo que se hizo ----------
-- accion: programado (la respuesta sale en unos minutos) · respondido · oculto · borrado · ignorado
--         · preguntado (te lo preguntó por WhatsApp; codigo = el número para responder) · error
create sequence if not exists siguelo_redes_codigo_seq;
create table if not exists siguelo_redes_comentarios (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  cuenta_id uuid not null references siguelo_redes_cuentas (id) on delete cascade,
  externo_id text not null,
  publicacion_id text,
  publicacion text,
  autor text,
  texto text not null default '',
  publicado_en timestamptz,
  tipo text,
  accion text not null default 'programado'
    check (accion in ('programado', 'respondido', 'oculto', 'borrado', 'ignorado', 'preguntado', 'error')),
  respuesta text,
  -- Si te pregunta y no respondes en unas horas, se publica esta (lleva a tu WhatsApp).
  respaldo text,
  motivo text,
  codigo integer,
  responder_en timestamptz,
  respondido_en timestamptz,
  creado_en timestamptz not null default now(),
  unique (cuenta_id, externo_id)
);
create index if not exists siguelo_redes_comentarios_idx on siguelo_redes_comentarios (empresa_id, accion, responder_en);
create unique index if not exists siguelo_redes_comentarios_codigo_idx on siguelo_redes_comentarios (empresa_id, codigo) where codigo is not null;

-- ---------- 34. Lo que aprendió de tus respuestas ----------
-- También lo usa la IA de WhatsApp de ese negocio.
create table if not exists siguelo_aprendido (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  negocio_id uuid references siguelo_negocios (id) on delete cascade,
  pregunta text not null,
  respuesta text not null,
  creado_en timestamptz not null default now()
);
create index if not exists siguelo_aprendido_negocio_idx on siguelo_aprendido (empresa_id, negocio_id);

alter table siguelo_redes_cuentas enable row level security;
alter table siguelo_redes_comentarios enable row level security;
alter table siguelo_aprendido enable row level security;
drop policy if exists "siguelo_redes_cuentas_select" on siguelo_redes_cuentas;
create policy "siguelo_redes_cuentas_select" on siguelo_redes_cuentas for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_redes_cuentas_admin" on siguelo_redes_cuentas;
create policy "siguelo_redes_cuentas_admin" on siguelo_redes_cuentas for update
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));
drop policy if exists "siguelo_redes_comentarios_select" on siguelo_redes_comentarios;
create policy "siguelo_redes_comentarios_select" on siguelo_redes_comentarios for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_aprendido_select" on siguelo_aprendido;
create policy "siguelo_aprendido_select" on siguelo_aprendido for select
  using (empresa_id = (select empresa_id from usuario_actual()));
drop policy if exists "siguelo_aprendido_admin" on siguelo_aprendido;
create policy "siguelo_aprendido_admin" on siguelo_aprendido for all
  using (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]))
  with check (empresa_id = (select empresa_id from usuario_actual()) and (select rol from usuario_actual()) = any (array['supervisor', 'dueno']::rol_usuario[]));

-- El código para responder por WhatsApp (R1, R2…).
create or replace function siguelo_redes_codigo() returns integer
language sql volatile security definer set search_path = public as $$
  select nextval('siguelo_redes_codigo_seq')::integer;
$$;
revoke execute on function siguelo_redes_codigo() from public, anon, authenticated;
grant execute on function siguelo_redes_codigo() to service_role;

-- ---------- 35. Mensajes masivos: permisos ----------
-- Las tablas están en la sección 7b. Los crea, pausa y cancela el servidor
-- (rutas /siguelo/masivos); desde la página solo se ven los de tus números.
alter table siguelo_masivos enable row level security;
alter table siguelo_masivo_envios enable row level security;
create index if not exists siguelo_masivos_empresa_idx on siguelo_masivos (empresa_id, estado);

drop policy if exists "siguelo_masivos_select" on siguelo_masivos;
create policy "siguelo_masivos_select" on siguelo_masivos for select
  using (empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(linea_id));

drop policy if exists "siguelo_masivo_envios_select" on siguelo_masivo_envios;
create policy "siguelo_masivo_envios_select" on siguelo_masivo_envios for select
  using (exists (
    select 1 from siguelo_masivos m
    where m.id = masivo_id and m.empresa_id = (select empresa_id from usuario_actual()) and siguelo_ve_linea(m.linea_id)
  ));

-- =========================================================
-- Tu Aula virtual (Aula Infinity Chess)
-- La IA ve en vivo los planes de los cursos virtuales (precio, duración, clases
-- y grupo con su horario). Cuando un alumno paga por WhatsApp y el comprobante
-- está bien, el CRM le crea su cuenta en el aula (o usa la que ya tiene por su
-- celular), lo inscribe en el plan con su pago y le manda sus datos de acceso.
-- El CRM entra con una cuenta de profesor o director que creas tú en el aula.
-- =========================================================

-- ---------- 36. Conexión con el Aula virtual ----------
-- Sin políticas: solo la lee el servidor (la página nunca ve la contraseña).
create table if not exists siguelo_aula (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  url text not null,
  clave_publica text not null,
  usuario text not null,
  contrasena text not null,
  -- La dirección del aula que se les manda a los alumnos.
  enlace text not null default '',
  actualizado_en timestamptz not null default now()
);
alter table siguelo_aula enable row level security;

-- Lo que sí ve la página: si está conectada, con qué cuenta y los planes.
create table if not exists siguelo_aula_info (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  conectado boolean not null default false,
  cuenta text,
  enlace text,
  planes jsonb not null default '[]'::jsonb,
  error text,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_aula_info enable row level security;
drop policy if exists "siguelo_aula_info_select" on siguelo_aula_info;
create policy "siguelo_aula_info_select" on siguelo_aula_info for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- Un curso "del aula": al pagar, el alumno queda inscrito en el Aula virtual
-- (con precio 0, el plan lo elige la IA con la conversación y el monto).
alter table siguelo_cursos add column if not exists aula boolean not null default false;

-- El pago guarda los datos de la inscripción en el aula
-- ({ alumno, plan, usuario_id, usuario, nueva, inscrito_en }).
alter table siguelo_pagos add column if not exists aula jsonb;

-- ---------- 37. Ubicación en el mapa de cada negocio ----------
-- El link de Google Maps de la sucursal: la IA le manda el pin de la ubicación
-- (no solo el texto de la dirección) cada vez que el cliente la pide.
alter table siguelo_negocios add column if not exists ubicacion text;
alter table siguelo_ia_salida drop constraint if exists siguelo_ia_salida_tipo_check;
alter table siguelo_ia_salida add constraint siguelo_ia_salida_tipo_check
  check (tipo in ('texto', 'imagen', 'pdf', 'documento', 'audio', 'ubicacion'));

-- ---------- 38. Lo que la IA de WhatsApp te pregunta (y tu respuesta) ----------
-- Cuando un cliente pregunta algo que la IA no sabe, te avisa con un código (R12). Si le
-- respondes "R12 tu respuesta" desde tu WhatsApp personal, la IA se lo responde al cliente y
-- lo guarda en "Lo que aprendió" (siguelo_aprendido) para responderle a los demás.
create table if not exists siguelo_ia_preguntas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  codigo integer not null,
  conversacion_id uuid references conversaciones (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete set null,
  linea_id uuid not null,
  negocio_id uuid references siguelo_negocios (id) on delete set null,
  telefono text not null,
  nombre text,
  pregunta text not null,
  estado text not null default 'esperando' check (estado in ('esperando', 'respondida')),
  respuesta text,
  creado_en timestamptz not null default now(),
  respondido_en timestamptz
);
create unique index if not exists siguelo_ia_preguntas_codigo_idx on siguelo_ia_preguntas (empresa_id, codigo);
create index if not exists siguelo_ia_preguntas_esperando_idx on siguelo_ia_preguntas (empresa_id, estado, creado_en);
alter table siguelo_ia_preguntas enable row level security;
drop policy if exists "siguelo_ia_preguntas_select" on siguelo_ia_preguntas;
create policy "siguelo_ia_preguntas_select" on siguelo_ia_preguntas for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- ---------- 39. Etapas sin seguimiento (ya concretó) ----------
-- Los de esta etapa ya concretaron (se inscribieron, van a asistir...): no reciben
-- recordatorios ni reactivaciones, ni los de la primera etapa.
alter table siguelo_etapas add column if not exists sin_seguimiento boolean not null default false;

-- ---------- 40. Masivos que se arman al lanzar, adaptados por la IA, y avisos por negocio ----------
-- armado_en: cuándo se armó la lista de destinatarios (null = se arma al empezar, con todos los
-- que correspondan en ese momento). adaptar: la IA adapta el mensaje a cada cliente con lo que
-- ya contó (fiel al original).
alter table siguelo_masivos
  add column if not exists armado_en timestamptz,
  add column if not exists adaptar boolean not null default false;
-- Los masivos que ya tenían su lista quedan como armados.
update siguelo_masivos set armado_en = creado_en where armado_en is null and total > 0;

-- El número al que le llegan los avisos de este negocio (vacío = el de IA → Ajustes → Avisos).
-- Un mismo número puede ser el de varios negocios.
alter table siguelo_negocios add column if not exists avisos_telefono text;

-- Todo aviso sobre un cliente trae su código (R12) para que le respondas desde tu WhatsApp.
-- aprender: solo las preguntas (lo que no sabía) quedan en "Lo que aprendió"; un reclamo o un pago no.
alter table siguelo_ia_preguntas add column if not exists aprender boolean not null default true;

-- ---------- 41. Varias cuentas: tu agencia, sus planes, ventas y las cuentas de tus clientes ----------
-- Antes el CRM tenía una sola empresa. Ahora puede tener varias cuentas totalmente separadas
-- (cada una con sus números, contactos, IA y usuarios). Tus sucursales no cambian en nada.
drop index if exists empresas_una_sola;

-- Las cuentas que pueden crear otras cuentas y registrar ventas (las tuyas: el club y la agencia).
-- La primera empresa (la de siempre) lo es desde ya.
create table if not exists siguelo_agencias (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  creado_en timestamptz not null default now()
);
insert into siguelo_agencias (empresa_id)
select id from empresas order by creado_en limit 1
on conflict (empresa_id) do nothing;

-- Planes de tu agencia: qué incluye, cuánto cuesta y si trae acceso al CRM de WhatsApp.
create table if not exists siguelo_planes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  nombre text not null,
  precio numeric not null default 0 check (precio >= 0),
  moneda text not null default 'Bs',
  duracion_dias integer not null default 30 check (duracion_dias between 1 and 3660),
  incluye text[] not null default '{}',
  con_crm boolean not null default false,
  activo boolean not null default true,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_planes_empresa_idx on siguelo_planes (empresa_id);

-- Las cuentas que creaste (de tus clientes o tuyas). Vencida o en pausa: nadie de esa cuenta
-- puede entrar y su IA, seguimiento y masivos se detienen. No se borra nada.
create table if not exists siguelo_cuentas (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  agencia_id uuid not null references empresas (id) on delete cascade,
  nombre text not null,
  contacto text,
  telefono text,
  usuario text,
  usuario_id uuid,
  plan_id uuid references siguelo_planes (id) on delete set null,
  vence_en timestamptz,
  pausada boolean not null default false,
  propia boolean not null default false,
  notas text,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_cuentas_agencia_idx on siguelo_cuentas (agencia_id);

-- Ventas de tu agencia (con plan o sin él). Si el plan trae CRM, la venta crea o renueva la cuenta.
create table if not exists siguelo_ventas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  plan_id uuid references siguelo_planes (id) on delete set null,
  plan_nombre text,
  cliente text not null,
  telefono text,
  monto numeric not null default 0 check (monto >= 0),
  moneda text not null default 'Bs',
  fecha timestamptz not null default now(),
  desde timestamptz,
  hasta timestamptz,
  cuenta_id uuid references empresas (id) on delete set null,
  contacto_id uuid references contactos (id) on delete set null,
  notas text,
  creado_por uuid references usuarios (id) on delete set null,
  creado_en timestamptz not null default now()
);
create index if not exists siguelo_ventas_empresa_idx on siguelo_ventas (empresa_id, fecha desc);

-- Se leen desde la página solo dentro de la propia cuenta; se escriben solo por el servidor
-- (que revisa que seas el dueño principal de una cuenta de agencia).
alter table siguelo_agencias enable row level security;
drop policy if exists "siguelo_agencias_select" on siguelo_agencias;
create policy "siguelo_agencias_select" on siguelo_agencias for select
  using (empresa_id = (select empresa_id from usuario_actual()));
alter table siguelo_planes enable row level security;
drop policy if exists "siguelo_planes_select" on siguelo_planes;
create policy "siguelo_planes_select" on siguelo_planes for select
  using (empresa_id = (select empresa_id from usuario_actual()));
alter table siguelo_cuentas enable row level security;
drop policy if exists "siguelo_cuentas_select" on siguelo_cuentas;
create policy "siguelo_cuentas_select" on siguelo_cuentas for select
  using (agencia_id = (select empresa_id from usuario_actual()));
alter table siguelo_ventas enable row level security;
drop policy if exists "siguelo_ventas_select" on siguelo_ventas;
create policy "siguelo_ventas_select" on siguelo_ventas for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- ¿La cuenta está en pausa o vencida?
create or replace function siguelo_cuenta_bloqueada(p_empresa uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from siguelo_cuentas c
    where c.empresa_id = p_empresa and (c.pausada or (c.vence_en is not null and c.vence_en <= now()))
  );
$$;

-- Para la pantalla de entrada: '' si todo bien, 'pausada' o 'vencida' (solo de la propia cuenta).
create or replace function siguelo_mi_cuenta() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when c.pausada then 'pausada' when c.vence_en is not null and c.vence_en <= now() then 'vencida' else '' end
    from usuarios u join siguelo_cuentas c on c.empresa_id = u.empresa_id
    where u.id = auth.uid()
  ), '');
$$;
revoke execute on function siguelo_mi_cuenta() from public, anon;
grant execute on function siguelo_mi_cuenta() to authenticated;

-- Las funciones de permisos (sección 30) ahora también miran si la cuenta está en pausa o vencida:
-- así nadie de esa cuenta ve nada, ni el dueño.
create or replace function usuario_actual()
returns usuarios
language sql
stable
security definer
set search_path = public
as $function$
  select u.* from usuarios u
  left join siguelo_accesos a on a.usuario_id = u.id
  where u.id = auth.uid() and u.activo and (a.vence_en is null or a.vence_en > now() or a.principal)
    and not siguelo_cuenta_bloqueada(u.empresa_id);
$function$;

create or replace function siguelo_nivel(p_usuario uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case
    when siguelo_cuenta_bloqueada(u.empresa_id) then 0
    when a.principal then 4
    when not u.activo or (a.vence_en is not null and a.vence_en <= now()) then 0
    else siguelo_nivel_rol(u.rol)
  end
  from usuarios u left join siguelo_accesos a on a.usuario_id = u.id
  where u.id = p_usuario;
$$;

-- Ver un número: además, que sea de la misma cuenta.
create or replace function siguelo_ve_linea(p_linea uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when a.usuario_id is null then u.rol <> 'vendedor' or p_linea = u.linea_id
      when a.principal or a.todas_lineas then true
      else p_linea = any (a.lineas)
    end
    from usuarios u left join siguelo_accesos a on a.usuario_id = u.id
    where u.id = auth.uid() and u.activo and (a.vence_en is null or a.vence_en > now() or a.principal)
      and not siguelo_cuenta_bloqueada(u.empresa_id)
      and exists (select 1 from lineas_whatsapp l where l.id = p_linea and l.empresa_id = u.empresa_id)
  ), false);
$$;

create or replace function siguelo_ve_todo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when a.usuario_id is null then u.rol <> 'vendedor' else a.principal or a.todas_lineas end
    from usuarios u left join siguelo_accesos a on a.usuario_id = u.id
    where u.id = auth.uid() and u.activo and (a.vence_en is null or a.vence_en > now() or a.principal)
      and not siguelo_cuenta_bloqueada(u.empresa_id)
  ), false);
$$;

-- ---------- 42. La IA vende los planes de tu agencia, agenda reuniones y límites por cuenta ----------
-- Un curso con QR (Inscripciones) puede ser un plan de tu agencia: al confirmarse el pago, la venta
-- se registra sola y, si el plan trae el CRM, se crea (o renueva) el acceso del cliente.
alter table siguelo_cursos add column if not exists plan_id uuid references siguelo_planes (id) on delete set null;
-- Lo que hizo la venta automática (para no repetirla).
alter table siguelo_pagos add column if not exists agencia jsonb;

-- Cuántos números de WhatsApp y negocios puede tener cada cuenta (null = sin límite).
-- Lo trae el plan y lo puedes cambiar en cada cuenta. Tus cuentas (propias) no tienen límite.
alter table siguelo_planes
  add column if not exists max_numeros integer default 1 check (max_numeros is null or max_numeros >= 0),
  add column if not exists max_negocios integer default 1 check (max_negocios is null or max_negocios >= 0),
  add column if not exists usar_mi_clave boolean not null default true;
alter table siguelo_cuentas
  add column if not exists max_numeros integer default 1 check (max_numeros is null or max_numeros >= 0),
  add column if not exists max_negocios integer default 1 check (max_negocios is null or max_negocios >= 0);

create or replace function siguelo_revisar_limite() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  c siguelo_cuentas;
  maximo integer;
  hay integer;
begin
  select * into c from siguelo_cuentas where empresa_id = new.empresa_id;
  if c.empresa_id is null or c.propia then return new; end if;
  if tg_table_name = 'lineas_whatsapp' then
    maximo := c.max_numeros;
    select count(*) into hay from lineas_whatsapp where empresa_id = new.empresa_id;
  else
    maximo := c.max_negocios;
    select count(*) into hay from siguelo_negocios where empresa_id = new.empresa_id;
  end if;
  if maximo is not null and hay >= maximo then
    raise exception 'Tu plan permite hasta % %. Pide a tu agencia que amplíe tu plan.', maximo,
      case when tg_table_name = 'lineas_whatsapp' then (case when maximo = 1 then 'número de WhatsApp' else 'números de WhatsApp' end)
           else (case when maximo = 1 then 'negocio' else 'negocios' end) end;
  end if;
  return new;
end;
$$;
drop trigger if exists siguelo_limite_numeros on lineas_whatsapp;
create trigger siguelo_limite_numeros before insert on lineas_whatsapp
  for each row execute function siguelo_revisar_limite();
drop trigger if exists siguelo_limite_negocios on siguelo_negocios;
create trigger siguelo_limite_negocios before insert on siguelo_negocios
  for each row execute function siguelo_revisar_limite();

-- Reuniones virtuales que agenda la IA (por negocio): días y horarios libres, duración y el link.
-- {"activa": true, "franjas": [{"dias": [1,2,3,4,5], "desde": "09:00", "hasta": "12:00"}],
--  "duracion_min": 30, "anticipacion_horas": 2, "dias_adelante": 7, "enlace": "https://meet.google.com/..."}
alter table siguelo_negocios add column if not exists reuniones jsonb;

-- ---------- 43. Pregúntale a la IA por tus datos (IA → Asistente) ----------
-- Para que contar sea rápido (también acelera la lectura de cada chat).
create index if not exists siguelo_mensajes_conv_fecha_idx on mensajes (conversacion_id, creado_en);
create index if not exists siguelo_ia_salida_linea_idx on siguelo_ia_salida (linea_id, estado, cerrado_en);

-- Resumen de un período en esos números (una sede = los números de su negocio). Todo en personas distintas.
create or replace function siguelo_datos_resumen(p_empresa uuid, p_lineas uuid[], p_desde timestamptz, p_hasta timestamptz)
returns jsonb language sql stable security definer set search_path = public as $$
  with conv as (
    select cv.id, cv.contacto_telefono from conversaciones cv
    join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = p_empresa
    where cv.linea_id = any (p_lineas)
  ),
  msj as (
    select m.conversacion_id, m.remitente, m.agente_id, m.creado_en from mensajes m
    where m.conversacion_id in (select id from conv) and m.creado_en >= p_desde and m.creado_en < p_hasta
  ),
  activos as (select distinct conversacion_id from msj where remitente = 'cliente'),
  primeros as (
    select m.conversacion_id, min(m.creado_en) as primero from mensajes m
    where m.conversacion_id in (select conversacion_id from activos) and m.remitente = 'cliente'
    group by m.conversacion_id
  ),
  salida as (
    select s.origen, s.referencia, s.conversacion_id, s.cerrado_en from siguelo_ia_salida s
    where s.empresa_id = p_empresa and s.linea_id = any (p_lineas) and s.estado = 'enviado' and s.cerrado_en >= p_desde and s.cerrado_en < p_hasta
  ),
  cola as (
    select c.conversacion_id, min(c.cerrado_en) as enviado from siguelo_cola c
    where c.empresa_id = p_empresa and c.linea_id = any (p_lineas) and c.estado = 'enviado' and c.cerrado_en >= p_desde and c.cerrado_en < p_hasta
    group by c.conversacion_id
  ),
  masivo as (
    select cv.id as conversacion_id, min(e.enviado_en) as enviado from siguelo_masivo_envios e
    join siguelo_masivos ma on ma.id = e.masivo_id and ma.linea_id = any (p_lineas)
    join conversaciones cv on cv.linea_id = ma.linea_id and cv.contacto_telefono = e.telefono
    where e.empresa_id = p_empresa and e.estado = 'enviado' and e.enviado_en >= p_desde and e.enviado_en < p_hasta
    group by cv.id
  )
  select jsonb_build_object(
    'escribieron', (select count(*) from activos),
    'nuevos', (select count(*) from primeros where primero >= p_desde),
    'les_escribimos', (select count(distinct conversacion_id) from msj where remitente = 'agente'),
    'equipo_escribio', (select count(distinct conversacion_id) from msj where remitente = 'agente' and agente_id is not null),
    'ia_respondio', (select count(distinct conversacion_id) from salida where origen in ('respuesta', 'respuesta_rapida', 'qr', 'grupo', 'bot')),
    'respondieron_a_un_mensaje_nuestro', (
      select count(distinct a.conversacion_id) from msj a
      where a.remitente = 'agente' and exists (select 1 from msj b where b.conversacion_id = a.conversacion_id and b.remitente = 'cliente' and b.creado_en > a.creado_en)
    ),
    'seguimiento', jsonb_build_object(
      'personas', (select count(*) from cola),
      'respondieron', (select count(*) from cola c where exists (select 1 from msj b where b.conversacion_id = c.conversacion_id and b.remitente = 'cliente' and b.creado_en > c.enviado))
    ),
    'masivos', jsonb_build_object(
      'personas', (select count(*) from masivo),
      'respondieron', (select count(*) from masivo c where exists (select 1 from msj b where b.conversacion_id = c.conversacion_id and b.remitente = 'cliente' and b.creado_en > c.enviado))
    ),
    'respuestas_rapidas', coalesce((
      select jsonb_agg(jsonb_build_object('titulo', titulo, 'personas', personas) order by personas desc) from (
        select coalesce(r.titulo, '(borrada)') as titulo, count(distinct s.conversacion_id) as personas
        from salida s left join respuestas_rapidas r on r.id::text = s.referencia
        where s.origen = 'respuesta_rapida' group by 1 order by 2 desc limit 25
      ) x
    ), '[]'::jsonb),
    'qr_enviados', coalesce((
      select jsonb_agg(jsonb_build_object('curso', curso, 'personas', personas) order by personas desc) from (
        select coalesce(k.nombre, '(borrado)') as curso, count(distinct s.conversacion_id) as personas
        from salida s left join siguelo_cursos k on k.id::text = s.referencia
        where s.origen = 'qr' group by 1
      ) x
    ), '[]'::jsonb),
    'pagos', coalesce((
      select jsonb_agg(jsonb_build_object('curso', curso, 'pagos', pagos, 'monto', monto) order by pagos desc) from (
        select coalesce(k.nombre, '(sin curso)') as curso, count(*) as pagos, coalesce(sum(p.monto), 0) as monto
        from siguelo_pagos p left join siguelo_cursos k on k.id = p.curso_id
        where p.empresa_id = p_empresa and p.linea_id = any (p_lineas) and p.estado in ('datos', 'inscrito', 'reservado')
          and p.creado_en >= p_desde and p.creado_en < p_hasta
        group by 1
      ) x
    ), '[]'::jsonb),
    'intereses', coalesce((
      select jsonb_agg(jsonb_build_object('interes', interes, 'personas', personas) order by personas desc) from (
        select lower(trim(l.interes)) as interes, count(*) as personas from siguelo_ia_lecturas l
        where l.conversacion_id in (select conversacion_id from activos) and coalesce(trim(l.interes), '') <> ''
        group by 1 order by 2 desc limit 25
      ) x
    ), '[]'::jsonb),
    'etapas_hoy', coalesce((
      select jsonb_agg(jsonb_build_object('etapa', etapa, 'personas', personas) order by orden) from (
        select e.nombre as etapa, e.orden, count(distinct c.id) as personas from contactos c
        join etapas_venta e on e.id = c.etapa_id
        where c.empresa_id = p_empresa and c.telefono in (select contacto_telefono from conv where id in (select conversacion_id from activos))
        group by e.nombre, e.orden
      ) x
    ), '[]'::jsonb),
    'citas_agendadas', (
      select count(*) from siguelo_citas ci join contactos c on c.id = ci.contacto_id
      where ci.empresa_id = p_empresa and ci.estado = 'agendada' and ci.creado_en >= p_desde and ci.creado_en < p_hasta
        and c.telefono in (select contacto_telefono from conv)
    )
  );
$$;

-- Personas a las que les escribimos (o que escribieron) algo con esas palabras, con ejemplos.
create or replace function siguelo_datos_buscar(p_empresa uuid, p_lineas uuid[], p_desde timestamptz, p_hasta timestamptz, p_remitente text, p_palabras text[])
returns jsonb language sql stable security definer set search_path = public as $$
  with conv as (
    select cv.id, cv.contacto_telefono, cv.contacto_nombre from conversaciones cv
    join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = p_empresa
    where cv.linea_id = any (p_lineas)
  ),
  hallados as (
    select m.conversacion_id, m.contenido, m.creado_en, m.remitente from mensajes m
    where m.conversacion_id in (select id from conv) and m.creado_en >= p_desde and m.creado_en < p_hasta
      and (p_remitente is null or m.remitente::text = p_remitente)
      and exists (select 1 from unnest(p_palabras) w where coalesce(m.contenido, '') ilike '%' || w || '%')
  ),
  uno_por_persona as (
    select distinct on (h.conversacion_id) h.conversacion_id, h.contenido, h.creado_en, h.remitente from hallados h order by h.conversacion_id, h.creado_en desc
  )
  select jsonb_build_object(
    'personas', (select count(*) from uno_por_persona),
    'mensajes', (select count(*) from hallados),
    'ejemplos', coalesce((
      select jsonb_agg(jsonb_build_object('nombre', coalesce(ct.nombre, cv.contacto_nombre), 'telefono', cv.contacto_telefono, 'quien', u.remitente, 'texto', left(u.contenido, 160), 'cuando', u.creado_en) order by u.creado_en desc)
      from (select * from uno_por_persona order by creado_en desc limit 15) u
      join conv cv on cv.id = u.conversacion_id
      left join contactos ct on ct.empresa_id = p_empresa and ct.telefono = cv.contacto_telefono
    ), '[]'::jsonb)
  );
$$;

-- Los que están en una etapa (de esos números), cuántos entraron en el período y algunos nombres.
create or replace function siguelo_datos_etapa(p_empresa uuid, p_lineas uuid[], p_etapa uuid, p_desde timestamptz, p_hasta timestamptz)
returns jsonb language sql stable security definer set search_path = public as $$
  with tels as (
    select distinct cv.contacto_telefono from conversaciones cv
    join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = p_empresa
    where cv.linea_id = any (p_lineas)
  ),
  en as (
    select c.id, c.nombre, c.telefono, c.etapa_actualizada_en from contactos c
    where c.empresa_id = p_empresa and c.etapa_id = p_etapa and c.telefono in (select contacto_telefono from tels)
  )
  select jsonb_build_object(
    'personas', (select count(*) from en),
    'entraron_en_el_periodo', (select count(*) from en where etapa_actualizada_en >= p_desde and etapa_actualizada_en < p_hasta),
    'ejemplos', coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'telefono', telefono, 'desde', etapa_actualizada_en) order by etapa_actualizada_en desc) from (select * from en order by etapa_actualizada_en desc nulls last limit 20) x), '[]'::jsonb)
  );
$$;

revoke execute on function siguelo_datos_resumen(uuid, uuid[], timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function siguelo_datos_buscar(uuid, uuid[], timestamptz, timestamptz, text, text[]) from public, anon, authenticated;
revoke execute on function siguelo_datos_etapa(uuid, uuid[], uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function siguelo_datos_resumen(uuid, uuid[], timestamptz, timestamptz) to service_role;
grant execute on function siguelo_datos_buscar(uuid, uuid[], timestamptz, timestamptz, text, text[]) to service_role;
grant execute on function siguelo_datos_etapa(uuid, uuid[], uuid, timestamptz, timestamptz) to service_role;

-- ---------- 44. Respuestas rápidas con varios mensajes ----------
-- Después del primer mensaje (texto, o archivo con su texto) pueden ir más, en orden, como en un flujo:
-- [{"tipo": "texto" | "imagen" | "pdf" | "audio", "contenido": "texto", "media_url": "https://…" o null}]
alter table respuestas_rapidas add column if not exists partes jsonb not null default '[]'::jsonb;

-- ---------- 45. La cola del seguimiento, por número ----------
-- Los próximos mensajes que ya tocan, hasta p_por_linea DE CADA número (las citas primero), sin los
-- que esperan a propósito (recordatorios de quien respondió, contactos en pausa). Así un número con
-- muchos pendientes no tapa a los demás: cada uno avanza con su propia pausa.
create or replace function siguelo_cola_siguientes(p_empresa uuid, p_ahora timestamptz, p_por_linea integer)
returns setof siguelo_cola
language sql stable security definer set search_path = public as $$
  select (x.q).* from (
    select q, row_number() over (partition by q.linea_id order by (q.tipo = 'cita') desc, q.vence, q.creado_en) as n
    from siguelo_cola q
    left join siguelo_seguimientos s on s.contacto_id = q.contacto_id
    where q.empresa_id = p_empresa and q.estado = 'pendiente' and q.vence <= p_ahora
      and not coalesce(s.pausado, false)
      and not (q.tipo = 'rec' and coalesce(s.respondio, false))
  ) x
  where x.n <= p_por_linea;
$$;
revoke execute on function siguelo_cola_siguientes(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function siguelo_cola_siguientes(uuid, timestamptz, integer) to service_role;

-- ---------- 46. El seguimiento lee por partes ----------
-- Lo mismo que siguelo_actividad (sección 8), pero solo de los contactos que se le pasan. Supabase
-- devuelve como mucho 1000 filas por pedido: con más contactos en el embudo, el motor veía cada
-- minuto un grupo distinto de 1000 y desprogramaba (o reprogramaba) mensajes de los demás. Ahora
-- cada minuto revisa solo los contactos con novedades, y una vez por hora a todos, de a grupos.
create or replace function siguelo_actividad_de(p_empresa uuid, p_contactos uuid[])
returns table (
  contacto_id uuid,
  telefono text,
  nombre text,
  etapa_id uuid,
  etapa_actualizada_en timestamptz,
  contacto_creado_en timestamptz,
  conversacion_id uuid,
  linea_id uuid,
  primer_mensaje timestamptz,
  ultimo_cliente timestamptz,
  ultimo_saliente timestamptz,
  ultimo_manual timestamptz
)
language sql
stable
set search_path = public
as $$
  with contactos_en_seguimiento as (
    select c.id, c.telefono, c.nombre, c.etapa_id, c.etapa_actualizada_en, c.creado_en
    from contactos c
    where c.empresa_id = p_empresa
      and c.id = any(p_contactos)
      and (
        c.etapa_id in (select se.etapa_id from siguelo_etapas se where se.empresa_id = p_empresa)
        or (
          c.etapa_id in (select ev.id from etapas_venta ev where ev.empresa_id = p_empresa and ev.tipo = 'normal')
          and exists (select 1 from siguelo_etapas se2 where se2.empresa_id = p_empresa)
        )
      )
  ),
  chats as (
    select cv.id, cv.linea_id, cv.contacto_telefono, cv.estado, cv.ultima_actividad
    from conversaciones cv
    join lineas_whatsapp l on l.id = cv.linea_id
    where l.empresa_id = p_empresa
      and cv.contacto_telefono in (select telefono from contactos_en_seguimiento)
  ),
  chat_principal as (
    select distinct on (contacto_telefono) contacto_telefono, id, linea_id
    from chats
    order by contacto_telefono, (estado = 'abierto') desc, ultima_actividad desc
  ),
  tiempos as (
    select
      ch.contacto_telefono,
      min(m.creado_en) as primer_mensaje,
      max(m.creado_en) filter (where m.remitente = 'cliente') as ultimo_cliente,
      max(m.creado_en) filter (where m.remitente = 'agente') as ultimo_saliente,
      max(m.creado_en) filter (
        where m.remitente = 'agente'
          and not exists (select 1 from siguelo_cola q where q.mensaje_id = m.id)
          and (m.whatsapp_id is null or not exists (select 1 from siguelo_cola q where q.whatsapp_id = m.whatsapp_id))
          and not exists (select 1 from siguelo_masivo_envios x where x.mensaje_id = m.id)
      ) as ultimo_manual
    from chats ch
    join mensajes m on m.conversacion_id = ch.id
    group by ch.contacto_telefono
  )
  select
    c.id, c.telefono, c.nombre, c.etapa_id, c.etapa_actualizada_en, c.creado_en,
    cp.id, cp.linea_id,
    t.primer_mensaje, t.ultimo_cliente, t.ultimo_saliente, t.ultimo_manual
  from contactos_en_seguimiento c
  join chat_principal cp on cp.contacto_telefono = c.telefono
  left join tiempos t on t.contacto_telefono = c.telefono;
$$;
revoke execute on function siguelo_actividad_de(uuid, uuid[]) from public, anon, authenticated;
grant execute on function siguelo_actividad_de(uuid, uuid[]) to service_role;

-- Para encontrar rápido "qué cambió desde la vuelta anterior".
create index if not exists conversaciones_telefono_idx on conversaciones (contacto_telefono);
create index if not exists contactos_etapa_cambio_idx on contactos (empresa_id, etapa_actualizada_en);
create index if not exists siguelo_seguimientos_cambio_idx on siguelo_seguimientos (empresa_id, actualizado_en);
create index if not exists siguelo_cola_cerrado_idx on siguelo_cola (empresa_id, cerrado_en);

-- ---------- 47. Límites y pausa de cada número ----------
-- Seguimiento → Ajustes → "Cada número": su propio máximo por día y su pausa entre mensajes (si no
-- tiene, usa los generales), y pausar solo ese número (por ejemplo si WhatsApp lo restringió).
-- {"<linea_id>": {"maximo_diario": 100, "pausa_min_seg": 60, "pausa_max_seg": 180, "pausado": true}}
alter table siguelo_ajustes add column if not exists por_numero jsonb not null default '{}'::jsonb;

-- ---------- 48. Bandeja por partes ----------
-- La Bandeja pedía todos los chats y todos sus mensajes de una vez: Supabase corta en 1000 filas,
-- así que mostraba "1000" chats (había más) y casi todos "Sin mensajes". Y lo volvía a pedir
-- todo cada vez que se movía cualquier chat (con un masivo en marcha, en cada envío).
-- Ahora la página pide de a 100 chats, ya filtrados (pestaña, número, búsqueda, etiqueta, sin
-- leer, sin responder), cada uno con su último mensaje, cuántos sin leer tiene, la ficha del
-- contacto y sus etiquetas; y cuando un chat cambia, pide solo ese (p_ids).
-- Cada uno ve solo los chats de sus números (el mismo permiso de siempre, revisado una vez por número).
create index if not exists conversaciones_actividad_idx on conversaciones (ultima_actividad desc);
create index if not exists mensajes_conv_remitente_idx on mensajes (conversacion_id, remitente, creado_en desc);

drop function if exists siguelo_bandeja(text, uuid, text, uuid, boolean, boolean, boolean, uuid[], int, int);
-- "security definer" con el mismo permiso que las tablas (los chats de los números que puedes ver):
-- así no se revisa el permiso mensaje por mensaje (con miles de chats, eso pasaba el tiempo máximo de
-- Supabase y la lista salía vacía). Con el orden normal, primero se eligen los 100 chats de la página
-- y recién ahí se busca su último mensaje.
create or replace function siguelo_bandeja(
  p_pestana text default 'todos',      -- todos | mios | sin_asignar | por_vencer | resueltos
  p_linea uuid default null,
  p_busqueda text default null,
  p_etiqueta uuid default null,
  p_sin_leer boolean default false,
  p_sin_responder boolean default false,
  p_antiguos boolean default false,    -- primero los que esperan respuesta hace más
  p_ids uuid[] default null,           -- solo estos chats (si todavía entran en el filtro)
  p_limite int default 100,
  p_desde int default 0
)
returns table (
  id uuid, linea_id uuid, contacto_telefono text, contacto_nombre text, estado estado_conversacion,
  agente_asignado_id uuid, ultima_actividad timestamptz, creado_en timestamptz,
  ultimo_contenido text, ultimo_tipo tipo_mensaje, ultimo_creado_en timestamptz,
  ultimo_remitente remitente_mensaje, ultimo_estado_entrega estado_entrega_mensaje,
  pendientes int, ultimo_cliente timestamptz,
  contacto_id uuid, temperatura temperatura_contacto, probabilidad_cierre smallint,
  valor_estimado numeric, producto_interes text, etiquetas jsonb
)
language sql stable security definer
set search_path = public
as $$
  with
  -- Los números que puedes ver (el mismo permiso de conversaciones_select).
  lv as (
    select l.id, l.empresa_id from lineas_whatsapp l
    where l.empresa_id = (select u.empresa_id from usuario_actual() u)
      and siguelo_ve_linea(l.id)
      and (p_linea is null or l.id = p_linea)
  ),
  filtro as (
    select nullif(trim(coalesce(p_busqueda, '')), '') as texto,
           nullif(regexp_replace(coalesce(p_busqueda, ''), '\D', '', 'g'), '') as digitos
  ),
  base as (
    select c.id, c.linea_id, c.contacto_telefono, c.contacto_nombre, c.estado, c.agente_asignado_id, c.ultima_actividad, c.creado_en, lv.empresa_id
    from conversaciones c
    join lv on lv.id = c.linea_id
    cross join filtro f
    where (p_ids is null or c.id = any (p_ids))
      and (case when p_pestana = 'resueltos' then c.estado = 'cerrado' else c.estado <> 'cerrado' end)
      and (p_pestana <> 'mios' or c.agente_asignado_id = auth.uid())
      and (p_pestana <> 'sin_asignar' or c.agente_asignado_id is null)
      and (f.texto is null
        or c.contacto_nombre ilike '%' || f.texto || '%'
        or (f.digitos is not null and c.contacto_telefono like '%' || f.digitos || '%')
        or exists (select 1 from contactos k where k.empresa_id = lv.empresa_id and k.telefono = c.contacto_telefono and k.nombre ilike '%' || f.texto || '%'))
  ),
  -- Orden normal (el más reciente arriba, sin filtros que dependan de los mensajes): la página se elige antes.
  candidatos as (
    select b.* from base b
    where p_pestana <> 'por_vencer' and not p_sin_leer and not p_sin_responder and not p_antiguos and p_etiqueta is null
    order by b.ultima_actividad desc, b.id
    limit greatest(1, least(coalesce(p_limite, 100), 500)) offset greatest(0, coalesce(p_desde, 0))
  ),
  todos as (
    select * from candidatos
    union all
    select b.* from base b
    where not (p_pestana <> 'por_vencer' and not p_sin_leer and not p_sin_responder and not p_antiguos and p_etiqueta is null)
  )
  select
    b.id, b.linea_id, b.contacto_telefono, b.contacto_nombre, b.estado, b.agente_asignado_id, b.ultima_actividad, b.creado_en,
    u.contenido, u.tipo, u.creado_en, u.remitente, u.estado_entrega,
    coalesce(p.n, 0)::int, uc.t,
    ct.id, ct.temperatura, ct.probabilidad_cierre, ct.valor_estimado, ct.producto_interes,
    coalesce(et.lista, '[]'::jsonb)
  from todos b
  left join lateral (
    select m.contenido, m.tipo, m.creado_en, m.remitente, m.estado_entrega
    from mensajes m where m.conversacion_id = b.id order by m.creado_en desc limit 1
  ) u on true
  left join lateral (select m.creado_en as t from mensajes m where m.conversacion_id = b.id and m.remitente = 'cliente' order by m.creado_en desc limit 1) uc on true
  left join lateral (select m.creado_en as t from mensajes m where m.conversacion_id = b.id and m.remitente = 'agente' order by m.creado_en desc limit 1) ua on true
  -- Sin leer: los del cliente desde nuestra última respuesta (hasta 99).
  left join lateral (
    select count(*) as n from (
      select 1 from mensajes m
      where m.conversacion_id = b.id and m.remitente = 'cliente' and m.creado_en > coalesce(ua.t, '-infinity'::timestamptz)
      limit 99
    ) x
  ) p on true
  left join contactos ct on ct.empresa_id = b.empresa_id and ct.telefono = b.contacto_telefono
  left join lateral (
    select jsonb_agg(jsonb_build_object('id', e.id, 'nombre', e.nombre, 'color', e.color) order by e.nombre) as lista
    from contacto_etiquetas ce join etiquetas_whatsapp e on e.id = ce.etiqueta_id
    where ce.contacto_id = ct.id and not e.eliminada
  ) et on true
  where (not p_sin_leer or p.n > 0)
    and (not p_sin_responder or u.remitente = 'cliente')
    -- Por vencer: WhatsApp deja responder con texto libre hasta 24 h después; quedan menos de 4 h.
    and (p_pestana <> 'por_vencer' or (uc.t > now() - interval '24 hours' and uc.t <= now() - interval '20 hours'))
    and (p_etiqueta is null or exists (select 1 from contacto_etiquetas ce where ce.contacto_id = ct.id and ce.etiqueta_id = p_etiqueta))
  order by
    case when p_pestana = 'por_vencer' then uc.t end asc nulls last,
    case when p_antiguos and u.remitente = 'cliente' then 0 else 1 end,
    case when p_antiguos and u.remitente = 'cliente' then u.creado_en end asc nulls last,
    b.ultima_actividad desc,
    b.id
  limit greatest(1, least(coalesce(p_limite, 100), 500))
  offset (case when p_pestana <> 'por_vencer' and not p_sin_leer and not p_sin_responder and not p_antiguos and p_etiqueta is null
               then 0 else greatest(0, coalesce(p_desde, 0)) end);
$$;
revoke execute on function siguelo_bandeja(text, uuid, text, uuid, boolean, boolean, boolean, uuid[], int, int) from public, anon;
grant execute on function siguelo_bandeja(text, uuid, text, uuid, boolean, boolean, boolean, uuid[], int, int) to authenticated, service_role;

-- Los números de las pestañas y el globo de "esperando respuesta", contados en la base (sin tope de 1000).
drop function if exists siguelo_bandeja_conteos(uuid);
create or replace function siguelo_bandeja_conteos(p_linea uuid default null)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  with lv as (
    select l.id from lineas_whatsapp l
    where l.empresa_id = (select u.empresa_id from usuario_actual() u)
      and siguelo_ve_linea(l.id)
      and (p_linea is null or l.id = p_linea)
  ),
  b as (
    select c.id, c.agente_asignado_id from conversaciones c join lv on lv.id = c.linea_id
    where c.estado <> 'cerrado'
  ),
  x as (
    select b.agente_asignado_id,
      (select m.remitente from mensajes m where m.conversacion_id = b.id order by m.creado_en desc limit 1) as ultimo,
      (select m.creado_en from mensajes m where m.conversacion_id = b.id and m.remitente = 'cliente' order by m.creado_en desc limit 1) as uc
    from b
  )
  select jsonb_build_object(
    'todos', count(*),
    'mios', count(*) filter (where agente_asignado_id = auth.uid()),
    'sin_asignar', count(*) filter (where agente_asignado_id is null),
    'por_vencer', count(*) filter (where uc > now() - interval '24 hours' and uc <= now() - interval '20 hours'),
    'sin_responder', count(*) filter (where ultimo = 'cliente'),
    'mios_sin_responder', count(*) filter (where ultimo = 'cliente' and agente_asignado_id = auth.uid())
  ) from x;
$$;
revoke execute on function siguelo_bandeja_conteos(uuid) from public, anon;
grant execute on function siguelo_bandeja_conteos(uuid) to authenticated, service_role;

-- ---------- 49. De dónde salió cada mensaje ----------
-- En el chat, debajo de cada mensaje tuyo, una etiqueta chiquita: seguimiento (qué etapa y qué
-- recordatorio), masivo (cuál), IA, bot, programado, escrito por quién o desde el teléfono.
-- Seguimiento, masivos y la IA ya guardaban qué mensaje mandaron; lo demás se anota aquí.
create table if not exists siguelo_mensaje_origen (
  mensaje_id uuid primary key references mensajes (id) on delete cascade,
  origen text not null,  -- bot | programado | telefono | automatico
  detalle text,
  creado_en timestamptz not null default now()
);
alter table siguelo_mensaje_origen enable row level security;
-- Sin políticas: solo el servidor escribe; la página lo lee con siguelo_origenes.

drop function if exists siguelo_origenes(uuid);
create or replace function siguelo_origenes(p_conversacion uuid)
returns table (mensaje_id uuid, origen text, detalle text)
language sql stable security definer
set search_path = public
as $$
  with chat as (
    select c.id from conversaciones c
    join lineas_whatsapp l on l.id = c.linea_id
    where c.id = p_conversacion
      and l.empresa_id = (select u.empresa_id from usuario_actual() u)
      and siguelo_ve_linea(c.linea_id)
  ),
  m as (
    select m.id, m.agente_id from mensajes m join chat on chat.id = m.conversacion_id where m.remitente = 'agente'
  )
  select distinct on (m.id) m.id, x.origen, x.detalle
  from m
  join lateral (
    select 1 as p, case when q.tipo = 'cita' then 'cita' else 'seguimiento' end as origen, q.nombre as detalle
      from siguelo_cola q where q.mensaje_id = m.id
    union all
    select 2, 'masivo', ms.nombre from siguelo_masivo_envios e join siguelo_masivos ms on ms.id = e.masivo_id where e.mensaje_id = m.id
    union all
    select 3, 'ia_' || s.origen, rr.titulo from siguelo_ia_salida s
      left join respuestas_rapidas rr on s.origen = 'respuesta_rapida' and rr.id::text = s.referencia
      where s.mensaje_id = m.id
    union all
    select 4, o.origen, o.detalle from siguelo_mensaje_origen o where o.mensaje_id = m.id
    union all
    select 5, 'persona', u.nombre from usuarios u where u.id = m.agente_id
  ) x on true
  order by m.id, x.p;
$$;
revoke execute on function siguelo_origenes(uuid) from public, anon;
grant execute on function siguelo_origenes(uuid) to authenticated, service_role;

-- ---------- 50. Permisos más livianos (mensajes y etiquetas) ----------
-- Supabase revisa estos permisos en cada cambio que manda en vivo a la página, por cada pestaña
-- abierta. Estaban escritos como "el chat está en la lista de TODOS los chats que puedes ver": con
-- miles de chats, armar esa lista tardaba casi 1 segundo, y se hacía en cada mensaje (con masivos,
-- muchísimas veces). Era el 74% del trabajo de la base, y abrir un chat tardaba varios segundos.
-- Ahora se revisa solo ese chat (o ese contacto). Los permisos son los mismos.
create or replace function siguelo_ve_conversacion(p_conversacion uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select siguelo_ve_linea(c.linea_id) from conversaciones c where c.id = p_conversacion), false);
$$;
revoke execute on function siguelo_ve_conversacion(uuid) from public, anon;
grant execute on function siguelo_ve_conversacion(uuid) to authenticated, service_role;

-- Un contacto de tu cuenta que puedes ver (lo mismo que "contactos_select").
create or replace function siguelo_ve_contacto_id(p_contacto uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select k.empresa_id = (select u.empresa_id from usuario_actual() u) and siguelo_ve_contacto(k.telefono)
    from contactos k where k.id = p_contacto
  ), false);
$$;
revoke execute on function siguelo_ve_contacto_id(uuid) from public, anon;
grant execute on function siguelo_ve_contacto_id(uuid) to authenticated, service_role;

drop policy if exists "mensajes_select" on mensajes;
create policy "mensajes_select" on mensajes for select
  using (siguelo_ve_conversacion(conversacion_id));

drop policy if exists "mensajes_insert" on mensajes;
create policy "mensajes_insert" on mensajes for insert
  with check (siguelo_ve_conversacion(conversacion_id));

drop policy if exists "mensajes_programados_todo" on mensajes_programados;
create policy "mensajes_programados_todo" on mensajes_programados for all
  using (siguelo_ve_conversacion(conversacion_id))
  with check (siguelo_ve_conversacion(conversacion_id));

drop policy if exists "contacto_etiquetas_select" on contacto_etiquetas;
create policy "contacto_etiquetas_select" on contacto_etiquetas for select
  using (siguelo_ve_contacto_id(contacto_id));

drop policy if exists "contacto_etiquetas_insert" on contacto_etiquetas;
create policy "contacto_etiquetas_insert" on contacto_etiquetas for insert
  with check (siguelo_ve_contacto_id(contacto_id));

drop policy if exists "contacto_etiquetas_delete" on contacto_etiquetas;
create policy "contacto_etiquetas_delete" on contacto_etiquetas for delete
  using (siguelo_ve_contacto_id(contacto_id));

-- ---------- 51. La IA lee cada número por separado ----------
-- Antes la IA leía un chat a la vez para todo el CRM: con masivos en los 4 números, un número con
-- muchas respuestas hacía esperar a los demás (Online esperaba a las sucursales). Ahora cada número
-- tiene su propia fila; esta función puede traer los pendientes de un solo número.
drop function if exists siguelo_ia_por_leer(uuid, integer);
drop function if exists siguelo_ia_por_leer(uuid, integer, uuid);
create or replace function siguelo_ia_por_leer(p_empresa uuid, p_quieto_seg integer default 45, p_linea uuid default null)
returns table (
  conversacion_id uuid,
  linea_id uuid,
  telefono text,
  contacto_id uuid,
  ultimo_cliente timestamptz
)
language sql
stable
set search_path = public
as $$
  select cv.id, cv.linea_id, cv.contacto_telefono, c.id, max(m.creado_en)
  from mensajes m
  join conversaciones cv on cv.id = m.conversacion_id
  join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = p_empresa and (p_linea is null or l.id = p_linea)
  left join contactos c on c.empresa_id = p_empresa and c.telefono = cv.contacto_telefono
  left join siguelo_ia_lecturas lec on lec.conversacion_id = cv.id
  where m.remitente = 'cliente'
    and m.creado_en > now() - interval '48 hours'
  group by cv.id, cv.linea_id, cv.contacto_telefono, c.id, lec.leido_hasta, lec.reintentar_en
  having max(m.creado_en) > coalesce(lec.leido_hasta, '-infinity'::timestamptz)
     and max(m.creado_en) < now() - make_interval(secs => p_quieto_seg)
     and (lec.reintentar_en is null or lec.reintentar_en < now())
  order by max(m.creado_en) asc
  limit 20;
$$;
revoke execute on function siguelo_ia_por_leer(uuid, integer, uuid) from public, anon, authenticated;
grant execute on function siguelo_ia_por_leer(uuid, integer, uuid) to service_role;

-- ---------- 52. Agregar un número nuevo ----------
-- La regla de los números ("lineas_admin") pide que el número ya exista en tu cuenta
-- (siguelo_ve_linea): un número nuevo todavía no existe, así que nunca dejaba agregarlo
-- ("new row violates row-level security policy for table lineas_whatsapp"). Para agregar: un dueño
-- que ve todos los números de su cuenta (el dueño principal, o "todos los números"), en su cuenta.
-- El límite de números del plan (sección 42) sigue igual.
drop policy if exists "lineas_agregar" on lineas_whatsapp;
create policy "lineas_agregar" on lineas_whatsapp for insert
  with check (
    (select rol from usuario_actual()) = 'dueno'
    and empresa_id = (select empresa_id from usuario_actual())
    and siguelo_ve_todo()
  );

-- ---------- 53. Mensajes que no llegaron (ID interno de WhatsApp) ----------
-- WhatsApp identifica cada vez más chats con un ID interno ("LID", 14 o 15 dígitos) en vez del número.
-- Si el CRM no sabía el número real, guardaba ese ID como teléfono y le respondía a un número que no
-- existe: WhatsApp aceptaba el envío pero no le llegaba a nadie. El servidor ya lo arregló (manda al ID
-- interno). Esta función, que se llama UNA vez con la hora del arreglo:
--  - marca como "no se entregó" lo que el CRM mandó a esos chats antes de esa hora (en el chat sale en
--    rojo, y "Chats que quedaron sin respuesta" los vuelve a mostrar para responderlos);
--  - vuelve a poner en la fila los envíos de masivos en marcha que fallaron por eso ("no tiene WhatsApp").
-- No toca lo que escribiste desde el teléfono (eso sí llegaba).
create or replace function siguelo_marcar_no_entregados(p_hasta timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mensajes int;
  v_masivos int;
begin
  update mensajes m
     set estado_entrega = 'error',
         error_entrega = 'No llegó: se mandó al ID interno de WhatsApp como si fuera un teléfono (ya está arreglado).'
    from conversaciones c
   where c.id = m.conversacion_id
     and c.contacto_telefono ~ '^[0-9]{14,15}$'
     and m.remitente = 'agente'
     and m.estado_entrega = 'enviado'
     and m.creado_en < p_hasta
     and (
       m.agente_id is not null
       or exists (select 1 from siguelo_cola q where q.mensaje_id = m.id)
       or exists (select 1 from siguelo_masivo_envios x where x.mensaje_id = m.id)
       or exists (select 1 from siguelo_ia_salida s where s.mensaje_id = m.id)
       or exists (select 1 from siguelo_mensaje_origen o where o.mensaje_id = m.id and o.origen <> 'telefono')
     );
  get diagnostics v_mensajes = row_count;

  update siguelo_masivo_envios e
     set estado = 'pendiente', motivo = null
    from siguelo_masivos ms
   where ms.id = e.masivo_id
     and ms.estado in ('programado', 'enviando', 'pausado')
     and e.estado = 'error'
     and e.telefono ~ '^[0-9]{14,15}$'
     and coalesce(e.motivo, '') ilike '%whatsapp%';
  get diagnostics v_masivos = row_count;

  return jsonb_build_object('mensajes_no_entregados', v_mensajes, 'masivos_a_la_fila', v_masivos);
end;
$$;
revoke execute on function siguelo_marcar_no_entregados(timestamptz) from public, anon, authenticated;
grant execute on function siguelo_marcar_no_entregados(timestamptz) to service_role;

-- ---------- 54. Masivos: qué tan interesado está cada cliente ----------
-- Para mandar un masivo solo a los que escribieron y no dijeron nada, a los que preguntaron, a los
-- que casi se inscriben o a los que ya se inscribieron. La IA lee cada chat una vez y anota el nivel;
-- si el cliente vuelve a escribir, lo lee de nuevo la próxima vez que armes un masivo.
create table if not exists siguelo_nivel_interes (
  conversacion_id uuid primary key references conversaciones (id) on delete cascade,
  empresa_id uuid not null references empresas (id) on delete cascade,
  contacto_telefono text not null,
  -- nada: solo saludó o no respondió · interes: preguntó por algo · decidiendo: casi se inscribe
  -- (pidió cómo pagar, dijo que lo va a pensar…) · inscrito: ya se inscribió o compró
  nivel text not null check (nivel in ('nada', 'interes', 'decidiendo', 'inscrito')),
  -- Hasta qué momento del chat se miró: si el cliente escribe después, se vuelve a leer.
  hasta timestamptz not null,
  actualizado_en timestamptz not null default now()
);
create index if not exists siguelo_nivel_interes_empresa_idx on siguelo_nivel_interes (empresa_id);
alter table siguelo_nivel_interes enable row level security;
drop policy if exists "siguelo_nivel_interes_select" on siguelo_nivel_interes;
create policy "siguelo_nivel_interes_select" on siguelo_nivel_interes for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- ---------- 55. Conectar el CRM con Claude ----------
-- Claves para que Claude (claude.ai, en "Conectores") use tu CRM: crear y ver masivos, ver y responder tus
-- preguntas pendientes. Se crean en Mi empresa → Conectar con Claude. Solo se guarda una huella de la clave
-- (no la clave): si la pierdes, creas otra. Sin políticas: solo las lee el servidor.
create table if not exists siguelo_claves_claude (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  usuario_id uuid not null references usuarios (id) on delete cascade,
  nombre text not null default 'Claude',
  huella text not null unique,
  -- Los últimos 4 caracteres, para reconocerla.
  pista text not null,
  activa boolean not null default true,
  creado_en timestamptz not null default now(),
  usado_en timestamptz
);
create index if not exists siguelo_claves_claude_usuario_idx on siguelo_claves_claude (usuario_id);
alter table siguelo_claves_claude enable row level security;

-- ---------- 56. La secretaria de cada sucursal ----------
-- Cuando un cliente pide algo muy puntual (o la IA tiene que consultarte), la IA le pasa este número
-- para que llame o escriba y lo coordine directo, sin quedarse esperando. Se llena en Negocios.
alter table siguelo_negocios
  add column if not exists secretaria_telefono text,
  add column if not exists secretaria_nombre text;

-- ---------- 57. Clientes que llegan por anuncios, y varias secretarias por sucursal ----------
-- Cada chat que llega desde un anuncio queda anotado, con su número. Se detecta de dos formas:
-- "anuncio": WhatsApp trae el dato del anuncio (Facebook o Instagram, "Click to WhatsApp").
-- "frase": el primer mensaje trae una de tus frases del anuncio ("Hola, vi su anuncio…"); sirve también para TikTok.
create table if not exists siguelo_anuncio_chats (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  linea_id uuid references lineas_whatsapp (id) on delete set null,
  conversacion_id uuid references conversaciones (id) on delete cascade,
  contacto_id uuid references contactos (id) on delete cascade,
  telefono text not null,
  red text not null,                    -- Facebook Ads, Instagram Ads, TikTok Ads
  como text not null check (como in ('anuncio', 'frase')),
  anuncio text,                         -- el título del anuncio (si WhatsApp lo manda)
  anuncio_id text,
  texto text,                           -- lo que escribió el cliente
  creado_en timestamptz not null default now()
);
create index if not exists siguelo_anuncio_chats_empresa_idx on siguelo_anuncio_chats (empresa_id, creado_en);
create index if not exists siguelo_anuncio_chats_conv_idx on siguelo_anuncio_chats (conversacion_id, creado_en);
alter table siguelo_anuncio_chats enable row level security;
drop policy if exists "siguelo_anuncio_chats_select" on siguelo_anuncio_chats;
create policy "siguelo_anuncio_chats_select" on siguelo_anuncio_chats for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- Tus frases del anuncio: [{"texto": "Hola, vi su anuncio", "red": "Facebook Ads"}]. Sin políticas: solo el servidor.
create table if not exists siguelo_anuncio_ajustes (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  frases jsonb not null default '[]'::jsonb,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_anuncio_ajustes enable row level security;

-- Los que ya tenían "Facebook Ads" / "Instagram Ads" en su origen cuentan desde su primer chat.
insert into siguelo_anuncio_chats (empresa_id, linea_id, conversacion_id, contacto_id, telefono, red, como, creado_en)
select c.empresa_id, cv.linea_id, cv.id, c.id, c.telefono, c.origen, 'anuncio', cv.creado_en
from contactos c
join lateral (
  select cv.id, cv.linea_id, cv.creado_en from conversaciones cv
  join lineas_whatsapp l on l.id = cv.linea_id and l.empresa_id = c.empresa_id
  where cv.contacto_telefono = c.telefono order by cv.creado_en limit 1
) cv on true
where c.origen in ('Facebook Ads', 'Instagram Ads')
  and not exists (select 1 from siguelo_anuncio_chats a where a.contacto_id = c.id);

-- Varias secretarias por sucursal (turno mañana y turno tarde): [{"nombre": "Grecia (turno mañana)", "telefono": "59160605088"}].
alter table siguelo_negocios add column if not exists secretarias jsonb not null default '[]'::jsonb;
update siguelo_negocios
set secretarias = jsonb_build_array(jsonb_build_object('nombre', coalesce(secretaria_nombre, ''), 'telefono', secretaria_telefono))
where secretaria_telefono is not null and secretarias = '[]'::jsonb;

-- ---------- 58. Inscripciones del sistema del club: comprobante y link del grupo ----------
-- Cuando registras a un niño en tu sistema del club, el CRM le manda al papá o mamá su
-- comprobante (PDF) y el link del grupo de su sucursal. Aquí queda cada comprobante ya
-- mandado (para no mandarlo dos veces) y desde cuándo mira. Sin políticas: solo el servidor.
create table if not exists siguelo_club_enviados (
  empresa_id uuid not null references empresas (id) on delete cascade,
  comprobante_id uuid not null,
  numero text not null,
  telefono text,
  origen text not null default 'registro',  -- 'registro' (lo registraste en el sistema) o 'reserva' (vino del CRM)
  creado_en timestamptz not null default now(),
  primary key (empresa_id, comprobante_id)
);
alter table siguelo_club_enviados enable row level security;

create table if not exists siguelo_club_avisos (
  empresa_id uuid primary key references empresas (id) on delete cascade,
  activo boolean not null default true,
  desde timestamptz not null default now(),  -- registrados en el sistema desde aquí (nunca lo anterior)
  revisado_en timestamptz,
  actualizado_en timestamptz not null default now()
);
alter table siguelo_club_avisos enable row level security;

notify pgrst, 'reload schema';

-- ---------- 59. Grupo de padres: familias nuevas del club, cada día ----------
-- En la ficha del negocio, un grupo marcado como «grupo de padres»: cada día (18:30) el servidor
-- pregunta a tu sistema del club qué familias se inscribieron, las pasa a «Venta ganada», las
-- añade al grupo (o, si WhatsApp no deja, les manda el link) y te manda un resumen.
-- Una fila por celular y grupo: así nadie recibe el link dos veces y se ve quién entró.
create table if not exists siguelo_grupo_padres (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas (id) on delete cascade,
  negocio_id uuid references siguelo_negocios (id) on delete set null,
  grupo_codigo text not null,
  telefono text not null,
  nombre text,
  hijos text,
  sucursal text,
  -- agregado = lo añadió el CRM · ya_estaba = ya era del grupo · link = se le mandó el link
  -- sin_whatsapp = ese número no tiene WhatsApp · error = no se pudo (ver detalle)
  resultado text not null check (resultado in ('agregado', 'ya_estaba', 'link', 'sin_whatsapp', 'error')),
  detalle text,
  entro_en timestamptz,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  unique (empresa_id, grupo_codigo, telefono)
);
alter table siguelo_grupo_padres enable row level security;
drop policy if exists "siguelo_grupo_padres_select" on siguelo_grupo_padres;
create policy "siguelo_grupo_padres_select" on siguelo_grupo_padres for select
  using (empresa_id = (select empresa_id from usuario_actual()));

-- Hasta cuándo se revisó (el «corte» que da el club) y qué día se hizo la última revisión.
alter table siguelo_club_info add column if not exists grupos_corte timestamptz;
alter table siguelo_club_info add column if not exists grupos_dia date;
alter table siguelo_club_info add column if not exists grupos_resumen text;

-- Que Supabase vea las columnas nuevas enseguida.
notify pgrst, 'reload schema';
