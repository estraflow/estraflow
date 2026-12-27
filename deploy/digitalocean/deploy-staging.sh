#!/usr/bin/env bash
# Copies the current code to the staging droplet and (re)starts it. Run from the repository root.
# Needs: the droplet's address in STAGING_HOST, and .env.staging filled in (never committed).
set -euo pipefail
HOST=${STAGING_HOST:?set STAGING_HOST to the droplet IP}
[[ -f .env.staging ]] || { echo "Create .env.staging from deploy/digitalocean/env.staging.example first."; exit 1; }
rsync -az --delete --exclude node_modules --exclude '**/dist' --exclude .git --exclude memories --exclude docs/internal \
  --exclude '.env' --exclude '.env.production' ./ "deploy@$HOST:/opt/estraflow/"
scp .env.staging "deploy@$HOST:/opt/estraflow/.env.staging"
ssh "deploy@$HOST" 'cd /opt/estraflow && chmod 600 .env.staging && cp .env.staging .env.production && \
  docker compose -f docker-compose.prod.yml -f deploy/digitalocean/docker-compose.staging.yml --env-file .env.staging up -d --build && \
  docker compose -f docker-compose.prod.yml -f deploy/digitalocean/docker-compose.staging.yml --env-file .env.staging ps'
