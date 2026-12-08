# Remote access and authentication

TaskTracker is built to run on a machine at home. Out of the box the API is open, which
is fine on a trusted network. This page covers the two things to add before you reach it
from anywhere else:

1. **API authentication** inside TaskTracker (bearer token, Cloudflare Access JWT).
2. **A Cloudflare Tunnel with Cloudflare Access** in front of it, so no router port is
   opened and only you get through.

You can use either one alone, but they are meant to work together.

## How a request is authenticated

Every `/api*` request goes through `services/auth.py`, in this order:

| Step | Check | Actor written to the activity log |
|---|---|---|
| 1 | A valid Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie), verified against your team's public keys and the application's AUD tag | `cf:<email>` |
| 2 | A valid bearer token (`Authorization: Bearer <token>` or `X-API-Token`) | `?actor=` / `X-Actor` hint, else `device` |
| 3 | `TASKTRACKER_REQUIRE_AUTH` is off (the default): everything is allowed | hint, else `lan` or `anon` |
| 4 | `TASKTRACKER_TRUST_LAN` is on and the client IP is inside `TASKTRACKER_LAN_CIDR` | hint, else `lan` |

Anything else gets `401`. The static web app itself (`/`, `/static/*`) is always served,
so the page can load and then ask for a token: when the API answers `401`, the web app
prompts for the token once and keeps it in that browser's local storage.

Loopback is never treated as LAN, because a tunnel or reverse proxy on the same host
connects from loopback. If you run TaskTracker behind a reverse proxy, set
`TASKTRACKER_TRUSTED_PROXY` to the proxy's IP so the real client IP is read from
`X-Forwarded-For`.

### Turning on token auth

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Put the result in `.env` and restart:

```
TASKTRACKER_REQUIRE_AUTH=true
TASKTRACKER_API_TOKEN=<the token>
# optional: keep devices on your home network token-free
# TASKTRACKER_TRUST_LAN=true
# TASKTRACKER_LAN_CIDR=192.168.1.0/24
```

Scripts then send the token:

```bash
curl -H "Authorization: Bearer $TASKTRACKER_API_TOKEN" "http://localhost:8099/api/tasks?actor=script"
```

The Telegram bot, the LLM parser, recurrence and backups run inside the process and never
go through HTTP, so they are not affected.

## Cloudflare Tunnel and Access

You need a domain on Cloudflare. This guide uses `tasks.example.com` as a placeholder.

### 1. Create the tunnel

1. Zero Trust dashboard: **Networks -> Tunnels -> Create a tunnel**, type **Cloudflared**,
   name it `tasktracker`.
2. On the install screen choose **Docker** and copy the token (the long string after
   `--token`). This is `CF_TUNNEL_TOKEN`.
3. Add a **public hostname**: subdomain `tasks`, domain `example.com`, service **HTTP**
   `tasktracker:8099` (the container name and internal port; cloudflared shares its network).

### 2. Start cloudflared next to TaskTracker

Add the token to `.env` (never commit it):

```
CF_TUNNEL_TOKEN=<paste the token>
```

Then:

```bash
docker compose -f docker-compose.yml -f deploy/cloudflared/docker-compose.cloudflared.yml up -d
docker logs tasktracker-cloudflared   # should show registered connections
```

**Do step 3 before you rely on it.** Until an Access application covers the hostname,
anyone who knows the URL reaches your TaskTracker. To avoid even a short window, create
the Access application first and add the public hostname afterwards.

### 3. Protect the hostname with Cloudflare Access

1. Zero Trust: **Access -> Applications -> Add an application -> Self-hosted**.
2. Application domain: `tasks.example.com`.
3. Policy: **Allow**, include **Emails** -> your address (one-time PIN by email), or an
   identity provider you already use.
4. Save, then note the application's **Audience (AUD) tag** (application -> Overview).

One Access application per hostname is the safest setup. Several hostnames on one
application share a login, but in practice the cookie hand-off between them can fail for
the first one in the list.

### 4. Let TaskTracker verify the Access JWT

Defense in depth: even if something reached the tunnel without passing Access, TaskTracker
would refuse it. Add to `.env` and restart:

```
CF_ACCESS_TEAM_DOMAIN=<your-team>.cloudflareaccess.com
CF_ACCESS_AUD=<the AUD tag from step 3>
```

The team domain is under Zero Trust -> Settings.

### 5. Service token for scripts and the MCP server

Browsers log in interactively. Scripts and the MCP server cannot, so give them a
service token:

1. Zero Trust: **Access -> Service Auth -> Service Tokens -> Create**. Copy the Client ID
   and Client Secret (the secret is shown once).
2. In the Access application, add a second policy: action **Service Auth**, include that
   service token.
3. Clients send both headers, `CF-Access-Client-Id` and `CF-Access-Client-Secret`.
   Without them Cloudflare answers with a `302` to its login page.

For the MCP server, set `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` and
`TASKTRACKER_REMOTE_URL=https://tasks.example.com` (see the README).

## Secrets checklist

Keep these in a password manager, never in the repository:

- `CF_TUNNEL_TOKEN`
- `TASKTRACKER_API_TOKEN`
- the Access service token's Client ID and Client Secret
- `TASKTRACKER_TELEGRAM_TOKEN`
