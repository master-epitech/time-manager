import random
import secrets
import string
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from pydantic import EmailStr
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import (
    ORG_SELECT,
    USER_OUT_SELECT,
    Principal,
    load_profiles,
    require_codes,
)
from app.core.errors import Conflict, InvalidState, NotFound, ValidationApiError
from app.core.security import hash_password
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.common import CamelModel, page_meta
from app.schemas.users import UserListOut, UserOut, UserProfileListOut, UserProfileOut

router = APIRouter(prefix="/users")


class UserCreateIn(CamelModel):
    first_name: str
    last_name: str
    email: EmailStr
    profile_code: str | None = None
    department_id: UUID | None = None
    team_id: UUID | None = None
    job_title: str | None = None
    phone: str | None = None
    contract_type: str | None = None
    hire_date: date | None = None
    matricule: str | None = None
    auth_provider: str = "MICROSOFT"
    microsoft_oid: str | None = None
    send_microsoft_invitation: bool = False


class UserUpdateIn(CamelModel):
    first_name: str | None = None
    last_name: str | None = None
    email: EmailStr | None = None
    phone: str | None = None
    job_title: str | None = None
    status: str | None = None
    is_active: bool | None = None


class AssignmentIn(CamelModel):
    department_id: UUID
    team_id: UUID | None = None
    job_title: str | None = None
    is_primary: bool = True
    start_date: date | None = None
    end_date: date | None = None


class ProfileAssignIn(CamelModel):
    profile_code: str
    start_date: date | None = None
    end_date: date | None = None
    reason: str | None = None
    order_priority: int = 1


def _clean_user(row: dict) -> dict:
    row = dict(row)
    row["profile_codes"] = list(row.get("profile_codes") or [])
    row["is_anonymized"] = bool(row.get("is_anonymized") or row.get("anonymized_at"))
    return row


def get_user_or_404(db: Session, user_id: str) -> dict:
    row = fetch_one(
        db,
        USER_OUT_SELECT + " WHERE u.id = :user_id AND u.is_deleted = FALSE",
        {"user_id": user_id},
    )
    if row is None:
        raise NotFound("Compte introuvable")
    return _clean_user(row)


def _random_password() -> str:
    alphabet = string.ascii_letters + string.digits + "!@#$%"
    return "".join(random.choice(alphabet) for _ in range(16))


def _assert_not_anonymized(user: dict) -> None:
    if user.get("is_anonymized") or user.get("anonymized_at") is not None:
        raise InvalidState("Ce compte anonymisé ne peut plus être modifié")


def _anonymized_identifiers(db: Session, user_id: str) -> tuple[str, str]:
    for _ in range(10):
        suffix = secrets.token_hex(4)
        email = f"anonyme-{suffix}@invalid"
        matricule = f"ANON-{suffix.upper()}"
        taken = scalar(
            db,
            'SELECT count(*) FROM "user" WHERE id <> :id AND (lower(email) = lower(:email) OR matricule = :matricule)',
            {"id": user_id, "email": email, "matricule": matricule},
        )
        if not taken:
            return email, matricule
    raise Conflict("Impossible de générer une identité anonyme unique")


@router.get("", response_model=UserListOut)
def list_users(
    q: str | None = None,
    status: str | None = None,
    profile_code: str | None = None,
    department_id: UUID | None = None,
    team_id: UUID | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    where = ["u.is_deleted = FALSE"]
    params: dict = {}
    if q:
        where.append("(u.first_name ILIKE :q OR u.last_name ILIKE :q OR u.email ILIKE :q)")
        params["q"] = f"%{q}%"
    if status:
        where.append("u.status = :status")
        params["status"] = status
    if profile_code:
        where.append(
            """EXISTS (
                SELECT 1 FROM user_profile up
                JOIN profile p ON p.id = up.profile_id
                WHERE up.user_id = u.id AND p.code = :profile_code
                  AND up.end_date IS NULL AND up.is_active AND up.is_deleted = FALSE
            )"""
        )
        params["profile_code"] = profile_code
    if department_id:
        where.append(
            """EXISTS (
                SELECT 1 FROM user_assignment ua
                WHERE ua.user_id = u.id AND ua.department_id = :department_id
                  AND ua.end_date IS NULL AND ua.is_deleted = FALSE
            )"""
        )
        params["department_id"] = str(department_id)
    if team_id:
        where.append(
            """EXISTS (
                SELECT 1 FROM user_assignment ua
                WHERE ua.user_id = u.id AND ua.team_id = :team_id
                  AND ua.end_date IS NULL AND ua.is_deleted = FALSE
            )"""
        )
        params["team_id"] = str(team_id)

    clause = " AND ".join(where)
    total = scalar(db, f"SELECT count(*) FROM ({USER_OUT_SELECT} WHERE {clause}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{USER_OUT_SELECT} WHERE {clause} ORDER BY u.last_name, u.first_name LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [_clean_user(row) for row in rows], "meta": page_meta(page, page_size, total)}


@router.get("/{user_id}", response_model=UserOut)
def get_user(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    return get_user_or_404(db, str(user_id))


@router.post("", response_model=UserOut, status_code=201)
def create_user(
    payload: UserCreateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    organisation = fetch_one(db, ORG_SELECT) or {}
    domain = organisation.get("email_domain")
    if domain and not payload.email.lower().endswith("@" + domain.lower()):
        raise ValidationApiError(
            f"L'email doit appartenir au domaine {domain}",
            details=[{"field": "email", "message": f"domaine attendu : {domain}"}],
        )

    profile_id = None
    if payload.profile_code:
        profile_row = fetch_one(
            db, "SELECT id FROM profile WHERE code = :code AND is_deleted = FALSE", {"code": payload.profile_code}
        )
        if profile_row is None:
            raise ValidationApiError("Profil inconnu", details=[{"field": "profileCode", "message": "inconnu"}])
        profile_id = profile_row["id"]

    department_id = payload.department_id
    if payload.team_id and not department_id:
        team = fetch_one(db, "SELECT department_id FROM team WHERE id = :id", {"id": str(payload.team_id)})
        if team is None:
            raise ValidationApiError("Équipe inconnue", details=[{"field": "teamId", "message": "inconnue"}])
        department_id = team["department_id"]

    matricule = payload.matricule or scalar(
        db,
        "SELECT fn_next_matricule(:prefix)",
        {"prefix": organisation.get("matricule_prefix") or "ORG"},
    )

    password_hash = None
    must_change = False
    if payload.auth_provider != "MICROSOFT":
        password_hash = hash_password(_random_password())
        must_change = True

    try:
        row = fetch_one(
            db,
            """INSERT INTO "user"
               (first_name, last_name, email, phone, password_hash, must_change_password,
                auth_provider, microsoft_oid, invitation_status, invited_at, matricule,
                contract_type, hire_date, status, is_active)
               VALUES
               (:first_name, :last_name, :email, :phone, :password_hash, :must_change,
                :auth_provider, :microsoft_oid, :invitation_status, :invited_at, :matricule,
                :contract_type, :hire_date, 'ACTIF', TRUE)
               RETURNING id""",
            {
                "first_name": payload.first_name,
                "last_name": payload.last_name,
                "email": payload.email,
                "phone": payload.phone,
                "password_hash": password_hash,
                "must_change": must_change,
                "auth_provider": payload.auth_provider,
                "microsoft_oid": payload.microsoft_oid,
                "invitation_status": "PENDING" if payload.send_microsoft_invitation else "NONE",
                "invited_at": None,
                "matricule": matricule,
                "contract_type": payload.contract_type,
                "hire_date": payload.hire_date,
            },
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Email, matricule ou identifiant Microsoft déjà utilisé") from exc

    user_id = str(row["id"])
    if department_id:
        execute(
            db,
            """INSERT INTO user_assignment
               (user_id, department_id, team_id, job_title, is_primary, start_date)
               VALUES (:user_id, :department_id, :team_id, :job_title, TRUE, CURRENT_DATE)""",
            {
                "user_id": user_id,
                "department_id": str(department_id),
                "team_id": str(payload.team_id) if payload.team_id else None,
                "job_title": payload.job_title,
            },
        )
    if profile_id is not None:
        execute(
            db,
            """INSERT INTO user_profile (user_id, profile_id, order_priority, start_date)
               VALUES (:user_id, :profile_id, 1, CURRENT_DATE)""",
            {"user_id": user_id, "profile_id": profile_id},
        )
    commit(db)
    return get_user_or_404(db, user_id)


@router.patch("/{user_id}", response_model=UserOut)
def update_user(
    user_id: UUID,
    payload: UserUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    user = get_user_or_404(db, str(user_id))
    _assert_not_anonymized(user)
    fields = payload.model_dump(exclude_unset=True)
    if "status" in fields and fields["status"] not in ("ACTIF", "SUSPENDU", "SORTI"):
        raise ValidationApiError("Statut invalide", details=[{"field": "status", "message": "invalide"}])

    job_title = fields.pop("job_title", None)
    sets = [f"{name} = :{name}" for name in fields]
    params = {name: value for name, value in fields.items()}
    params["user_id"] = str(user_id)
    if sets:
        try:
            execute(db, f'UPDATE "user" SET {", ".join(sets)}, updated_at = now() WHERE id = :user_id', params)
        except IntegrityError as exc:
            db.rollback()
            raise Conflict("Email déjà utilisé") from exc
    if job_title is not None:
        execute(
            db,
            """UPDATE user_assignment SET job_title = :job_title, updated_at = now()
               WHERE user_id = :user_id AND is_primary AND end_date IS NULL AND is_deleted = FALSE""",
            {"job_title": job_title, "user_id": str(user_id)},
        )
    commit(db)
    return get_user_or_404(db, str(user_id))


@router.post("/{user_id}/activate", status_code=204)
def activate_user(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    row = fetch_one(
        db,
        'SELECT id, anonymized_at FROM "user" WHERE id = :id AND is_deleted = FALSE',
        {"id": str(user_id)},
    )
    if row is None:
        raise NotFound("Compte introuvable")
    if row["anonymized_at"] is not None:
        raise InvalidState("Ce compte anonymisé ne peut plus être réactivé")
    execute(
        db,
        'UPDATE "user" SET is_active = TRUE, status = \'ACTIF\', updated_at = now() WHERE id = :id',
        {"id": str(user_id)},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/{user_id}/deactivate", status_code=204)
def deactivate_user(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    row = fetch_one(
        db,
        'SELECT id, anonymized_at FROM "user" WHERE id = :id AND is_deleted = FALSE',
        {"id": str(user_id)},
    )
    if row is None:
        raise NotFound("Compte introuvable")
    if row["anonymized_at"] is not None:
        raise InvalidState("Ce compte est déjà anonymisé")
    execute(
        db,
        'UPDATE "user" SET is_active = FALSE, status = \'SUSPENDU\', updated_at = now() WHERE id = :id',
        {"id": str(user_id)},
    )
    commit(db)
    from app.core import redis_client

    redis_client.revoke_user_sessions(str(user_id))
    return Response(status_code=204)


@router.post("/{user_id}/anonymize", response_model=UserOut)
def anonymize_user(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    user = fetch_one(
        db,
        """SELECT id, first_name, last_name, email, matricule, is_active, status, anonymized_at
           FROM "user" WHERE id = :id AND is_deleted = FALSE FOR UPDATE""",
        {"id": str(user_id)},
    )
    if user is None:
        raise NotFound("Compte introuvable")
    if user["anonymized_at"] is not None:
        raise InvalidState("Ce compte est déjà anonymisé")
    if user["is_active"] or user["status"] == "ACTIF":
        raise InvalidState("Le compte doit être désactivé avant anonymisation")

    email, matricule = _anonymized_identifiers(db, str(user_id))
    old_identity = [
        value
        for value in (
            user["first_name"],
            user["last_name"],
            user["email"],
            user["matricule"],
            f"{user['first_name']} {user['last_name']}",
            f"{user['last_name']} {user['first_name']}",
        )
        if value
    ]

    # Notifications : celles du compte et celles qui mentionnent encore son identité.
    execute(db, "DELETE FROM notification WHERE user_id = :user_id", {"user_id": str(user_id)})
    for needle in old_identity:
        execute(
            db,
            """DELETE FROM notification
               WHERE position(lower(:needle) IN lower(
                   COALESCE(title, '') || ' ' || COALESCE(message, '') || ' ' || COALESCE(data::text, '')
               )) > 0""",
            {"needle": needle},
        )

    # Textes libres rattachés au compte.
    execute(
        db,
        "UPDATE absence SET reason = NULL, decision_reason = NULL, updated_at = now() WHERE user_id = :user_id",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        "UPDATE clock_event SET validation_note = NULL WHERE user_id = :user_id",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        "UPDATE anomaly SET employee_comment = NULL, detail = NULL WHERE user_id = :user_id",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        """UPDATE correction_request SET reason = NULL, decision_note = NULL, updated_at = now()
           WHERE user_id = :user_id""",
        {"user_id": str(user_id)},
    )

    # Demandes encore en attente : retirées des files de validation.
    execute(
        db,
        """UPDATE telework_plan SET is_deleted = TRUE, deleted_at = now(), updated_at = now()
           WHERE user_id = :user_id AND status = 'EN_ATTENTE' AND is_deleted = FALSE""",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        """UPDATE absence SET is_deleted = TRUE, deleted_at = now(), updated_at = now()
           WHERE user_id = :user_id AND status = 'EN_ATTENTE' AND is_deleted = FALSE""",
        {"user_id": str(user_id)},
    )

    # Profils, affectations et mandats fermés.
    execute(
        db,
        """UPDATE user_profile SET end_date = CURRENT_DATE, is_active = FALSE, reason = NULL,
               updated_at = now()
           WHERE user_id = :user_id AND end_date IS NULL""",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        """UPDATE user_assignment SET end_date = CURRENT_DATE, updated_at = now()
           WHERE user_id = :user_id AND end_date IS NULL""",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        """UPDATE team_manager SET end_date = CURRENT_DATE, reason = NULL, updated_at = now()
           WHERE user_id = :user_id AND end_date IS NULL""",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        """UPDATE department_manager SET end_date = CURRENT_DATE, reason = NULL, updated_at = now()
           WHERE user_id = :user_id AND end_date IS NULL""",
        {"user_id": str(user_id)},
    )
    execute(
        db,
        """UPDATE work_schedule_assignment SET end_date = CURRENT_DATE, updated_at = now()
           WHERE user_id = :user_id AND end_date IS NULL""",
        {"user_id": str(user_id)},
    )

    execute(
        db,
        """UPDATE "user"
           SET first_name = 'Ancien', last_name = 'salarié', email = :email, matricule = :matricule,
               phone = NULL, contract_type = NULL, hire_date = NULL, departure_date = NULL,
               password_hash = NULL, must_change_password = FALSE,
               microsoft_oid = NULL, invitation_status = 'NONE', invited_at = NULL,
               last_login_at = NULL, anonymized_at = now(), updated_at = now()
           WHERE id = :user_id""",
        {"email": email, "matricule": matricule, "user_id": str(user_id)},
    )
    execute(
        db,
        """INSERT INTO audit_log (actor_user_id, action, target_user_id, metadata)
           VALUES (:actor_user_id, 'USER_ANONYMIZED', :target_user_id, '{}'::jsonb)""",
        {"actor_user_id": principal.user_id, "target_user_id": str(user_id)},
    )
    commit(db)

    from app.core import redis_client

    redis_client.revoke_user_sessions(str(user_id))
    return get_user_or_404(db, str(user_id))


@router.post("/{user_id}/assignment", response_model=UserOut, status_code=201)
def assign_user(
    user_id: UUID,
    payload: AssignmentIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS", "ADMIN_ASSIGN_PROFILE")),
):
    user = get_user_or_404(db, str(user_id))
    _assert_not_anonymized(user)
    if payload.team_id:
        team = fetch_one(
            db,
            "SELECT department_id FROM team WHERE id = :id AND is_deleted = FALSE",
            {"id": str(payload.team_id)},
        )
        if team is None:
            raise ValidationApiError("Équipe inconnue")
        if str(team["department_id"]) != str(payload.department_id):
            raise ValidationApiError("L'équipe n'appartient pas à ce département")
    start = payload.start_date or date.today()
    if payload.is_primary:
        execute(
            db,
            """UPDATE user_assignment
               SET end_date = :end_date, updated_at = now()
               WHERE user_id = :user_id AND is_primary AND end_date IS NULL AND is_deleted = FALSE""",
            {"end_date": start, "user_id": str(user_id)},
        )
    execute(
        db,
        """INSERT INTO user_assignment
           (user_id, department_id, team_id, job_title, is_primary, start_date, end_date)
           VALUES (:user_id, :department_id, :team_id, :job_title, :is_primary, :start_date, :end_date)""",
        {
            "user_id": str(user_id),
            "department_id": str(payload.department_id),
            "team_id": str(payload.team_id) if payload.team_id else None,
            "job_title": payload.job_title,
            "is_primary": payload.is_primary,
            "start_date": start,
            "end_date": payload.end_date,
        },
    )
    commit(db)
    return get_user_or_404(db, str(user_id))


@router.get("/{user_id}/profiles", response_model=UserProfileListOut)
def list_user_profiles(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS", "ADMIN_ASSIGN_PROFILE")),
):
    get_user_or_404(db, str(user_id))
    return {"data": load_profiles(db, str(user_id))}


@router.post("/{user_id}/profiles", response_model=UserProfileOut, status_code=201)
def assign_profile(
    user_id: UUID,
    payload: ProfileAssignIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_ASSIGN_PROFILE")),
):
    user = get_user_or_404(db, str(user_id))
    _assert_not_anonymized(user)
    profile = fetch_one(
        db, "SELECT id FROM profile WHERE code = :code AND is_deleted = FALSE", {"code": payload.profile_code}
    )
    if profile is None:
        raise ValidationApiError("Profil inconnu", details=[{"field": "profileCode", "message": "inconnu"}])
    existing = fetch_one(
        db,
        """SELECT id FROM user_profile
           WHERE user_id = :user_id AND profile_id = :profile_id
             AND end_date IS NULL AND is_deleted = FALSE""",
        {"user_id": str(user_id), "profile_id": profile["id"]},
    )
    if existing:
        raise Conflict("Ce profil est déjà actif pour ce compte")
    row = fetch_one(
        db,
        """INSERT INTO user_profile (user_id, profile_id, order_priority, start_date, end_date, reason)
           VALUES (:user_id, :profile_id, :priority, :start_date, :end_date, :reason)
           RETURNING id""",
        {
            "user_id": str(user_id),
            "profile_id": profile["id"],
            "priority": payload.order_priority,
            "start_date": payload.start_date or date.today(),
            "end_date": payload.end_date,
            "reason": payload.reason,
        },
    )
    commit(db)
    assignments = load_profiles(db, str(user_id))
    created = next((item for item in assignments if str(item["id"]) == str(row["id"])), None)
    if created is None:
        raise NotFound("Attribution créée mais introuvable")
    return created


@router.delete("/{user_id}/profiles/{assignment_id}", status_code=204)
def remove_profile(
    user_id: UUID,
    assignment_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_ASSIGN_PROFILE")),
):
    user = get_user_or_404(db, str(user_id))
    _assert_not_anonymized(user)
    row = fetch_one(
        db,
        "SELECT id FROM user_profile WHERE id = :id AND user_id = :user_id AND is_deleted = FALSE",
        {"id": str(assignment_id), "user_id": str(user_id)},
    )
    if row is None:
        raise NotFound("Attribution de profil introuvable")
    remaining = scalar(
        db,
        """SELECT count(*) FROM user_profile
           WHERE user_id = :user_id AND id <> :id AND end_date IS NULL AND is_deleted = FALSE""",
        {"user_id": str(user_id), "id": str(assignment_id)},
    )
    if not remaining:
        raise InvalidState("Impossible de retirer le dernier profil actif")
    execute(
        db,
        "UPDATE user_profile SET end_date = CURRENT_DATE, updated_at = now() WHERE id = :id",
        {"id": str(assignment_id)},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/{user_id}/microsoft-invitation", status_code=204)
def send_microsoft_invitation(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    user = get_user_or_404(db, str(user_id))
    _assert_not_anonymized(user)
    if user["invitation_status"] == "ACCEPTED":
        raise Conflict("Ce compte a déjà accepté son invitation")
    execute(
        db,
        """UPDATE "user" SET invitation_status = 'PENDING', invited_at = now(), updated_at = now()
           WHERE id = :id""",
        {"id": str(user_id)},
    )
    commit(db)
    return Response(status_code=204)
