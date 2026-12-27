# Staging on DigitalOcean

One droplet in Bangalore runs the whole stack (web, API, worker, Temporal, Postgres) with Docker Compose.
No web port is open: **Cloudflare Tunnel** carries traffic to it, and **Cloudflare Access** decides who may open it.
SSH is open only to the address that created it.

## 1. Accounts (once)

1. DigitalOcean: create the account (turn on two-factor login). Add your SSH public key under **Settings → Security**.
2. Install and sign in to the DigitalOcean command line on your Mac (you type the token yourself; never paste it in chat):
   ```bash
   brew install doctl
   doctl auth init --context specmatics
   ```
3. Cloudflare: add `estraflow.com` to your Cloudflare account (or use the account that already holds specmatics.ai).

## 2. Cloudflare Tunnel and Access (once)

1. **Zero Trust → Networks → Tunnels → Create a tunnel** (type *Cloudflared*), name `estraflow-staging`, choose **Docker**, and copy the **token** from the command it shows.
2. In the tunnel's **Public hostnames**, add `staging.estraflow.com` → service `http://web:8080`.
3. **Zero Trust → Access → Applications → Add → Self-hosted**, domain `staging.estraflow.com`:
   - Policy **Allow**: your email (and testers' emails), sign-in with a one-time email code or Google.
   - Policy **Bypass** (higher in the list): paths `/hooks/*` and `/forms/*` — app webhooks and hosted forms (they check their own signatures and secret addresses).

## 3. Create the droplet

```bash
SSH_KEY="<your key name>" deploy/digitalocean/create-staging.sh          # shows exactly what it will create
SSH_KEY="<your key name>" deploy/digitalocean/create-staging.sh --yes    # creates it
```

## 4. Settings and first deploy

```bash
cp deploy/digitalocean/env.staging.example .env.staging     # fill in: secrets (openssl rand -hex 32), tunnel token
STAGING_HOST=<droplet IP> deploy/digitalocean/deploy-staging.sh
```

Open https://staging.estraflow.com, sign in through Cloudflare Access, then create an EstraFlow account.

## Updating

Run `deploy-staging.sh` again. Later this moves to GitHub Actions (push to `main` → staging).

## What is protected

| Layer | Protection |
|---|---|
| Network | No public web port; firewall allows SSH only from your address; Cloudflare DDoS protection |
| Access | Cloudflare Access sign-in before anything loads (bypass only for webhooks and forms) |
| Server | SSH keys only, no root or password login, automatic security updates, fail2ban |
| App | Staging banner, `noindex` headers and robots.txt, its own secrets, test data only |
