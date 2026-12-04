#!/usr/bin/env bash
# Runs on the VPS (as the `deploy` user, inside /opt/pista) after the code was updated.
# Called by .github/workflows/deploy.yml; can also be run by hand: `bash scripts/deploy.sh`.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! grep -q '^DOMAIN=.' .env 2>/dev/null; then
  echo "Falta DOMAIN en /opt/pista/.env (ej. DOMAIN=pista.tudominio.com)" >&2
  exit 1
fi

mkdir -p backups
docker compose up -d --build --remove-orphans

echo "Esperando a que la app responda..."
for i in $(seq 1 30); do
  if docker compose exec -T app wget -qO- http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    echo "App en linea ($(git rev-parse --short HEAD))"
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 2
done

echo "La app no respondio a tiempo. Ultimos logs:" >&2
docker compose logs --tail 50 app >&2
exit 1
