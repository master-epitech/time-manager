from dataclasses import dataclass

import httpx
import jwt

from app.core.config import settings
from app.core.errors import Forbidden, ValidationApiError

FAKE_PREFIX = "fake:"


@dataclass
class MicrosoftIdentity:
    oid: str
    tenant_id: str
    email: str | None
    display_name: str | None


def public_config() -> dict:
    tenant = settings.ms_tenant_id or "common"
    return {
        "clientId": settings.ms_client_id,
        "tenantId": tenant,
        "redirectUri": settings.ms_redirect_uri,
        "scopes": settings.ms_scope_list,
        "emailDomain": None,
        "authorizationEndpoint": (
            f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize"
        ),
    }


def _exchange_code_real(code: str, redirect_uri: str, code_verifier: str | None) -> dict:
    tenant = settings.ms_tenant_id or "common"
    url = f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
    data = {
        "client_id": settings.ms_client_id,
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri or settings.ms_redirect_uri,
        "scope": " ".join(settings.ms_scope_list),
    }
    if code_verifier:
        data["code_verifier"] = code_verifier
    if settings.ms_client_secret:
        data["client_secret"] = settings.ms_client_secret
    response = httpx.post(url, data=data, timeout=15)
    if response.status_code >= 400:
        raise Forbidden("Échange du code Microsoft refusé", code="AUTH_MICROSOFT_EXCHANGE_FAILED")
    return response.json()


def _validate_id_token_real(id_token: str) -> dict:
    tenant = settings.ms_tenant_id or "common"
    jwks_url = f"https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys"
    signing_key = jwt.PyJWKClient(jwks_url).get_signing_key_from_jwt(id_token)
    claims = jwt.decode(
        id_token,
        signing_key.key,
        algorithms=["RS256"],
        audience=settings.ms_client_id,
        options={"require": ["exp", "iat", "aud", "iss", "oid"]},
    )
    tid = claims.get("tid", "")
    if tenant != "common" and tid and tid != tenant:
        raise Forbidden("Tenant Microsoft inattendu", code="AUTH_MICROSOFT_TENANT_MISMATCH")
    issuer = claims.get("iss", "")
    if not issuer.startswith("https://login.microsoftonline.com/") or not issuer.endswith("/v2.0"):
        raise Forbidden("Émetteur Microsoft invalide", code="AUTH_MICROSOFT_INVALID_ISSUER")
    return claims


def identity_from_code(code: str, redirect_uri: str = "", code_verifier: str | None = None) -> MicrosoftIdentity:
    """Échange un code d'autorisation contre une identité Microsoft validée."""
    if not code:
        raise ValidationApiError("Le code d'autorisation est requis")

    if settings.ms_auth_mode == "fake":
        if not code.startswith(FAKE_PREFIX):
            raise ValidationApiError(
                "Mode Microsoft factice : le code doit commencer par 'fake:'",
                details=[{"field": "code", "message": f"format attendu {FAKE_PREFIX}<oid>"}],
            )
        oid = code
        return MicrosoftIdentity(oid=oid, tenant_id="fake", email=None, display_name=None)

    tokens = _exchange_code_real(code, redirect_uri, code_verifier)
    id_token = tokens.get("id_token")
    if not id_token:
        raise Forbidden("Aucun id_token retourné par Microsoft", code="AUTH_MICROSOFT_NO_ID_TOKEN")
    claims = _validate_id_token_real(id_token)
    return MicrosoftIdentity(
        oid=claims["oid"],
        tenant_id=claims.get("tid", ""),
        email=claims.get("preferred_username") or claims.get("email"),
        display_name=claims.get("name"),
    )
