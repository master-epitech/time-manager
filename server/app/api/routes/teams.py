from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_principal, require_codes
from app.core.errors import Conflict, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.common import CamelModel
from app.schemas.organisation import TeamListOut, TeamOut

router = APIRouter(prefix="/teams")

TEAM_SELECT = """
SELECT t.id, t.department_id, t.code, t.name, t.is_active,
       (SELECT count(*) FROM user_assignment ua
        WHERE ua.team_id = t.id AND ua.end_date IS NULL AND ua.is_deleted = FALSE) AS members_count,
       m.id AS manager_id, m.first_name AS manager_first_name, m.last_name AS manager_last_name,
       m.email AS manager_email, m.matricule AS manager_matricule,
       m.status AS manager_status, m.is_active AS manager_is_active
FROM team t
LEFT JOIN LATERAL (
    SELECT u.id, u.first_name, u.last_name, u.email, u.matricule, u.status, u.is_active
    FROM team_manager tm
    JOIN "user" u ON u.id = tm.user_id AND u.is_deleted = FALSE
    WHERE tm.team_id = t.id AND tm.end_date IS NULL AND tm.is_deleted = FALSE
    ORDER BY tm.start_date DESC
    LIMIT 1
) m ON TRUE
WHERE t.is_deleted = FALSE
"""


class TeamIn(CamelModel):
    department_id: UUID
    code: str
    name: str


class TeamUpdateIn(CamelModel):
    department_id: UUID | None = None
    code: str | None = None
    name: str | None = None
    is_active: bool | None = None


class ManagerIn(CamelModel):
    user_id: UUID
    start_date: date | None = None
    end_date: date | None = None
    reason: str | None = None


class ManagersBatchIn(CamelModel):
    team_ids: list[UUID]
    user_id: UUID
    start_date: date | None = None
    end_date: date | None = None
    reason: str | None = None


class MembersIn(CamelModel):
    user_ids: list[UUID]


class BatchUpdatedOut(CamelModel):
    updated: int


def team_row(row: dict) -> dict:
    result = dict(row)
    manager_id = result.pop("manager_id", None)
    if manager_id:
        result["manager"] = {
            "id": manager_id,
            "first_name": result.pop("manager_first_name"),
            "last_name": result.pop("manager_last_name"),
            "email": result.pop("manager_email"),
            "matricule": result.pop("manager_matricule"),
            "status": result.pop("manager_status"),
            "is_active": result.pop("manager_is_active"),
        }
    else:
        for key in (
            "manager_first_name",
            "manager_last_name",
            "manager_email",
            "manager_matricule",
            "manager_status",
            "manager_is_active",
        ):
            result.pop(key, None)
        result["manager"] = None
    return result


def get_team_or_404(db: Session, team_id: str) -> dict:
    row = fetch_one(db, TEAM_SELECT + " AND t.id = :team_id", {"team_id": team_id})
    if row is None:
        raise NotFound("Équipe introuvable")
    return team_row(row)


@router.get("", response_model=TeamListOut)
def list_teams(
    department_id: UUID | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    params = {}
    clause = ""
    if department_id:
        clause = " AND t.department_id = :department_id"
        params["department_id"] = str(department_id)
    rows = fetch_all(db, TEAM_SELECT + clause + " ORDER BY t.code", params)
    return {"data": [team_row(row) for row in rows]}


@router.post("", response_model=TeamOut, status_code=201)
def create_team(
    payload: TeamIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    department = fetch_one(
        db, "SELECT id FROM department WHERE id = :id AND is_deleted = FALSE", {"id": str(payload.department_id)}
    )
    if department is None:
        raise ValidationApiError("Département inconnu", details=[{"field": "departmentId", "message": "inconnu"}])
    try:
        row = fetch_one(
            db,
            """INSERT INTO team (department_id, code, name)
               VALUES (:department_id, :code, :name) RETURNING id""",
            {"department_id": str(payload.department_id), "code": payload.code, "name": payload.name},
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce code d'équipe existe déjà") from exc
    commit(db)
    return get_team_or_404(db, str(row["id"]))


@router.patch("/{team_id}", response_model=TeamOut)
def update_team(
    team_id: UUID,
    payload: TeamUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    get_team_or_404(db, str(team_id))
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "department_id" in fields:
        fields["department_id"] = str(fields["department_id"])
    if fields:
        sets = [f"{name} = :{name}" for name in fields]
        params = dict(fields)
        params["team_id"] = str(team_id)
        try:
            execute(db, f"UPDATE team SET {', '.join(sets)}, updated_at = now() WHERE id = :team_id", params)
        except IntegrityError as exc:
            db.rollback()
            raise Conflict("Ce code d'équipe existe déjà") from exc
        commit(db)
    return get_team_or_404(db, str(team_id))


@router.delete("/{team_id}", status_code=204)
def delete_team(
    team_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    get_team_or_404(db, str(team_id))
    members = scalar(
        db,
        """SELECT count(*) FROM user_assignment
           WHERE team_id = :id AND end_date IS NULL AND is_deleted = FALSE""",
        {"id": str(team_id)},
    )
    if members:
        raise Conflict("Cette équipe contient encore des membres")
    execute(
        db,
        "UPDATE team SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :id",
        {"id": str(team_id)},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/{team_id}/manager", response_model=TeamOut)
def assign_manager(
    team_id: UUID,
    payload: ManagerIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE", "TEAM_MANAGE")),
):
    get_team_or_404(db, str(team_id))
    _assign_manager(db, str(team_id), payload)
    commit(db)
    return get_team_or_404(db, str(team_id))


def _assign_manager(db: Session, team_id: str, payload: ManagerIn) -> None:
    user = fetch_one(db, 'SELECT id FROM "user" WHERE id = :id AND is_deleted = FALSE', {"id": str(payload.user_id)})
    if user is None:
        raise ValidationApiError("Utilisateur inconnu", details=[{"field": "userId", "message": "inconnu"}])
    start = payload.start_date or date.today()
    execute(
        db,
        """UPDATE team_manager SET end_date = :start_date, updated_at = now()
           WHERE team_id = :team_id AND end_date IS NULL AND is_deleted = FALSE""",
        {"start_date": start, "team_id": team_id},
    )
    execute(
        db,
        """INSERT INTO team_manager (team_id, user_id, start_date, end_date, reason)
           VALUES (:team_id, :user_id, :start_date, :end_date, :reason)""",
        {
            "team_id": team_id,
            "user_id": str(payload.user_id),
            "start_date": start,
            "end_date": payload.end_date,
            "reason": payload.reason,
        },
    )


@router.post("/managers/batch", response_model=BatchUpdatedOut)
def assign_managers_batch(
    payload: ManagersBatchIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE", "TEAM_MANAGE")),
):
    updated = 0
    for team_id in payload.team_ids:
        get_team_or_404(db, str(team_id))
        _assign_manager(
            db,
            str(team_id),
            ManagerIn(
                user_id=payload.user_id,
                start_date=payload.start_date,
                end_date=payload.end_date,
                reason=payload.reason,
            ),
        )
        updated += 1
    commit(db)
    return {"updated": updated}


@router.post("/{team_id}/members", response_model=TeamOut)
def add_members(
    team_id: UUID,
    payload: MembersIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE", "TEAM_MANAGE")),
):
    team = get_team_or_404(db, str(team_id))
    for user_id in payload.user_ids:
        user = fetch_one(db, 'SELECT id, is_active FROM "user" WHERE id = :id AND is_deleted = FALSE', {"id": str(user_id)})
        if user is None:
            raise ValidationApiError(
                "Utilisateur inconnu", details=[{"field": "userIds", "message": str(user_id)}]
            )
        updated = execute(
            db,
            """UPDATE user_assignment
               SET team_id = :team_id, department_id = :department_id, updated_at = now()
               WHERE user_id = :user_id AND is_primary AND end_date IS NULL AND is_deleted = FALSE""",
            {"team_id": str(team_id), "department_id": str(team["department_id"]), "user_id": str(user_id)},
        ).rowcount
        if not updated:
            execute(
                db,
                """INSERT INTO user_assignment
                   (user_id, department_id, team_id, is_primary, start_date)
                   VALUES (:user_id, :department_id, :team_id, TRUE, CURRENT_DATE)""",
                {
                    "user_id": str(user_id),
                    "department_id": str(team["department_id"]),
                    "team_id": str(team_id),
                },
            )
    commit(db)
    return get_team_or_404(db, str(team_id))


@router.delete("/{team_id}/members/{user_id}", status_code=204)
def remove_member(
    team_id: UUID,
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE", "TEAM_MANAGE")),
):
    get_team_or_404(db, str(team_id))
    updated = execute(
        db,
        """UPDATE user_assignment SET team_id = NULL, updated_at = now()
           WHERE team_id = :team_id AND user_id = :user_id
             AND is_primary AND end_date IS NULL AND is_deleted = FALSE""",
        {"team_id": str(team_id), "user_id": str(user_id)},
    ).rowcount
    if not updated:
        raise NotFound("Ce membre n'appartient pas à l'équipe")
    commit(db)
    return Response(status_code=204)
