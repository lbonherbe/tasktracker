"""API authentication for TaskTracker.

Guards every ``/api*`` path with a layered check (see
``docs/REMOTE-ACCESS.md``):

1. Cloudflare Access JWT (``Cf-Access-Jwt-Assertion``), verified against the
   team's public certs + AUD tag. This is the remote path through the tunnel.
2. Bearer token (``Authorization: Bearer <token>`` or ``X-API-Token``) for the
   MCP server, scripts and curl.
3. If ``REQUIRE_AUTH`` is off (the default), everything is allowed, which suits a
   trusted home network.
4. If ``REQUIRE_AUTH`` is on, an optional trusted-LAN allowance (off by default).

The resolved actor is stashed on ``request.state.actor`` so the activity log
can record who changed what. The
in-process Telegram bot, LLM parser, recurrence and backup never hit HTTP, so
they are unaffected by this layer.
"""

import hmac
import ipaddress
import logging
from functools import lru_cache

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

import config

logger = logging.getLogger(__name__)


def _header_actor(request) -> str | None:
    """Optional caller-supplied actor hint (?actor= or X-Actor)."""
    a = request.query_params.get("actor") or request.headers.get("x-actor")
    return a.strip()[:40] if a else None


def _client_ip(request) -> str:
    """Real client IP. Trust X-Forwarded-For only from the configured proxy peer."""
    peer = request.client.host if request.client else ""
    if config.TRUSTED_PROXY and peer == config.TRUSTED_PROXY:
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            return xff.split(",")[0].strip()
    return peer


def _is_trusted_lan(ip: str) -> bool:
    """Membership in the local subnet. Loopback is never trusted (that is the
    cloudflared origin / reverse proxy, i.e. potentially remote traffic)."""
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    if addr.is_loopback:
        return False
    try:
        return addr in ipaddress.ip_network(config.LAN_CIDR, strict=False)
    except ValueError:
        return False


@lru_cache(maxsize=1)
def _jwk_client():
    import jwt  # lazy: only needed when CF Access is configured

    url = f"https://{config.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs"
    return jwt.PyJWKClient(url)


def _verify_cf_access(token: str) -> str | None:
    """Return the authenticated identity (email) if the CF Access JWT is valid."""
    if not (config.CF_ACCESS_TEAM_DOMAIN and config.CF_ACCESS_AUD):
        return None
    try:
        import jwt

        signing_key = _jwk_client().get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=config.CF_ACCESS_AUD,
            issuer=f"https://{config.CF_ACCESS_TEAM_DOMAIN}",
        )
        return claims.get("email") or claims.get("common_name") or "cf-user"
    except Exception as e:  # invalid/expired token, key miss, network error
        logger.warning("CF Access JWT verification failed: %s", e)
        return None


def _valid_token(request) -> bool:
    if not config.API_TOKEN:
        return False
    auth = request.headers.get("authorization", "")
    presented = auth[7:].strip() if auth[:7].lower() == "bearer " else ""
    if not presented:
        presented = request.headers.get("x-api-token", "").strip()
    if not presented:
        return False
    return hmac.compare_digest(presented, config.API_TOKEN)


def authenticate(request) -> tuple[bool, str]:
    """Return (allowed, actor)."""
    # 1. Cloudflare Access (remote path). Header preferred, cookie as fallback.
    cf_jwt = request.headers.get("cf-access-jwt-assertion") or request.cookies.get("CF_Authorization")
    if cf_jwt:
        who = _verify_cf_access(cf_jwt)
        if who:
            return True, f"cf:{who}"

    # 2. Bearer / X-API-Token
    if _valid_token(request):
        return True, _header_actor(request) or "device"

    private = _is_trusted_lan(_client_ip(request))

    # 3. Auth not required -> allow
    if not config.REQUIRE_AUTH:
        return True, _header_actor(request) or ("lan" if private else "anon")

    # 4. Optional trusted-LAN allowance
    if config.TRUST_LAN and private:
        return True, _header_actor(request) or "lan"

    return False, "denied"


def _is_protected(path: str) -> bool:
    return path.startswith("/api")


class AuthMiddleware(BaseHTTPMiddleware):
    """Enforce auth on /api*; leave the static app shell public."""

    async def dispatch(self, request, call_next):
        if not _is_protected(request.url.path):
            request.state.actor = _header_actor(request) or "system"
            response = await call_next(request)
            # Shell/static assets: force revalidation so UI updates are never served
            # stale from the browser HTTP cache (StaticFiles still answers conditional
            # GETs with 304 when unchanged, so this stays cheap).
            response.headers["Cache-Control"] = "no-cache"
            return response

        allowed, actor = authenticate(request)
        if not allowed:
            return JSONResponse(
                {"detail": "Unauthorized. Provide a valid API token or reach TaskTracker "
                           "through the authenticated Cloudflare tunnel."},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )
        request.state.actor = actor
        return await call_next(request)
