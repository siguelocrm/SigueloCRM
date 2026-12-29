#!/usr/bin/env bash
# Deja listo un servidor Ubuntu 24.04 recién comprado (Contabo u otro) para el CRM.
# Lo corre GitHub (Actions → "Preparar servidor"), como root, por SSH. Se puede correr
# varias veces: lo que ya está hecho no se rompe.
#
# Uso: bash preparar-servidor.sh USUARIO "LLAVE_PUBLICA" [DOMINIO]
#   USUARIO        el mismo de DEPLOY_USER (crm-algo): con él publica GitHub
#   LLAVE_PUBLICA  la pública de DEPLOY_KEY (GitHub la calcula)
#   DOMINIO        opcional (crm.clubinfinitychess.com). Sin él, el CRM responde por la IP (http).
set -euo pipefail
USUARIO="$1"
LLAVE="$2"
DOMINIO="${3:-}"
export DEBIAN_FRONTEND=noninteractive

[[ "$USUARIO" =~ ^crm-[a-z0-9]+$ ]] || { echo "Usuario raro: $USUARIO"; exit 1; }

echo "== Paquetes del sistema"
apt-get update -q
apt-get upgrade -yq
apt-get install -yq curl ca-certificates gnupg ufw debian-keyring debian-archive-keyring apt-transport-https

echo "== Node 22"
if ! node -v 2>/dev/null | grep -q '^v2[2-9]'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -yq nodejs
fi
node -v

echo "== PM2 (mantiene el CRM prendido y lo levanta si se reinicia el servidor)"
command -v pm2 >/dev/null || npm install -g pm2@5

echo "== Caddy (HTTPS automático)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -yq caddy
fi

echo "== Usuario $USUARIO (con él publica GitHub)"
id "$USUARIO" >/dev/null 2>&1 || adduser --disabled-password --gecos "" "$USUARIO"
install -d -m 700 -o "$USUARIO" -g "$USUARIO" "/home/$USUARIO/.ssh"
grep -qxF "$LLAVE" "/home/$USUARIO/.ssh/authorized_keys" 2>/dev/null || echo "$LLAVE" >> "/home/$USUARIO/.ssh/authorized_keys"
chown "$USUARIO:$USUARIO" "/home/$USUARIO/.ssh/authorized_keys"; chmod 600 "/home/$USUARIO/.ssh/authorized_keys"
# La misma llave para root: así las próximas veces GitHub entra sin contraseña.
install -d -m 700 /root/.ssh
grep -qxF "$LLAVE" /root/.ssh/authorized_keys 2>/dev/null || echo "$LLAVE" >> /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
# Las sesiones de WhatsApp quedan fuera de cada versión: publicar no obliga a escanear otra vez.
install -d -o "$USUARIO" -g "$USUARIO" "/home/$USUARIO/app" "/home/$USUARIO/app/releases" "/home/$USUARIO/app/whatsapp-sesiones"

echo "== Comando 'publicar' (lo usa .github/workflows/publicar.yml)"
cat > /usr/local/bin/publicar <<'EOF'
#!/usr/bin/env bash
# Recibe por la entrada el paquete que arma GitHub, lo instala como versión nueva y reinicia el CRM.
# Si la versión nueva no arranca, vuelve a la anterior.
set -euo pipefail
APP="$HOME/app"
nueva="$APP/releases/$(date +%Y%m%d-%H%M%S)"
anterior="$(readlink -f "$APP/current" 2>/dev/null || true)"
mkdir -p "$nueva"
tar -xzf - -C "$nueva"
printf '\nPORT=3001\nAUTH_DIR=%s\n' "$APP/whatsapp-sesiones" >> "$nueva/.env"
# Con la base propia (Actions → "Base de datos propia"), el CRM usa esa en vez de supabase.com.
if [ -f "$APP/supabase-propio.env" ]; then
  { grep -v -E '^SUPABASE_(URL|SERVICE_KEY)=' "$nueva/.env" || true; cat "$APP/supabase-propio.env"; } > "$nueva/.env.tmp"
  mv "$nueva/.env.tmp" "$nueva/.env"
fi
chmod 600 "$nueva/.env"

arrancar() {
  ln -sfn "$1" "$APP/current"
  pm2 delete crm >/dev/null 2>&1 || true
  pm2 start "$1/server/dist/index.js" --name crm --cwd "$1" --time >/dev/null
  pm2 save >/dev/null
}
responde() {
  for _ in $(seq 1 30); do
    curl -fsS -o /dev/null http://127.0.0.1:3001/ && return 0
    sleep 2
  done
  return 1
}

arrancar "$nueva"
if responde; then
  echo "✓ CRM publicado ($(basename "$nueva"))"
  # Se guardan las 3 últimas versiones.
  ls -1dt "$APP"/releases/* | tail -n +4 | xargs -r rm -rf
  exit 0
fi
echo "✗ La versión nueva no arrancó. Últimas líneas:"
pm2 logs crm --lines 40 --nostream || true
if [ -n "$anterior" ] && [ -d "$anterior" ]; then
  echo "Vuelvo a la versión anterior."
  arrancar "$anterior"
fi
exit 1
EOF
chmod 755 /usr/local/bin/publicar

echo "== Que el CRM arranque solo si se reinicia el servidor"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$USUARIO" --hp "/home/$USUARIO" >/dev/null

echo "== Caddy: dirección del CRM"
# En /etc/caddy/sitios quedan las otras direcciones (por ejemplo la de la base propia).
mkdir -p /etc/caddy/sitios
if [ -n "$DOMINIO" ]; then
  printf '%s {\n\treverse_proxy 127.0.0.1:3001\n}\n' "$DOMINIO" > /etc/caddy/Caddyfile
else
  printf ':80 {\n\treverse_proxy 127.0.0.1:3001\n}\n' > /etc/caddy/Caddyfile
fi
printf '\nimport /etc/caddy/sitios/*.caddy\n' >> /etc/caddy/Caddyfile
systemctl enable caddy >/dev/null 2>&1 || true
systemctl reload caddy || systemctl restart caddy

echo "== Firewall: solo SSH, http y https"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

echo "✓ Servidor listo${DOMINIO:+ para $DOMINIO}."
