#!/usr/bin/env bash
# Creates the EstraFlow staging droplet and firewall on DigitalOcean (Bangalore).
# Prints exactly what it will create and does nothing without --yes.
# Needs: doctl signed in (doctl auth init, run by you), and an SSH key added to DigitalOcean.
set -euo pipefail
REGION=blr1
SIZE=${SIZE:-s-2vcpu-4gb}          # staging: 2 vCPU / 4 GB (Temporal + Postgres + apps in Docker)
IMAGE=ubuntu-24-04-x64
NAME=estraflow-staging
TAG=estraflow-staging
SSH_KEY=${SSH_KEY:?set SSH_KEY to the name or fingerprint of your DigitalOcean SSH key}
MY_IP=$(curl -fsS https://api.ipify.org)

cat <<PLAN
Will create in DigitalOcean ($REGION, Bangalore):
  1. Droplet   $NAME   size $SIZE   image $IMAGE   tag $TAG   (monitoring on, backups off)
  2. Firewall  $NAME-fw  for tag $TAG:
       inbound:  SSH (22) from $MY_IP only; nothing else (web traffic comes through Cloudflare Tunnel)
       outbound: all
Nothing else is created. Cost: the droplet size's monthly price (see DigitalOcean's pricing page).
PLAN
[[ "${1:-}" == "--yes" ]] || { echo; echo "Run again with --yes to create these."; exit 0; }

KEY_ID=$(doctl compute ssh-key list --format ID,Name,FingerPrint --no-header | awk -v k="$SSH_KEY" '$0 ~ k {print $1; exit}')
[[ -n "$KEY_ID" ]] || { echo "SSH key '$SSH_KEY' not found in DigitalOcean."; exit 1; }
PUB=$(doctl compute ssh-key get "$KEY_ID" --format PublicKey --no-header)
INIT=$(mktemp); sed "s#ssh_authorized_keys: \[\]#ssh_authorized_keys: [\"$PUB\"]#" "$(dirname "$0")/cloud-init.yaml" > "$INIT"

doctl compute droplet create "$NAME" --region "$REGION" --size "$SIZE" --image "$IMAGE" --tag-name "$TAG" \
  --ssh-keys "$KEY_ID" --enable-monitoring --user-data-file "$INIT" --wait
doctl compute firewall create --name "$NAME-fw" --tag-names "$TAG" \
  --inbound-rules "protocol:tcp,ports:22,address:$MY_IP/32" \
  --outbound-rules "protocol:tcp,ports:all,address:0.0.0.0/0,address:::/0 protocol:udp,ports:all,address:0.0.0.0/0,address:::/0 protocol:icmp,address:0.0.0.0/0,address:::/0"
rm -f "$INIT"
doctl compute droplet list --tag-name "$TAG" --format Name,PublicIPv4,Region,Status
