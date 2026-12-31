#!/usr/bin/env bash
# Pasang atau perbarui aplikasi di VPS Ubuntu, sebagai root:
#   bash deploy/install.sh domainanda.cloud
# Aman dijalankan ulang: kata sandi di deploy/.env dan isi database dipertahankan.
set -euo pipefail
cd "$(dirname "$0")"

domain="${1:-}"
if [[ ! "$domain" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]]; then
  echo "Pakai: bash deploy/install.sh domainanda.cloud (tanpa https:// dan www)" >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "== Memasang Docker"
  curl -fsSL https://get.docker.com | sh
fi

if [[ -z "$(swapon --show)" ]]; then
  echo "== Menambah swap 2 GB"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile \
    && echo '/swapfile none swap sw 0 0' >> /etc/fstab || echo "Swap tidak bisa dibuat, dilewati."
fi

if [[ ! -f .env ]]; then
  (
    umask 077
    cat > .env <<ENV
DOMAIN=$domain
DB_ROOT_PASSWORD=$(openssl rand -hex 24)
DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 64)
ENCRYPTION_KEY=$(openssl rand -hex 32)
ADMIN_PASSWORD=$(openssl rand -hex 8)
ENV
  )
else
  sed -i "s/^DOMAIN=.*/DOMAIN=$domain/" .env
fi

echo "== Mengunduh dan menjalankan aplikasi"
docker compose pull
docker compose up -d --remove-orphans
docker image prune -f >/dev/null

echo "== Menunggu https://$domain"
for _ in $(seq 60); do
  if curl -fsS -m 5 -o /dev/null "https://$domain/" 2>/dev/null; then
    echo "Situs sudah online: https://$domain"
    echo "Login admin: admin. Kata sandi awalnya ada di $(pwd)/.env, baris ADMIN_PASSWORD."
    exit 0
  fi
  sleep 5
done
echo "Belum bisa dibuka. Pastikan DNS $domain mengarah ke IP server ini, lalu periksa: docker compose -f $(pwd)/docker-compose.yml logs caddy backend" >&2
exit 1
