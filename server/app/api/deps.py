from dataclasses import dataclass
from enum import Enum

from fastapi import Depends, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core import redis_client
from app.core.errors import Forbidden, InvalidToken, SessionExpired, Unauthenticated
from app.core.security import decode_access_token
from app.db.session import fetch_all, fetch_one, get_db

bearer_scheme = HTTPBearer(auto_error=False)


class Scope(str, Enum):
    SELF = "SELF"
    TEAM = "TEAM"
    DEPARTMENT = "DEPARTMENT"
    ALL = "ALL"


# Codes de feature réels du seed, par famille et par périmètre.
SCOPE_CODES: dict[str, dict[str, str]] = {
    "POINTAGE_READ": {
        "SELF": "POINTAGE_READ_OWN",
        "TEAM": "POINTAGE_READ_TEAM",
        "DEPARTMENT": "POINTAGE_READ_DEPT",
        "ALL": "POINTAGE_READ_ALL",
    },
    "POINTAGE_VALIDATE": {
        "TEAM": "POINTAGE_VALIDATE_TEAM",
        "ALL": "POINTAGE_VALIDATE_ALL",
    },
    "POINTAGE_CORRECT": {
        "TEAM": "POINTAGE_CORRECT_TEAM",
        "ALL": "POINTAGE_CORRECT_ALL",
    },
    "POINTAGE_EXPORT": {
        "TEAM": "POINTAGE_EXPORT_TEAM",
        "DEPARTMENT": "POINTAGE_EXPORT_DEPT",
        "ALL": "POINTAGE_EXPORT_ALL",
    },
    "ABSENCE_READ": {
        "SELF": "ABSENCE_READ_OWN",
        "TEAM": "ABSENCE_READ_TEAM",
        "DEPARTMENT": "ABSENCE_READ_DEPT",
        "ALL": "ABSENCE_READ_ALL",
    },
    "ABSENCE_APPROVE": {
        "TEAM": "ABSENCE_APPROVE_TEAM",
        "DEPARTMENT": "ABSENCE_APPROVE_DEPT",
        "ALL": "ABSENCE_APPROVE_ALL",
    },
    "ANOMALY_MANAGE": {
        "TEAM": "ANOMALY_MANAGE_TEAM",
        "DEPARTMENT": "ANOMALY_MANAGE_DEPT",
        "ALL": "ANOMALY_MANAGE_ALL",
    },
    "TELEWORK_VALIDATE": {
        "TEAM": "TELEWORK_VALIDATE_TEAM",
        "DEPARTMENT": "TELEWORK_VALIDATE_DEPT",
        "ALL": "TELEWORK_VALIDATE_ALL",
    },
    "KPI_READ": {
        "SELF": "KPI_READ_SELF",
        "TEAM": "KPI_READ_TEAM",
        "DEPARTMENT": "KPI_READ_DEPT",
        "ALL": "KPI_READ_ALL",
    },
}


USER_OUT_SELECT = """
SELECT u.id, u.first_name, u.last_name, u.email, u.matricule, u.status, u.is_active,
       u.phone, u.contract_type, u.hire_date, u.departure_date,
       u.anonymized_at, (u.anonymized_at IS NOT NULL) AS is_anonymized,
       ua.job_title, ua.department_id, d.name AS department_name,
       ua.team_id, t.name AS team_name,
       COALESCE((
           SELECT array_agg(p.code ORDER BY p.code)
           FROM user_profile up
           JOIN profile p ON p.id = up.profile_id AND p.is_deleted = FALSE
           WHERE up.user_id = u.id AND up.end_date IS NULL
             AND up.is_active AND up.is_deleted = FALSE
       ), '{}') AS profile_codes,
       u.auth_provider, u.invitation_status
FROM "user" u
LEFT JOIN LATERAL (
    SELECT a.job_title, a.department_id, a.team_id
    FROM user_assignment a
    WHERE a.user_id = u.id AND a.is_primary AND a.end_date IS NULL AND a.is_deleted = FALSE
    ORDER BY a.start_date DESC
    LIMIT 1
) ua ON TRUE
LEFT JOIN department d ON d.id = ua.department_id
LEFT JOIN team t ON t.id = ua.team_id
"""

ORG_SELECT = """
SELECT id, code, name, country, country_code, region_code, timezone,
       matricule_prefix, email_domain, microsoft_tenant_id, is_active
FROM organisation
WHERE is_deleted = FALSE
ORDER BY created_at
LIMIT 1
"""

PROFILES_SELECT = """
SELECT up.id, up.profile_id, up.start_date, up.end_date, up.reason,
       up.order_priority, up.is_active,
       p.code, p.label, p.hierarchy_level, p.is_system,
       (SELECT count(*) FROM profile_feature pf
        WHERE pf.profile_id = p.id AND pf.is_deleted = FALSE) AS features_count
FROM user_profile up
JOIN profile p ON p.id = up.profile_id AND p.is_deleted = FALSE
WHERE up.user_id = :user_id AND up.end_date IS NULL
  AND up.is_active AND up.is_deleted = FALSE
ORDER BY up.order_priority, up.start_date
"""

FEATURES_SELECT = """
SELECT f.code, f.label, f.scope, f.module
FROM profile_feature pf
JOIN feature f ON f.id = pf.feature_id AND f.is_deleted = FALSE
WHERE pf.profile_id = :profile_id AND pf.is_deleted = FALSE
ORDER BY f.code
"""


@dataclass
class Principal:
    user_id: str
    session_id: str
    user: dict
    organisation: dict
    profiles: list[dict]
    active_profile: dict
    features: dict[str, str]
    feature_rows: list[dict]

    def has(self, *codes: str) -> bool:
        return any(code in self.features for code in codes)


def _profile_payload(row: dict) -> dict:
    return {
        "id": row["id"],
        "profile": {
            "id": row["profile_id"],
            "code": row["code"],
            "label": row["label"],
            "hierarchy_level": row["hierarchy_level"],
            "is_system": row["is_system"],
            "features_count": row["features_count"],
        },
        "start_date": row["start_date"],
        "end_date": row["end_date"],
        "reason": row["reason"],
        "order_priority": row["order_priority"],
        "is_active": row["is_active"],
    }


def load_profiles(db: Session, user_id: str) -> list[dict]:
    return [_profile_payload(row) for row in fetch_all(db, PROFILES_SELECT, {"user_id": user_id})]


def load_features(db: Session, profile_id: int) -> list[dict]:
    return fetch_all(db, FEATURES_SELECT, {"profile_id": profile_id})


def get_principal(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> Principal:
    if credentials is None or not credentials.credentials:
        raise Unauthenticated("Token d'accès requis")

    claims = decode_access_token(credentials.credentials)
    sid = claims["sid"]

    try:
        session = redis_client.get_session(sid)
    except Exception as exc:  # Redis indisponible : on ferme l'accès
        raise SessionExpired("Session indisponible") from exc

    if not session:
        raise SessionExpired("Session expirée ou révoquée")
    if session.get("user_id") != str(claims["sub"]):
        raise InvalidToken("Session incohérente")

    user = fetch_one(
        db,
        USER_OUT_SELECT + ' WHERE u.id = :user_id AND u.is_deleted = FALSE',
        {"user_id": claims["sub"]},
    )
    if not user or not user["is_active"] or user["status"] != "ACTIF":
        raise Unauthenticated("Compte inactif")

    profiles = load_profiles(db, str(claims["sub"]))
    if not profiles:
        raise Forbidden("Aucun profil actif", code="NO_ACTIVE_PROFILE")

    active_id = int(session.get("active_profile_id") or 0)
    active = next((item for item in profiles if item["profile"]["id"] == active_id), None)
    if active is None:
        active = profiles[0]
        redis_client.set_active_profile(sid, active["profile"]["id"])

    feature_rows = load_features(db, active["profile"]["id"])
    organisation = fetch_one(db, ORG_SELECT) or {}

    return Principal(
        user_id=str(claims["sub"]),
        session_id=sid,
        user=user,
        organisation=organisation,
        profiles=profiles,
        active_profile=active,
        features={row["code"]: row["scope"] for row in feature_rows},
        feature_rows=feature_rows,
    )


def require_codes(*codes: str):
    """Exige au moins un des codes de feature fournis."""

    def dependency(principal: Principal = Depends(get_principal)) -> Principal:
        if not principal.has(*codes):
            raise Forbidden("Feature manquante pour cette action")
        return principal

    return dependency


def family_scope(principal: Principal, family: str) -> Scope | None:
    """Meilleur périmètre détenu par le profil actif pour une famille de features."""
    codes = SCOPE_CODES.get(family, {})
    for scope in (Scope.ALL, Scope.DEPARTMENT, Scope.TEAM, Scope.SELF):
        code = codes.get(scope.value)
        if code and code in principal.features:
            return scope
    return None


def require_scope(family: str):
    """Exige la feature correspondant au périmètre demandé dans `?scope=`."""

    def dependency(
        scope: Scope = Query(..., description="SELF, TEAM, DEPARTMENT ou ALL"),
        principal: Principal = Depends(get_principal),
    ) -> Principal:
        code = SCOPE_CODES.get(family, {}).get(scope.value)
        if not code or code not in principal.features:
            raise Forbidden(f"Périmètre {scope.value} non autorisé")
        return principal

    return dependency


# ------------------------------------------------------- résolution de périmètre

def managed_team_ids(db: Session, user_id: str) -> list[str]:
    rows = fetch_all(
        db,
        """
        SELECT team_id FROM team_manager
        WHERE user_id = :user_id AND end_date IS NULL AND is_deleted = FALSE
        """,
        {"user_id": user_id},
    )
    return [str(row["team_id"]) for row in rows]


def managed_department_ids(db: Session, user_id: str) -> list[str]:
    rows = fetch_all(
        db,
        """
        SELECT department_id FROM department_manager
        WHERE user_id = :user_id AND end_date IS NULL AND is_deleted = FALSE
        """,
        {"user_id": user_id},
    )
    return [str(row["department_id"]) for row in rows]


def scope_user_ids(db: Session, principal: Principal, scope: Scope) -> set[str] | None:
    """Renvoie les utilisateurs visibles, ou None pour 'tout'."""
    if scope == Scope.ALL:
        return None
    if scope == Scope.SELF:
        return {principal.user_id}

    if scope == Scope.TEAM:
        team_ids = managed_team_ids(db, principal.user_id)
        if not team_ids:
            return {principal.user_id}
        rows = fetch_all(
            db,
            """
            SELECT DISTINCT user_id FROM user_assignment
            WHERE team_id = ANY(:team_ids) AND end_date IS NULL AND is_deleted = FALSE
            """,
            {"team_ids": team_ids},
        )
        return {str(row["user_id"]) for row in rows} | {principal.user_id}

    department_ids = managed_department_ids(db, principal.user_id)
    if not department_ids:
        return {principal.user_id}
    rows = fetch_all(
        db,
        """
        SELECT DISTINCT user_id FROM user_assignment
        WHERE department_id = ANY(:department_ids) AND end_date IS NULL AND is_deleted = FALSE
        """,
        {"department_ids": department_ids},
    )
    return {str(row["user_id"]) for row in rows} | {principal.user_id}
