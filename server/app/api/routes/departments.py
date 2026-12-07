from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_principal, require_codes
from app.core.errors import Conflict, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.common import CamelModel
from app.schemas.organisation import DepartmentListOut, DepartmentOut

router = APIRouter(prefix="/departments")

DEPARTMENT_SELECT = """
SELECT d.id, d.code, d.name, d.is_active,
       (SELECT count(*) FROM team t
        WHERE t.department_id = d.id AND t.is_deleted = FALSE) AS teams_count,
       m.id AS manager_id, m.first_name AS manager_first_name, m.last_name AS manager_last_name,
       m.email AS manager_email, m.matricule AS manager_matricule,
       m.status AS manager_status, m.is_active AS manager_is_active
FROM department d
LEFT JOIN LATERAL (
    SELECT u.id, u.first_name, u.last_name, u.email, u.matricule, u.status, u.is_active
    FROM department_manager dm
    JOIN "user" u ON u.id = dm.user_id AND u.is_deleted = FALSE
    WHERE dm.department_id = d.id AND dm.end_date IS NULL AND dm.is_deleted = FALSE
    ORDER BY dm.start_date DESC
    LIMIT 1
) m ON TRUE
WHERE d.is_deleted = FALSE
"""


class DepartmentIn(CamelModel):
    code: str
    name: str


class DepartmentUpdateIn(CamelModel):
    code: str | None = None
    name: str | None = None
    is_active: bool | None = None


class ManagerIn(CamelModel):
    user_id: UUID
    start_date: date | None = None
    end_date: date | None = None
    reason: str | None = None


def department_row(row: dict) -> dict:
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


def get_department_or_404(db: Session, department_id: str) -> dict:
    row = fetch_one(db, DEPARTMENT_SELECT + " AND d.id = :department_id", {"department_id": department_id})
    if row is None:
        raise NotFound("Département introuvable")
    return department_row(row)


@router.get("", response_model=DepartmentListOut)
def list_departments(
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    rows = fetch_all(db, DEPARTMENT_SELECT + " ORDER BY d.code")
    return {"data": [department_row(row) for row in rows]}


@router.post("", response_model=DepartmentOut, status_code=201)
def create_department(
    payload: DepartmentIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    try:
        row = fetch_one(
            db,
            "INSERT INTO department (code, name) VALUES (:code, :name) RETURNING id",
            {"code": payload.code, "name": payload.name},
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce code de département existe déjà") from exc
    commit(db)
    return get_department_or_404(db, str(row["id"]))


@router.patch("/{department_id}", response_model=DepartmentOut)
def update_department(
    department_id: UUID,
    payload: DepartmentUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    get_department_or_404(db, str(department_id))
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    if fields:
        sets = [f"{name} = :{name}" for name in fields]
        params = dict(fields)
        params["department_id"] = str(department_id)
        try:
            execute(
                db,
                f"UPDATE department SET {', '.join(sets)}, updated_at = now() WHERE id = :department_id",
                params,
            )
        except IntegrityError as exc:
            db.rollback()
            raise Conflict("Ce code de département existe déjà") from exc
        commit(db)
    return get_department_or_404(db, str(department_id))


@router.delete("/{department_id}", status_code=204)
def delete_department(
    department_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    get_department_or_404(db, str(department_id))
    teams = scalar(
        db,
        "SELECT count(*) FROM team WHERE department_id = :id AND is_deleted = FALSE",
        {"id": str(department_id)},
    )
    if teams:
        raise Conflict("Ce département contient encore des équipes")
    users = scalar(
        db,
        """SELECT count(*) FROM user_assignment
           WHERE department_id = :id AND end_date IS NULL AND is_deleted = FALSE""",
        {"id": str(department_id)},
    )
    if users:
        raise Conflict("Ce département contient encore des membres")
    execute(
        db,
        "UPDATE department SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :id",
        {"id": str(department_id)},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/{department_id}/manager", response_model=DepartmentOut)
def assign_manager(
    department_id: UUID,
    payload: ManagerIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    get_department_or_404(db, str(department_id))
    user = fetch_one(db, 'SELECT id FROM "user" WHERE id = :id AND is_deleted = FALSE', {"id": str(payload.user_id)})
    if user is None:
        raise ValidationApiError("Utilisateur inconnu", details=[{"field": "userId", "message": "inconnu"}])
    start = payload.start_date or date.today()
    execute(
        db,
        """UPDATE department_manager SET end_date = :start_date, updated_at = now()
           WHERE department_id = :department_id AND end_date IS NULL AND is_deleted = FALSE""",
        {"start_date": start, "department_id": str(department_id)},
    )
    execute(
        db,
        """INSERT INTO department_manager (department_id, user_id, start_date, end_date, reason)
           VALUES (:department_id, :user_id, :start_date, :end_date, :reason)""",
        {
            "department_id": str(department_id),
            "user_id": str(payload.user_id),
            "start_date": start,
            "end_date": payload.end_date,
            "reason": payload.reason,
        },
    )
    commit(db)
    return get_department_or_404(db, str(department_id))
