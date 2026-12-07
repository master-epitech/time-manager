from fastapi import APIRouter, Depends, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_principal, require_codes
from app.core.errors import Conflict, InvalidState, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.common import CamelModel
from app.schemas.users import FeatureListOut, ProfileListOut, ProfileOut

router = APIRouter()

PROFILE_SELECT = """
SELECT p.id, p.code, p.label, p.hierarchy_level, p.is_system,
       (SELECT count(*) FROM profile_feature pf
        WHERE pf.profile_id = p.id AND pf.is_deleted = FALSE) AS features_count
FROM profile p
"""


class ProfileCreateIn(CamelModel):
    code: str
    label: str
    hierarchy_level: int = 5


class ProfileUpdateIn(CamelModel):
    code: str | None = None
    label: str | None = None
    hierarchy_level: int | None = None


class ProfileDuplicateIn(CamelModel):
    code: str
    label: str | None = None


class FeaturesIn(CamelModel):
    features: list[str]


def _get_profile(db: Session, code: str) -> dict:
    row = fetch_one(db, PROFILE_SELECT + " WHERE p.code = :code AND p.is_deleted = FALSE", {"code": code})
    if row is None:
        raise NotFound("Profil introuvable")
    return row


@router.get("/profiles", response_model=ProfileListOut)
def list_profiles(
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    rows = fetch_all(db, PROFILE_SELECT + " WHERE p.is_deleted = FALSE ORDER BY p.hierarchy_level, p.code")
    return {"data": rows}


@router.post("/profiles", response_model=ProfileOut, status_code=201)
def create_profile(
    payload: ProfileCreateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_FEATURES")),
):
    try:
        fetch_one(
            db,
            """INSERT INTO profile (id, code, label, hierarchy_level, is_system)
               VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM profile), :code, :label, :level, FALSE)
               RETURNING id""",
            {"code": payload.code, "label": payload.label, "level": payload.hierarchy_level},
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce code de profil existe déjà") from exc
    commit(db)
    return _get_profile(db, payload.code)


@router.patch("/profiles/{profile_code}", response_model=ProfileOut)
def update_profile(
    profile_code: str,
    payload: ProfileUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_FEATURES")),
):
    profile = _get_profile(db, profile_code)
    if profile["is_system"] and payload.code and payload.code != profile_code:
        raise InvalidState("Un profil système ne peut pas être renommé")
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    if not fields:
        return profile
    sets = [f"{name} = :{name}" for name in fields]
    params = dict(fields)
    params["profile_id"] = profile["id"]
    try:
        execute(db, f"UPDATE profile SET {', '.join(sets)}, updated_at = now() WHERE id = :profile_id", params)
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce code de profil existe déjà") from exc
    commit(db)
    return _get_profile(db, fields.get("code", profile_code))


@router.delete("/profiles/{profile_code}", status_code=204)
def delete_profile(
    profile_code: str,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_FEATURES")),
):
    profile = _get_profile(db, profile_code)
    if profile["is_system"]:
        raise Conflict("Un profil système ne peut pas être supprimé")
    in_use = scalar(
        db,
        """SELECT count(*) FROM user_profile
           WHERE profile_id = :profile_id AND end_date IS NULL AND is_deleted = FALSE""",
        {"profile_id": profile["id"]},
    )
    if in_use:
        raise Conflict("Ce profil est attribué à des comptes actifs")
    execute(
        db,
        "UPDATE profile SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :profile_id",
        {"profile_id": profile["id"]},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/profiles/{profile_code}/duplicate", response_model=ProfileOut, status_code=201)
def duplicate_profile(
    profile_code: str,
    payload: ProfileDuplicateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_FEATURES")),
):
    source = _get_profile(db, profile_code)
    new_id = scalar(db, "SELECT COALESCE(MAX(id), 0) + 1 FROM profile")
    try:
        execute(
            db,
            """INSERT INTO profile (id, code, label, hierarchy_level, is_system)
               VALUES (:id, :code, :label, :level, FALSE)""",
            {
                "id": new_id,
                "code": payload.code,
                "label": payload.label or f"{source['label']} (copie)",
                "level": source["hierarchy_level"],
            },
        )
        execute(
            db,
            """INSERT INTO profile_feature (profile_id, feature_id)
               SELECT :new_id, pf.feature_id FROM profile_feature pf
               WHERE pf.profile_id = :source_id AND pf.is_deleted = FALSE""",
            {"new_id": new_id, "source_id": source["id"]},
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce code de profil existe déjà") from exc
    commit(db)
    return _get_profile(db, payload.code)


@router.get("/profiles/{profile_code}/features", response_model=FeatureListOut)
def get_profile_features(
    profile_code: str,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    profile = _get_profile(db, profile_code)
    rows = fetch_all(
        db,
        """SELECT f.code, f.label, f.scope, f.module
           FROM profile_feature pf
           JOIN feature f ON f.id = pf.feature_id AND f.is_deleted = FALSE
           WHERE pf.profile_id = :profile_id AND pf.is_deleted = FALSE
           ORDER BY f.code""",
        {"profile_id": profile["id"]},
    )
    return {"data": rows}


@router.put("/profiles/{profile_code}/features", response_model=FeatureListOut)
def set_profile_features(
    profile_code: str,
    payload: FeaturesIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_FEATURES")),
):
    profile = _get_profile(db, profile_code)
    codes = sorted(set(payload.features))
    if codes:
        found = fetch_all(
            db,
            "SELECT code FROM feature WHERE code = ANY(:codes) AND is_deleted = FALSE",
            {"codes": codes},
        )
        known = {row["code"] for row in found}
        unknown = [code for code in codes if code not in known]
        if unknown:
            raise ValidationApiError(
                "Features inconnues",
                details=[{"field": "features", "message": f"inconnues : {', '.join(unknown)}"}],
            )
    execute(db, "DELETE FROM profile_feature WHERE profile_id = :profile_id", {"profile_id": profile["id"]})
    if codes:
        execute(
            db,
            """INSERT INTO profile_feature (profile_id, feature_id)
               SELECT :profile_id, f.id FROM feature f WHERE f.code = ANY(:codes)""",
            {"profile_id": profile["id"], "codes": codes},
        )
    commit(db)
    rows = fetch_all(
        db,
        """SELECT f.code, f.label, f.scope, f.module
           FROM profile_feature pf
           JOIN feature f ON f.id = pf.feature_id AND f.is_deleted = FALSE
           WHERE pf.profile_id = :profile_id AND pf.is_deleted = FALSE
           ORDER BY f.code""",
        {"profile_id": profile["id"]},
    )
    return {"data": rows}


@router.get("/features", response_model=FeatureListOut)
def list_features(
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    rows = fetch_all(
        db,
        "SELECT code, label, scope, module FROM feature WHERE is_deleted = FALSE ORDER BY code",
    )
    return {"data": rows}
