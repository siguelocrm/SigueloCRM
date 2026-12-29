#!/usr/bin/env bash
# Base de datos propia: Supabase instalado en tu servidor (en vez de pagar supabase.com).
# Lo corre GitHub (Actions → "Base de datos propia"), como root, por SSH.
#
# Uso: bash base-propia.sh ACCION DOMINIO_API DOMINIO_CRM USUARIO
#   probar  instala Supabase en el servidor y copia todo (datos, usuarios y archivos) SIN
#           tocar el CRM, que sigue con supabase.com. Compara que no falte nada.
#   mudar   pausa el CRM, copia otra vez todo lo último, cambia el CRM a la base propia y lo
#           prende. Los archivos (fotos, audios, PDF) se terminan de copiar después, solos.
#   volver  el CRM vuelve a supabase.com (lo escrito en la base propia mientras tanto no vuelve).
#   estado  cómo va: qué base usa el CRM, la copia de archivos y los respaldos.
#   sql     corre database/siguelo.sql en la base propia (lo que antes pegabas en el SQL Editor
#           de supabase.com). Es seguro repetirlo: no borra nada.
#
# Los secretos llegan en /root/.mudanza.env (cada valor en base64): VIEJO_DB_URL (la conexión
# a la base de supabase.com), VIEJO_URL y VIEJO_SERVICE_KEY. Nunca se muestran.
set -euo pipefail
ACCION="${1:?Falta la acción}"
DOMINIO_API="${2:?Falta el dominio de la base}"
DOMINIO_CRM="${3:?Falta el dominio del CRM}"
USUARIO="${4:?Falta el usuario del CRM}"
export DEBIAN_FRONTEND=noninteractive DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1

SB_DIR="${SB_DIR:-/opt/supabase}"               # dónde queda Supabase
TRABAJO="${TRABAJO:-/root/mudanza}"             # volcados de la base
RESPALDOS="${RESPALDOS:-/root/respaldos}"
SECRETOS="${SECRETOS:-/root/.mudanza.env}"
APP="${APP:-/home/$USUARIO/app}"
PRUEBA="${PRUEBA:-0}"                           # 1 = ensayo en una computadora sin CRM, Caddy ni dominio
LOCAL="http://127.0.0.1:8000"                   # Supabase dentro del servidor
URL_PUBLICA="${URL_PUBLICA:-https://$DOMINIO_API}"
CLI="supabase@2"

[[ "$USUARIO" =~ ^crm-[a-z0-9]+$ ]] || { echo "Usuario raro: $USUARIO"; exit 1; }
for d in "$DOMINIO_API" "$DOMINIO_CRM"; do
  [[ "$d" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Dominio raro: $d"; exit 1; }
done

paso() { printf '\n== %s\n' "$*"; }
error() { printf '✗ %s\n' "$*" >&2; exit 1; }

# ---------- Secretos ----------
leer_secretos() {
  [ -f "$SECRETOS" ] || error "No llegaron los secretos de la base vieja."
  while IFS='=' read -r k v; do
    case "$k" in VIEJO_DB_URL|VIEJO_URL|VIEJO_SERVICE_KEY) printf -v "$k" '%s' "$(printf '%s' "$v" | base64 -d)" ;; esac
  done < "$SECRETOS"
  [ -n "${VIEJO_DB_URL:-}" ] && [ -n "${VIEJO_URL:-}" ] && [ -n "${VIEJO_SERVICE_KEY:-}" ] || error "Faltan secretos de la base vieja."
  VIEJO_URL="${VIEJO_URL%/}"
}

# ---------- Supabase en el servidor ----------
leer_env() { grep -m1 "^$1=" "$SB_DIR/.env" | cut -d= -f2-; }
poner_env() {
  if grep -q "^$1=" "$SB_DIR/.env"; then
    local v="${2//\\/\\\\}"; v="${v//&/\\&}"; v="${v//|/\\|}"
    sed -i "s|^$1=.*|$1=$v|" "$SB_DIR/.env"
  else
    printf '%s=%s\n' "$1" "$2" >> "$SB_DIR/.env"
  fi
}
compose() { (cd "$SB_DIR" && docker compose "$@"); }

instalar_docker() {
  if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
    paso "Docker"
    curl -fsSL https://get.docker.com | sh
  fi
  command -v jq >/dev/null && command -v git >/dev/null && command -v openssl >/dev/null || apt-get install -yq jq git openssl
  command -v node >/dev/null || error "Falta Node (corre primero «Preparar servidor»)."
}

instalar_supabase() {
  # La primera instalación mostró sus claves en el registro (que es público): se rehace con
  # claves nuevas. Solo en el ensayo y nunca si el CRM ya usa esta base.
  if [ -f "$SB_DIR/.env" ] && [ ! -f "$SB_DIR/.claves-ocultas" ]; then
    [ ! -f "$APP/supabase-propio.env" ] || error "El CRM ya usa la base propia: no la reinstalo."
    [ "$ACCION" = probar ] || error "Las claves de la base propia se vieron en un registro. Corre primero «probar»: la reinstala con claves nuevas."
    paso "Reinstalar Supabase con claves nuevas (la copia anterior se descarta)"
    pkill -f "$TRABAJO/copiar.py" || true
    compose down -v >/dev/null 2>&1 || error "No se pudo apagar la instalación anterior."
    rm -rf "${SB_DIR:?}"
  fi
  if [ ! -f "$SB_DIR/.env" ]; then
    paso "Supabase (la primera vez baja unos 3 GB)"
    local tmp; tmp="$(mktemp -d)"
    curl -fsSL https://raw.githubusercontent.com/supabase/supabase/master/docker/setup.sh -o "$tmp/setup.sh"
    mkdir -p "$(dirname "$SB_DIR")"
    # El instalador escribe las claves en pantalla: su salida NO va al registro (es público).
    (cd "$(dirname "$SB_DIR")" && sh "$tmp/setup.sh" -y --skip-deps --project-dir "$(basename "$SB_DIR")") > "$tmp/salida.log" 2>&1 \
      || { grep '^===>' "$tmp/salida.log" | tail -5 || true; rm -rf "$tmp"; error "Falló el instalador de Supabase."; }
    rm -rf "$tmp"
    [ -f "$SB_DIR/.env" ] || error "No se pudo instalar Supabase."
    chmod 600 "$SB_DIR"/.env*
    touch "$SB_DIR/.claves-ocultas"
    echo "✓ Supabase instalado (las claves quedan solo en el servidor)."
  fi
  # Siempre igual (se puede correr varias veces).
  poner_env SUPABASE_PUBLIC_URL "$URL_PUBLICA"
  poner_env API_EXTERNAL_URL "$URL_PUBLICA/auth/v1"
  poner_env SITE_URL "https://$DOMINIO_CRM"
  poner_env ADDITIONAL_REDIRECT_URLS "https://$DOMINIO_CRM/**"
  # Las cuentas las crea el CRM (dueño o supervisor); nadie se registra solo.
  poner_env DISABLE_SIGNUP true
  poner_env ENABLE_EMAIL_AUTOCONFIRM true
  # Nada de Supabase queda abierto a internet: solo dentro del servidor (Caddy pone el HTTPS).
  sed -i -E \
    -e 's#^(\s*- "?)\$\{API_GW_HTTP_PORT#\1127.0.0.1:${API_GW_HTTP_PORT#' \
    -e 's#^(\s*- "?)\$\{KONG_HTTP_PORT#\1127.0.0.1:${KONG_HTTP_PORT#' \
    -e 's#^(\s*- "?)\$\{KONG_HTTPS_PORT#\1127.0.0.1:${KONG_HTTPS_PORT#' \
    -e 's#^(\s*- "?)\$\{POSTGRES_PORT\}:#\1127.0.0.1:${POSTGRES_PORT}:#' \
    -e 's#^(\s*- "?)\$\{POOLER_PROXY_PORT_TRANSACTION\}:#\1127.0.0.1:${POOLER_PROXY_PORT_TRANSACTION}:#' \
    "$SB_DIR"/docker-compose*.yml
  local abiertos
  abiertos="$(compose config --format json | jq -r '[.services[] | (.ports // [])[] | select(.published != null and (.host_ip // "") != "127.0.0.1") | .published] | join(",")')"
  [ -z "$abiertos" ] || error "Supabase quedaría abierto a internet en el puerto $abiertos. No sigo."
}

esperar_supabase() {
  local anon s; anon="$(leer_env ANON_KEY)"; s="$(leer_env SERVICE_ROLE_KEY)"
  for _ in $(seq 1 90); do
    if curl -fs -o /dev/null "$LOCAL/auth/v1/health" -H "apikey: $anon" \
      && curl -fs -o /dev/null "$LOCAL/rest/v1/" -H "apikey: $s" -H "Authorization: Bearer $s" \
      && curl -fs -o /dev/null "$LOCAL/storage/v1/bucket" -H "apikey: $s" -H "Authorization: Bearer $s"; then
      return 0
    fi
    sleep 4
  done
  compose ps || true
  error "Supabase no arrancó en 6 minutos."
}

arrancar_supabase() {
  paso "Prender Supabase"
  compose up -d --quiet-pull 2>&1 | tail -3
  esperar_supabase
  echo "✓ Supabase prendido."
}

# Deja la base nueva vacía (los archivos ya copiados se quedan).
base_desde_cero() {
  paso "Base propia desde cero"
  compose down -v 2>&1 | tail -1
  rm -rf "$SB_DIR/volumes/db/data"
  arrancar_supabase
}

# ---------- SQL ----------
IMAGEN_PG=""
sql_viejo() { docker run --rm -i --network host --entrypoint psql "$IMAGEN_PG" "$VIEJO_DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }
sql_nuevo() { docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }

volcar() {
  paso "Copiar la base de supabase.com"
  IMAGEN_PG="$(docker inspect -f '{{.Config.Image}}' supabase-db)"
  local version; version="$(sql_viejo -tAc 'show server_version_num')"
  echo "Base vieja: Postgres $version."
  [ "${version:0:2}" -le "$(docker exec supabase-db postgres -V | grep -oE '[0-9]+' | head -1)" ] || error "La base vieja es de una versión más nueva que la propia."
  rm -rf "$TRABAJO" && mkdir -p "$TRABAJO" && chmod 700 "$TRABAJO"
  (cd "$TRABAJO"
    npx -y "$CLI" db dump --db-url "$VIEJO_DB_URL" -f roles.sql --role-only
    npx -y "$CLI" db dump --db-url "$VIEJO_DB_URL" -f schema.sql
    npx -y "$CLI" db dump --db-url "$VIEJO_DB_URL" -f data.sql --use-copy --data-only)
  [ -s "$TRABAJO/schema.sql" ] && [ -s "$TRABAJO/data.sql" ] || error "El volcado salió vacío."
  du -sh "$TRABAJO"
}

restaurar() {
  paso "Cargar todo en la base propia"
  # Los roles como administrador; las tablas y funciones quedan del usuario postgres, como en supabase.com.
  { cat "$TRABAJO/roles.sql"; echo 'SET ROLE postgres;'; cat "$TRABAJO/schema.sql"; echo 'RESET ROLE;'
    echo 'SET session_replication_role = replica;'; cat "$TRABAJO/data.sql"; } \
    | sql_nuevo --single-transaction > "$TRABAJO/restaurar.log" 2>&1 \
    || { grep -oE 'ERROR:[^"]*' "$TRABAJO/restaurar.log" | head -5 || true; error "No se pudo cargar la base."; }

  # Lo que el volcado no trae: permisos de los archivos y qué tablas avisan cambios en vivo.
  sql_viejo -tA > "$TRABAJO/extra.sql" <<'SQL'
select format('drop policy if exists %I on %I.%I; create policy %I on %I.%I as %s for %s to %s%s%s;',
  policyname, schemaname, tablename, policyname, schemaname, tablename, permissive, cmd,
  array_to_string(array(select quote_ident(r) from unnest(roles) r), ', '),
  coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', ''))
from pg_policies where schemaname = 'storage';
select format('do $$ begin if not exists (select 1 from pg_publication_tables where pubname = ''supabase_realtime'' and schemaname = %L and tablename = %L) then alter publication supabase_realtime add table %I.%I; end if; end $$;',
  schemaname, tablename, schemaname, tablename)
from pg_publication_tables where pubname = 'supabase_realtime';
SQL
  { echo "do \$\$ begin if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if; end \$\$;"
    cat "$TRABAJO/extra.sql"; } | sql_nuevo --single-transaction

  # Los links guardados de fotos y archivos apuntan a supabase.com: pasan a la base propia.
  # Solo los de TU proyecto viejo (los del sistema del club o del aula no se tocan).
  sql_nuevo -v viejo="$VIEJO_URL/storage/v1/" -v nuevo="$URL_PUBLICA/storage/v1/" <<'SQL'
select set_config('mudanza.viejo', :'viejo', false), set_config('mudanza.nuevo', :'nuevo', false);
set session_replication_role = replica;
do $$
declare c record; n bigint; total bigint := 0;
  v text := current_setting('mudanza.viejo'); w text := current_setting('mudanza.nuevo');
begin
  for c in
    select a.attrelid::regclass as tabla, a.attname as col, format_type(a.atttypid, a.atttypmod) as tipo
    from pg_attribute a join pg_class k on k.oid = a.attrelid join pg_namespace s on s.oid = k.relnamespace
    where s.nspname = 'public' and k.relkind = 'r' and a.attnum > 0 and not a.attisdropped
      and a.atttypid in ('text'::regtype, 'varchar'::regtype, 'json'::regtype, 'jsonb'::regtype, 'text[]'::regtype)
  loop
    execute format('update %s set %I = replace(%I::text, $1, $2)::%s where strpos(%I::text, $1) > 0', c.tabla, c.col, c.col, c.tipo, c.col) using v, w;
    get diagnostics n = row_count;
    if n > 0 then raise notice '%.%: % links', c.tabla, c.col, n; total := total + n; end if;
  end loop;
  raise notice 'Links cambiados: %', total;
end $$;
SQL
}

# Cuántas filas hay en cada tabla, en las dos bases. estricto=1: diferencias grandes cortan.
comparar() {
  paso "Comparar las dos bases"
  local q="select format('select %L, count(*) from %I.%I', schemaname || '.' || relname, schemaname, relname) from pg_stat_user_tables where schemaname = 'public' or (schemaname, relname) in (('auth','users'), ('auth','identities'), ('storage','objects'), ('storage','buckets')) order by 1"
  local consultas; consultas="$(sql_viejo -tAc "$q")"
  printf '%s\n' "$consultas" | sed 's/$/;/' | sql_viejo -tA -F ' ' | sort > "$TRABAJO/conteo-viejo.txt"
  printf '%s\n' "$consultas" | sed 's/$/;/' | sql_nuevo -tA -F ' ' | sort > "$TRABAJO/conteo-nuevo.txt"
  local mal=0 tablas=0 filas=0
  while read -r tabla viejo; do
    nuevo="$(awk -v t="$tabla" '$1 == t {print $2}' "$TRABAJO/conteo-nuevo.txt")"
    tablas=$((tablas + 1)); filas=$((filas + viejo))
    if [ "${nuevo:-x}" != "$viejo" ]; then
      echo "  ⚠ $tabla: supabase.com $viejo, propia ${nuevo:-no está}"
      # Mientras se copia, alguien puede seguir escribiendo en la vieja: se aceptan pocas.
      local dif=$(( viejo - ${nuevo:-0} )); dif=${dif#-}
      [ "$dif" -le $(( 20 + viejo / 100 )) ] || mal=$((mal + 1))
    fi
  done < "$TRABAJO/conteo-viejo.txt"
  echo "Tablas: $tablas · filas: $filas."
  [ "$mal" -eq 0 ] || return 1
  echo "✓ Está todo."
}

# ---------- Archivos (fotos, audios, PDF) ----------
copiar_archivos() { # $1 = máximo (0 = todos); $2 = 1 en segundo plano
  sql_viejo -tA -F $'\t' -c "select bucket_id, name, coalesce(metadata->>'mimetype', 'application/octet-stream') from storage.objects where name not like '%/.emptyFolderPlaceholder' order by created_at desc" > "$TRABAJO/archivos.tsv"
  echo "Archivos en supabase.com: $(wc -l < "$TRABAJO/archivos.tsv")."
  export VIEJO_URL VIEJO_SERVICE_KEY NUEVO_URL="$LOCAL" NUEVO_SERVICE_KEY="$(leer_env SERVICE_ROLE_KEY)"
  local cmd=(python3 "$TRABAJO/copiar.py" "$TRABAJO/archivos.tsv" "$1")
  cat > "$TRABAJO/copiar.py" <<'PY'
import os, sys, urllib.request, urllib.parse, urllib.error
from concurrent.futures import ThreadPoolExecutor
lista, maximo = sys.argv[1], int(sys.argv[2])
V, VK = os.environ['VIEJO_URL'], os.environ['VIEJO_SERVICE_KEY']
N, NK = os.environ['NUEVO_URL'], os.environ['NUEVO_SERVICE_KEY']
filas = [l.rstrip('\n').split('\t') for l in open(lista, encoding='utf-8') if l.strip()]
if maximo: filas = filas[:maximo]
def pedir(url, clave, datos=None, extra=None, metodo='GET'):
    h = {'apikey': clave, 'Authorization': 'Bearer ' + clave, **(extra or {})}
    with urllib.request.urlopen(urllib.request.Request(url, data=datos, headers=h, method=metodo), timeout=120) as r:
        return r.status, r.read()
def uno(f):
    cubo, nombre, tipo = f
    ruta = urllib.parse.quote(cubo, safe='') + '/' + urllib.parse.quote(nombre, safe='/')
    try:
        pedir(f'{N}/storage/v1/object/{ruta}', NK, extra={'Range': 'bytes=0-0'})
        return 'ya'
    except urllib.error.HTTPError:
        pass
    try:
        _, datos = pedir(f'{V}/storage/v1/object/{ruta}', VK)
        pedir(f'{N}/storage/v1/object/{ruta}', NK, datos, {'Content-Type': tipo, 'x-upsert': 'true'}, 'POST')
        return 'copiado'
    except Exception as e:
        return f'error {cubo}/{nombre}: {getattr(e, "code", "")} {e}'
c = {'ya': 0, 'copiado': 0, 'error': 0}
with ThreadPoolExecutor(8) as ex:
    for i, r in enumerate(ex.map(uno, filas), 1):
        if r.startswith('error'):
            c['error'] += 1; print(r, flush=True)
        else:
            c[r] += 1
        if i % 200 == 0 or i == len(filas):
            print(f'{i}/{len(filas)} · copiados {c["copiado"]} · ya estaban {c["ya"]} · con error {c["error"]}', flush=True)
print('TERMINADO' if not c['error'] else f'TERMINADO CON {c["error"]} ERRORES', flush=True)
PY
  if [ "$2" = 1 ]; then
    setsid nohup "${cmd[@]}" > "$TRABAJO/archivos.log" 2>&1 < /dev/null &
    echo "Los archivos se siguen copiando solos (ver «estado»)."
  else
    "${cmd[@]}" | tail -5
  fi
}

# ---------- Caddy: https://DOMINIO_API → Supabase (solo lo que usa el CRM) ----------
publicar_api() {
  [ "$PRUEBA" = 1 ] && return 0
  paso "Dirección $DOMINIO_API"
  local ip_dns; ip_dns="$(getent ahostsv4 "$DOMINIO_API" | awk 'NR==1{print $1}')"
  [ -n "$ip_dns" ] || error "$DOMINIO_API todavía no existe. Crea en Cloudflare el registro A «api» con la IP del servidor (nube gris) y vuelve a correr."
  ip -4 -o addr show | grep -qw "$ip_dns" || error "$DOMINIO_API apunta a $ip_dns, que no es este servidor. En Cloudflare: la IP del servidor y la nube gris (DNS only)."
  mkdir -p /etc/caddy/sitios
  cat > /etc/caddy/sitios/base.caddy <<EOF
$DOMINIO_API {
	@supabase path /rest/v1/* /auth/v1/* /storage/v1/* /realtime/v1/* /graphql/v1/* /functions/v1/*
	handle @supabase {
		reverse_proxy 127.0.0.1:8000
	}
	respond 404
}
EOF
  grep -q '^import /etc/caddy/sitios/' /etc/caddy/Caddyfile || printf '\nimport /etc/caddy/sitios/*.caddy\n' >> /etc/caddy/Caddyfile
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  systemctl reload caddy
  for _ in $(seq 1 40); do
    curl -fsS -o /dev/null "$URL_PUBLICA/auth/v1/health" -H "apikey: $(leer_env ANON_KEY)" && { echo "✓ $URL_PUBLICA responde con HTTPS."; return 0; }
    sleep 3
  done
  error "$URL_PUBLICA no responde (¿el certificado HTTPS?). Revisa que la nube de «api» esté gris en Cloudflare."
}

# ---------- Respaldo diario ----------
instalar_respaldos() {
  [ "$PRUEBA" = 1 ] && return 0
  mkdir -p "$RESPALDOS" && chmod 700 "$RESPALDOS"
  cat > /usr/local/bin/respaldo-base <<EOF
#!/usr/bin/env bash
# Copia diaria de la base propia (se guardan 14 días).
set -euo pipefail
f="$RESPALDOS/base-\$(date +%F).dump"
docker exec supabase-db pg_dump -U supabase_admin -d postgres -Fc > "\$f.tmp" && mv "\$f.tmp" "\$f"
find "$RESPALDOS" -name 'base-*.dump' -mtime +14 -delete
EOF
  chmod 700 /usr/local/bin/respaldo-base
  echo '20 4 * * * root /usr/local/bin/respaldo-base' > /etc/cron.d/respaldo-base
  echo "✓ Respaldo de la base todos los días a las 4:20 (en $RESPALDOS, 14 días)."
}

# ---------- El CRM ----------
crm() { [ "$PRUEBA" = 1 ] || su - "$USUARIO" -c "pm2 $1 crm" >/dev/null; }
crm_responde() {
  [ "$PRUEBA" = 1 ] && return 0
  for _ in $(seq 1 30); do curl -fsS -o /dev/null http://127.0.0.1:3001/ && return 0; sleep 2; done
  return 1
}
# Cambia la base del CRM: $1 = URL, $2 = clave de servicio.
apuntar_crm() {
  [ "$PRUEBA" = 1 ] && return 0
  local env="$APP/current/.env"
  [ -f "$env" ] || error "No encuentro el CRM publicado en $APP/current."
  { grep -v -E '^SUPABASE_(URL|SERVICE_KEY)=' "$env" || true; printf 'SUPABASE_URL=%s\nSUPABASE_SERVICE_KEY=%s\n' "$1" "$2"; } > "$env.nuevo"
  chown "$USUARIO:$USUARIO" "$env.nuevo"; chmod 600 "$env.nuevo"; mv "$env.nuevo" "$env"
  crm restart
  crm_responde || error "El CRM no prendió después del cambio."
}
guardar_base_propia() {
  [ "$PRUEBA" = 1 ] && return 0
  install -m 600 -o "$USUARIO" -g "$USUARIO" /dev/null "$APP/supabase-propio.env"
  printf 'SUPABASE_URL=%s\nSUPABASE_SERVICE_KEY=%s\n' "$URL_PUBLICA" "$(leer_env SERVICE_ROLE_KEY)" > "$APP/supabase-propio.env"
  install -m 644 -o "$USUARIO" -g "$USUARIO" /dev/null "$APP/supabase-publico.env"
  printf 'SUPABASE_URL=%s\nSUPABASE_ANON_KEY=%s\n' "$URL_PUBLICA" "$(leer_env ANON_KEY)" > "$APP/supabase-publico.env"
}

estado() {
  paso "Estado"
  if [ -f "$APP/supabase-propio.env" ]; then echo "El CRM usa la BASE PROPIA ($URL_PUBLICA)."; else echo "El CRM usa supabase.com."; fi
  if [ -f "$SB_DIR/.env" ]; then compose ps --format '{{.Service}}: {{.Status}}' 2>/dev/null | sed 's/^/  /'; else echo "Supabase todavía no está instalado."; fi
  [ -f "$TRABAJO/archivos.log" ] && { echo "Copia de archivos:"; tail -3 "$TRABAJO/archivos.log" | sed 's/^/  /'; }
  ls -1t "$RESPALDOS"/base-*.dump 2>/dev/null | head -3 | sed 's/^/  respaldo: /' || true
  df -h / | tail -1 | awk '{print "Disco: " $3 " usados de " $2}'
  free -h | awk '/Mem/ {print "Memoria: " $3 " usados de " $2}'
}

# ---------- Acciones ----------
case "$ACCION" in
  probar)
    leer_secretos; instalar_docker; instalar_supabase; arrancar_supabase
    base_desde_cero; volcar; restaurar
    comparar || echo "⚠ Hay diferencias grandes: no hagas la mudanza hasta revisarlas."
    paso "Archivos: prueba con los 30 más nuevos"
    copiar_archivos 30 0
    copiar_archivos 0 1
    ( publicar_api ) || echo "⚠ Falta la dirección $DOMINIO_API: sin ella no se puede mudar (el ensayo de datos sí salió)."
    instalar_respaldos
    echo
    echo "✓ Ensayo listo. El CRM sigue con supabase.com, no cambió nada para nadie."
    echo "  Cuando quieras mudarte de verdad: «Base de datos propia» con la acción «mudar»."
    ;;
  mudar)
    leer_secretos; instalar_docker; instalar_supabase; arrancar_supabase; publicar_api
    paso "Pausar el CRM (unos minutos)"
    crm stop
    listo=0
    trap '[ "$listo" = 1 ] || { echo "✗ Algo falló: el CRM vuelve a prender con supabase.com, como estaba."; crm start || true; }' EXIT
    base_desde_cero; volcar; restaurar
    comparar || error "Faltan datos en la base propia. No me mudo."
    paso "El CRM pasa a la base propia"
    guardar_base_propia
    apuntar_crm "$URL_PUBLICA" "$(leer_env SERVICE_ROLE_KEY)"
    listo=1
    echo "✓ El CRM ya usa la base propia."
    paso "Archivos"
    copiar_archivos 0 1
    instalar_respaldos
    ;;
  volver)
    leer_secretos
    paso "El CRM vuelve a supabase.com"
    [ "$PRUEBA" = 1 ] || for f in supabase-propio.env supabase-publico.env; do
      [ -f "$APP/$f" ] && mv "$APP/$f" "$APP/$f.desactivado-$(date +%Y%m%d-%H%M)"
    done
    apuntar_crm "$VIEJO_URL" "$VIEJO_SERVICE_KEY"
    echo "✓ El CRM volvió a supabase.com (la base propia queda guardada, sin usarse)."
    ;;
  estado) estado ;;
  sql)
    paso "Correr database/siguelo.sql en la base propia"
    [ -s "${SQL_ARCHIVO:-/root/siguelo.sql}" ] || error "No llegó el archivo SQL."
    mkdir -p "$TRABAJO"
    if ! { echo 'SET ROLE postgres;'; cat "${SQL_ARCHIVO:-/root/siguelo.sql}"; } | sql_nuevo --single-transaction > "$TRABAJO/sql.log" 2>&1; then
      grep -v '^NOTICE' "$TRABAJO/sql.log" | tail -20
      error "El SQL tuvo un error: no se cambió nada."
    fi
    rm -f "${SQL_ARCHIVO:-/root/siguelo.sql}"
    echo "✓ SQL aplicado."
    ;;
  *) error "Acción desconocida: $ACCION" ;;
esac
