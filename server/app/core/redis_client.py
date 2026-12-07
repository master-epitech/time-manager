import hashlib
import secrets

import redis

from app.core.config import settings

# Client remplaçable dans les tests par fakeredis.
_client: redis.Redis | None = None


class RefreshTokenError(Exception):
    """Refresh token absent, inconnu ou déjà consommé."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def get_redis() -> redis.Redis:
    global _client
    if _client is None:
        _client = redis.Redis.from_url(settings.redis_url, decode_responses=True)
    return _client


def set_redis(client: redis.Redis) -> None:
    global _client
    _client = client


def ping() -> bool:
    return bool(get_redis().ping())


# ---------------------------------------------------------------- sessions

def _session_key(sid: str) -> str:
    return f"sess:{sid}"


def _user_sessions_key(user_id: str) -> str:
    return f"sessions:{user_id}"


def _refresh_key(token_hash: str) -> str:
    return f"refresh:{token_hash}"


def _used_refresh_key(token_hash: str) -> str:
    return f"refresh:used:{token_hash}"


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(sid: str, user_id: str, active_profile_id: int) -> str:
    """Crée la session et son refresh token. Retourne le refresh token en clair.

    Seul le hash du refresh token est stocké : une fuite de Redis ne permet pas
    de rejouer les tokens.
    """
    ttl = settings.refresh_token_ttl_seconds
    refresh_token = secrets.token_urlsafe(48)
    refresh_hash = _hash_token(refresh_token)

    pipe = get_redis().pipeline()
    pipe.hset(
        _session_key(sid),
        mapping={
            "user_id": str(user_id),
            "active_profile_id": str(active_profile_id),
            "refresh_hash": refresh_hash,
        },
    )
    pipe.expire(_session_key(sid), ttl)
    pipe.sadd(_user_sessions_key(user_id), sid)
    pipe.expire(_user_sessions_key(user_id), ttl)
    pipe.set(_refresh_key(refresh_hash), sid, ex=ttl)
    pipe.execute()
    return refresh_token


def get_session(sid: str) -> dict | None:
    data = get_redis().hgetall(_session_key(sid))
    return data or None


def set_active_profile(sid: str, profile_id: int) -> None:
    get_redis().hset(_session_key(sid), "active_profile_id", str(profile_id))


def rotate_refresh_token(presented: str) -> tuple[str, str]:
    """Consomme un refresh token et en émet un nouveau.

    Retourne (sid, nouveau_refresh_token). Lève RefreshTokenError si le token
    est inconnu, expiré, ou s'il a déjà été consommé (rejeu).
    """
    if not presented:
        raise RefreshTokenError("INVALID_REFRESH_TOKEN")

    r = get_redis()
    token_hash = _hash_token(presented)
    sid = r.get(_refresh_key(token_hash))
    if not sid:
        if r.exists(_used_refresh_key(token_hash)):
            raise RefreshTokenError("REFRESH_TOKEN_REUSED")
        raise RefreshTokenError("INVALID_REFRESH_TOKEN")

    session = get_session(sid)
    if not session:
        r.delete(_refresh_key(token_hash))
        raise RefreshTokenError("INVALID_REFRESH_TOKEN")

    # Le nouveau token ne doit pas dépasser la durée de vie absolue de la session.
    remaining = r.ttl(_session_key(sid))
    if remaining is None or remaining <= 0:
        remaining = settings.refresh_token_ttl_seconds

    new_token = secrets.token_urlsafe(48)
    new_hash = _hash_token(new_token)
    pipe = r.pipeline()
    pipe.delete(_refresh_key(token_hash))
    pipe.set(_used_refresh_key(token_hash), sid, ex=60)
    pipe.set(_refresh_key(new_hash), sid, ex=remaining)
    pipe.hset(_session_key(sid), "refresh_hash", new_hash)
    pipe.execute()
    return sid, new_token


def revoke_session(sid: str, user_id: str) -> None:
    session = get_session(sid)
    pipe = get_redis().pipeline()
    if session and session.get("refresh_hash"):
        pipe.delete(_refresh_key(session["refresh_hash"]))
    pipe.delete(_session_key(sid))
    pipe.srem(_user_sessions_key(user_id), sid)
    pipe.execute()


def revoke_user_sessions(user_id: str, keep_sid: str | None = None) -> int:
    r = get_redis()
    revoked = 0
    for sid in r.smembers(_user_sessions_key(user_id)):
        if keep_sid and sid == keep_sid:
            continue
        session = get_session(sid)
        if session and session.get("refresh_hash"):
            r.delete(_refresh_key(session["refresh_hash"]))
        r.delete(_session_key(sid))
        r.srem(_user_sessions_key(user_id), sid)
        revoked += 1
    return revoked


# ---------------------------------------------------------------- rate limit

def rate_limit_hit(key: str, limit: int, window_seconds: int) -> bool:
    """Incrémente un compteur. Retourne True si la limite est dépassée."""
    r = get_redis()
    current = r.incr(key)
    if current == 1:
        r.expire(key, window_seconds)
    return current > limit


def retry_after(key: str) -> int:
    ttl = get_redis().ttl(key)
    return max(int(ttl), 0)
