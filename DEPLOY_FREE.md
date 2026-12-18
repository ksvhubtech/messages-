# Deploy Bloom for free

## Recommended: Oracle Cloud Always Free VM

Bloom currently persists accounts, conversations, sessions, and uploaded media in files under `BLOOM_DATA_DIR`. It is a single-process application. A small Linux VM with a persistent boot volume is therefore a better fit than a free serverless or ephemeral web-service tier.

Oracle currently lists Always Free compute, including Ampere A1 capacity equivalent to up to 2 OCPUs and 12 GB RAM, plus 200 GB total Always Free block-volume storage in the home region. Availability is capacity-dependent. Idle compute may be reclaimed under Oracle's published inactivity criteria. Check the current terms before provisioning:

- https://www.oracle.com/in/cloud/free/
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

### 1. Create the VM

1. Create an Oracle Cloud Free Tier account. Oracle may request a supported payment card for identity verification; a temporary authorization hold may appear. Do not select paid resources.
2. Choose your home region carefully. Create an Ubuntu VM marked **Always Free Eligible**. Ampere A1 is ARM-based; the included Node 22 Alpine Docker image supports ARM64. If A1 capacity is unavailable, retry later or choose an eligible AMD micro instance.
3. Assign a public IPv4 address and configure the VCN security list/network security group to allow inbound TCP ports 22, 80, and 443. Restrict SSH (22) to your own IP.
4. Keep the boot volume within the Always Free block-volume allowance.

### 2. Install Docker and a reverse proxy

SSH into the VM and install Docker Engine and the Docker Compose plugin using the official Ubuntu instructions: https://docs.docker.com/engine/install/ubuntu/

Open ports 80 and 443 in the VM firewall as well as the Oracle network rules. Point a domain's DNS A record to the VM public IP. A domain is optional; HTTPS certificates are easier with a domain.

### 3. Get the application onto the VM

Push this project to a private Git repository, then on the VM run:

```bash
git clone YOUR_PRIVATE_REPOSITORY_URL bloom
cd bloom
cp .env.example .env
nano .env
```

Set `.env` values. `BASE_URL` must be the public HTTPS origin, for example `https://chat.example.com`. Set `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3000`, and `BLOOM_DATA_DIR=/data`. Set `BLOOM_ADMIN_IDS` only if you have deliberately provisioned administrator IDs. Keep TURN credentials and any other secrets out of Git.

### 4. Run Bloom with persistent storage

Create `compose.yaml` in the project root:

```yaml
services:
  bloom:
    build: .
    container_name: bloom
    restart: unless-stopped
    env_file: .env
    environment:
      NODE_ENV: production
      HOST: 0.0.0.0
      PORT: 3000
      BLOOM_DATA_DIR: /data
    ports:
      - 127.0.0.1:3000:3000
    volumes:
      - bloom-data:/data
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
volumes:
  bloom-data:
```

Start and verify:

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3000/healthz
```

### 5. Enable HTTPS

Install Caddy on the VM and configure its site address to your domain. A minimal `/etc/caddy/Caddyfile` is:

```caddy
chat.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Replace the domain with yours, ensure DNS points to the VM and ports 80/443 are open, then reload Caddy. Caddy obtains and renews a TLS certificate automatically. Set `BASE_URL=https://chat.example.com` and restart Bloom after changing `.env`.

### 6. Backups and updates

- Back up the Docker volume (`/data`) regularly and store a second encrypted copy off the VM. Test restoration.
- Do not expose port 3000 publicly; the reverse proxy should be the only public application entry point.
- Update with `git pull` followed by `docker compose up -d --build`. Take a backup first.
- Keep exactly one Bloom application instance. Its current JSON file store and in-memory sessions/rate limits are not designed for multiple replicas.
- Monitor disk usage; uploaded media can grow quickly.

## Alternative: Render Free (demo only)

The included `render.yaml` can deploy a free demo. Create a Blueprint from the repository and set `BASE_URL` to the assigned HTTPS URL. **Do not use this for real accounts or messages:** Render Free services spin down after inactivity and their local filesystem is erased on restart, spin-down, or redeploy. Bloom stores its JSON database and uploaded media on that filesystem. The app may appear to work but user data can disappear. Render also documents that its free Postgres database expires after 30 days, so that is not a durable production replacement. See https://render.com/docs/free.

## Production launch blockers

This deployment guide does not make the application production-grade by itself. Before inviting real users, address at least these items:

1. Replace the JSON file store with a transactional database and move attachments to durable object storage. Add tested automated backups and restore drills.
2. Verify mobile-number ownership with OTP. The current app explicitly does not verify phone ownership, so another person can register a number first.
3. Replace the four-digit passcode-only public authentication model with stronger authentication and appropriate account recovery.
4. Review session lifecycle, brute-force protection across restarts/instances, authorization, abuse reporting, data retention/deletion, and privacy obligations.
5. Add security monitoring, alerting, dependency/security scanning, and an incident-response process.
6. Do not describe Bloom as end-to-end encrypted; the current backup interface explicitly says it is not E2EE.

Free-tier availability, quotas, account verification, and provider policies can change. Always check the provider's current official terms and configure billing alerts/quotas where available.
