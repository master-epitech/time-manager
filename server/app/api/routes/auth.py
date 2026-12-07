
from fastapi import APIRouter, Depends, Request, Response
from pydantic import EmailStr
from sqlalchemy.orm import Session

from app.api.deps import (
    ORG_SELECT,
    USER_OUT_SELECT,
    Principal,
    get_principal,
    load_features,
    load_profiles,
)
from app.core import ms_auth, redis_client
from app.core.config import settings
from app.core.errors import (
    Forbidden,
    RateLimited,
    ServiceUnavailable,
    Unauthenticated,
    ValidationApiError,
)
from app.core.security import (
    create_access_token,
    hash_password,
    new_session_id,
    password_needs_rehash,
    verify_password,
)
from app.db.session import commit, execute, fetch_one, get_db
from app.schemas.common import CamelModel
from app.schemas.organisation import AuthContextOut, LoginOut, MicrosoftConfigOut

router = APIRouter(prefix="/auth")


class LoginIn(CamelModel):
    email: EmailStr
    password: str


class ActiveProfileIn(CamelModel):
    profile_code: str


class ChangePasswordIn(CamelModel):
    current_password: str
    new_password: str


class MicrosoftLoginIn(CamelModel):
    code: str
    redirect_uri: str | None = None
    state: str | None = None
    code_verifier: str | None = None


class RefreshIn(CamelModel):
    refresh_token: str


def _context(principal: Principal, active_profile: dict | None = None, features: list[dict] | None = None) -> dict:
    return {
        "user": principal.user,
        "organisation": principal.organisation,
        "profiles": principal.profiles,
        "active_profile": (active_profile or principal.active_profile)["profile"],
        "features": features if features is not None else principal.feature_rows,
    }


def _rate_limit(request: Request, email: str) -> None:
    ip = request.client.host if request.client else "unknown"
    try:
        ip_key = f"rl:login:ip:{ip}"
        if redis_client.rate_limit_hit(ip_key, settings.login_rate_limit_ip, settings.login_rate_window_seconds):
            raise RateLimited(
                "Trop de tentatives de connexion",
                headers={"Retry-After": str(redis_client.retry_after(ip_key))},
            )
        email_key = f"rl:login:email:{email.lower()}"
        if redis_client.rate_limit_hit(
            email_key, settings.login_rate_limit_email, settings.login_rate_window_seconds
        ):
            raise RateLimited(
                "Trop de tentatives pour ce compte",
                headers={"Retry-After": str(redis_client.retry_after(email_key))},
            )
    except RateLimited:
        raise
    except Exception as exc:
        raise ServiceUnavailable("Service d'authentification indisponible") from exc


def _issue_session(db: Session, user: dict, profiles: list[dict]) -> LoginOut:
    if not profiles:
        raise Forbidden("Aucun profil actif pour ce compte", code="NO_ACTIVE_PROFILE")
    active = profiles[0]
    sid = new_session_id()
    refresh_token = redis_client.create_session(sid, str(user["id"]), active["profile"]["id"])
    token, _expires_at = create_access_token(str(user["id"]), sid)
    execute(
        db,
        'UPDATE "user" SET last_login_at = now(), updated_at = now() WHERE id = :user_id',
        {"user_id": user["id"]},
    )
    commit(db)
    return LoginOut(
        access_token=token,
        refresh_token=refresh_token,
        expires_in=settings.access_token_ttl_seconds,
    )


@router.post("/login", response_model=LoginOut)
def login(payload: LoginIn, request: Request, db: Session = Depends(get_db)):
    _rate_limit(request, payload.email)

    user = fetch_one(
        db,
        USER_OUT_SELECT + " WHERE lower(u.email) = lower(:email) AND u.is_deleted = FALSE",
        {"email": payload.email},
    )
    if not user or not user["is_active"] or user["status"] != "ACTIF":
        raise Unauthenticated("Identifiants invalides", code="INVALID_CREDENTIALS")

    password_hash = fetch_one(db, 'SELECT password_hash FROM "user" WHERE id = :id', {"id": user["id"]})
    stored_hash = password_hash["password_hash"] if password_hash else None
    if not verify_password(stored_hash, payload.password):
        raise Unauthenticated("Identifiants invalides", code="INVALID_CREDENTIALS")

    if stored_hash and password_needs_rehash(stored_hash):
        execute(
            db,
            'UPDATE "user" SET password_hash = :hash WHERE id = :id',
            {"hash": hash_password(payload.password), "id": user["id"]},
        )

    profiles = load_profiles(db, str(user["id"]))
    return _issue_session(db, user, profiles)


@router.post("/logout", status_code=204)
def logout(principal: Principal = Depends(get_principal)):
    redis_client.revoke_session(principal.session_id, principal.user_id)
    return Response(status_code=204)


@router.post("/refresh", response_model=LoginOut)
def refresh(payload: RefreshIn, db: Session = Depends(get_db)):
    """Consomme un refresh token et émet un nouveau couple access/refresh.

    Rotation à usage unique : l'ancien refresh token ne peut plus servir, et un
    rejeu est signalé par `REFRESH_TOKEN_REUSED`.
    """
    try:
        sid, new_refresh_token = redis_client.rotate_refresh_token(payload.refresh_token)
    except redis_client.RefreshTokenError as exc:
        raise Unauthenticated("Refresh token invalide ou déjà utilisé", code=exc.code) from exc

    session = redis_client.get_session(sid)
    if not session:
        raise Unauthenticated("Session expirée", code="SESSION_EXPIRED")

    user_id = session["user_id"]
    user = fetch_one(
        db,
        USER_OUT_SELECT + " WHERE u.id = :user_id AND u.is_deleted = FALSE",
        {"user_id": user_id},
    )
    if not user or not user["is_active"] or user["status"] != "ACTIF":
        redis_client.revoke_session(sid, user_id)
        raise Unauthenticated("Compte inactif")

    profiles = load_profiles(db, user_id)
    if not profiles:
        redis_client.revoke_session(sid, user_id)
        raise Forbidden("Aucun profil actif pour ce compte", code="NO_ACTIVE_PROFILE")

    active_id = int(session.get("active_profile_id") or 0)
    if not any(item["profile"]["id"] == active_id for item in profiles):
        redis_client.set_active_profile(sid, profiles[0]["profile"]["id"])

    token, _expires_at = create_access_token(user_id, sid)
    return LoginOut(
        access_token=token,
        refresh_token=new_refresh_token,
        expires_in=settings.access_token_ttl_seconds,
    )


@router.get("/me", response_model=AuthContextOut)
def me(principal: Principal = Depends(get_principal)):
    return _context(principal)


@router.post("/active-profile", response_model=AuthContextOut)
def change_active_profile(
    payload: ActiveProfileIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    requested = next(
        (item for item in principal.profiles if item["profile"]["code"] == payload.profile_code),
        None,
    )
    if requested is None:
        raise Forbidden("Profil non attribué à ce compte")
    redis_client.set_active_profile(principal.session_id, requested["profile"]["id"])
    features = load_features(db, requested["profile"]["id"])
    return _context(principal, active_profile=requested, features=features)


@router.post("/change-password", status_code=204)
def change_password(
    payload: ChangePasswordIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    if len(payload.new_password) < 8:
        raise ValidationApiError(
            "Requête invalide",
            details=[{"field": "newPassword", "message": "8 caractères minimum"}],
        )
    row = fetch_one(db, 'SELECT password_hash FROM "user" WHERE id = :id', {"id": principal.user_id})
    if not verify_password(row["password_hash"] if row else None, payload.current_password):
        raise Unauthenticated("Mot de passe actuel incorrect", code="INVALID_CREDENTIALS")
    execute(
        db,
        'UPDATE "user" SET password_hash = :hash, must_change_password = FALSE, updated_at = now() WHERE id = :id',
        {"hash": hash_password(payload.new_password), "id": principal.user_id},
    )
    commit(db)
    redis_client.revoke_user_sessions(principal.user_id, keep_sid=principal.session_id)
    return Response(status_code=204)


@router.get("/microsoft/config", response_model=MicrosoftConfigOut)
def microsoft_config(db: Session = Depends(get_db)):
    organisation = fetch_one(db, ORG_SELECT) or {}
    config = ms_auth.public_config()
    config["emailDomain"] = organisation.get("email_domain")
    return config


@router.post("/microsoft", response_model=LoginOut)
def microsoft_login(payload: MicrosoftLoginIn, db: Session = Depends(get_db)):
    identity = ms_auth.identity_from_code(payload.code, payload.redirect_uri or "", payload.code_verifier)
    user = fetch_one(
        db,
        USER_OUT_SELECT + " WHERE u.microsoft_oid = :oid AND u.is_deleted = FALSE",
        {"oid": identity.oid},
    )
    if user is None:
        raise Forbidden(
            "Aucun compte Time Manager lié à ce compte Microsoft",
            code="AUTH_MICROSOFT_NOT_LINKED",
        )
    if not user["is_active"] or user["status"] != "ACTIF":
        raise Unauthenticated("Compte inactif")

    execute(
        db,
        """UPDATE "user"
           SET invitation_status = 'ACCEPTED',
               last_login_at = now(),
               updated_at = now()
           WHERE id = :id""",
        {"id": user["id"]},
    )
    profiles = load_profiles(db, str(user["id"]))
    return _issue_session(db, user, profiles)


@router.post("/microsoft/link", status_code=204)
def microsoft_link(
    payload: MicrosoftLoginIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    identity = ms_auth.identity_from_code(payload.code, payload.redirect_uri or "", payload.code_verifier)
    existing = fetch_one(
        db,
        'SELECT id FROM "user" WHERE microsoft_oid = :oid AND id <> :user_id',
        {"oid": identity.oid, "user_id": principal.user_id},
    )
    if existing:
        raise Forbidden("Ce compte Microsoft est déjà lié", code="CONFLICT")
    execute(
        db,
        """UPDATE "user"
           SET microsoft_oid = :oid,
               auth_provider = CASE WHEN password_hash IS NOT NULL THEN 'BOTH' ELSE 'MICROSOFT' END,
               invitation_status = 'ACCEPTED',
               invited_at = COALESCE(invited_at, now()),
               updated_at = now()
           WHERE id = :user_id""",
        {"oid": identity.oid, "user_id": principal.user_id},
    )
    commit(db)
    return Response(status_code=204)
