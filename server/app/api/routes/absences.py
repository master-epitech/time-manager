from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import (
    Principal,
    Scope,
    family_scope,
    get_principal,
    require_codes,
    require_scope,
    scope_user_ids,
)
from app.core.errors import Conflict, Forbidden, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.absences import (
    AbsenceListOut,
    AbsenceOut,
    AbsencePageOut,
    AbsenceTypeListOut,
    AbsenceTypeOut,
    LeaveBalanceListOut,
    LeaveBalanceOut,
    LeaveBalancePageOut,
)
from app.schemas.common import CamelModel, page_meta

router = APIRouter()

ABSENCE_SELECT = """
SELECT a.id, a.user_id, a.type_id, a.start_date, a.end_date, a.reason, a.status, a.days_count,
       t.code AS type_code, t.label AS type_label,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM absence a
JOIN absence_type t ON t.id = a.type_id
JOIN "user" u ON u.id = a.user_id AND u.is_deleted = FALSE
WHERE a.is_deleted = FALSE
"""

BALANCE_SELECT = """
SELECT lb.user_id, lb.type_code, lb.label, lb.period, lb.total_days, lb.used_days, lb.remaining_days,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM v_leave_balances lb
JOIN "user" u ON u.id = lb.user_id AND u.is_deleted = FALSE
"""


class AbsenceIn(CamelModel):
    type_id: int
    start_date: date
    end_date: date
    reason: str | None = None


class RejectIn(CamelModel):
    reason: str | None = None


class AbsenceTypeIn(CamelModel):
    code: str
    label: str
    has_counter: bool = False


class AbsenceTypeUpdateIn(CamelModel):
    label: str | None = None
    has_counter: bool | None = None


class BalanceIn(CamelModel):
    period: str
    acquired_days: float = 0
    adjustment_days: float = 0


def absence_row(row: dict) -> dict:
    result = dict(row)
    result["user"] = {
        "id": result["user_id"],
        "first_name": result.pop("user_first_name"),
        "last_name": result.pop("user_last_name"),
        "email": result.pop("user_email"),
        "matricule": result.pop("user_matricule"),
        "status": result.pop("user_status"),
        "is_active": result.pop("user_is_active"),
    }
    return result


def balance_row(row: dict) -> dict:
    result = dict(row)
    result["total_days"] = float(result["total_days"])
    result["used_days"] = float(result["used_days"])
    result["remaining_days"] = float(result["remaining_days"])
    result["user"] = {
        "id": result["user_id"],
        "first_name": result.pop("user_first_name"),
        "last_name": result.pop("user_last_name"),
        "email": result.pop("user_email"),
        "matricule": result.pop("user_matricule"),
        "status": result.pop("user_status"),
        "is_active": result.pop("user_is_active"),
    }
    return result


def get_absence_or_404(db: Session, absence_id: str) -> dict:
    row = fetch_one(db, ABSENCE_SELECT + " AND a.id = :absence_id", {"absence_id": absence_id})
    if row is None:
        raise NotFound("Absence introuvable")
    return absence_row(row)


def _scope_clause(alias: str, allowed: set[str] | None, params: dict) -> str:
    if allowed is None:
        return ""
    if not allowed:
        return " AND FALSE"
    params["allowed_users"] = list(allowed)
    return f" AND {alias} = ANY(:allowed_users)"


def _assert_absence_in_family_scope(db: Session, principal: Principal, absence: dict, family: str) -> None:
    scope = family_scope(principal, family)
    if scope is None:
        raise Forbidden(f"Feature {family} requise")
    allowed = scope_user_ids(db, principal, scope)
    if allowed is not None and str(absence["user_id"]) not in allowed:
        raise Forbidden("Absence hors de votre périmètre")


@router.get("/me/absences", response_model=AbsenceListOut)
def my_absences(
    status: str | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ABSENCE_READ_OWN")),
):
    params: dict = {"user_id": principal.user_id}
    clauses = ["a.user_id = :user_id"]
    if status:
        clauses.append("a.status = :status")
        params["status"] = status
    rows = fetch_all(
        db,
        ABSENCE_SELECT + " AND " + " AND ".join(clauses) + " ORDER BY a.start_date DESC",
        params,
    )
    return {"data": [absence_row(row) for row in rows]}


@router.post("/me/absences", response_model=AbsenceOut, status_code=201)
def request_absence(
    payload: AbsenceIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ABSENCE_REQUEST")),
):
    if payload.end_date < payload.start_date:
        raise ValidationApiError(
            "Plage de dates invalide",
            details=[{"field": "endDate", "message": "doit être après startDate"}],
        )
    absence_type = fetch_one(
        db,
        "SELECT id, code, label, has_counter FROM absence_type WHERE id = :id AND is_deleted = FALSE",
        {"id": payload.type_id},
    )
    if absence_type is None:
        raise ValidationApiError("Type d'absence inconnu", details=[{"field": "typeId", "message": "inconnu"}])

    overlap = scalar(
        db,
        """SELECT count(*) FROM absence
           WHERE user_id = :user_id AND is_deleted = FALSE AND status <> 'REFUSEE'
             AND start_date <= :end_date AND end_date >= :start_date""",
        {
            "user_id": principal.user_id,
            "start_date": payload.start_date,
            "end_date": payload.end_date,
        },
    )
    if overlap:
        raise Conflict("Une absence existe déjà sur cette période", code="ABSENCE_OVERLAP")

    row = fetch_one(
        db,
        """INSERT INTO absence (user_id, type_id, start_date, end_date, reason, status)
           VALUES (:user_id, :type_id, :start_date, :end_date, :reason, 'EN_ATTENTE')
           RETURNING id""",
        {
            "user_id": principal.user_id,
            "type_id": payload.type_id,
            "start_date": payload.start_date,
            "end_date": payload.end_date,
            "reason": payload.reason,
        },
    )
    days_count = scalar(db, "SELECT fn_generate_absence_days(:absence_id)", {"absence_id": str(row["id"])})

    if absence_type["has_counter"] and days_count:
        period = str(payload.start_date.year)
        balance = fetch_one(
            db,
            """SELECT remaining_days FROM v_leave_balances
               WHERE user_id = :user_id AND type_code = :type_code AND period = :period""",
            {"user_id": principal.user_id, "type_code": absence_type["code"], "period": period},
        )
        if balance is not None and float(balance["remaining_days"]) < days_count:
            db.rollback()
            raise ValidationApiError(
                "Solde insuffisant pour ce type d'absence",
                details=[
                    {
                        "field": "typeId",
                        "message": f"restant : {balance['remaining_days']} jour(s), demandé : {days_count}",
                    }
                ],
            )
    commit(db)
    return get_absence_or_404(db, str(row["id"]))


@router.delete("/me/absences/{absence_id}", status_code=204)
def cancel_absence(
    absence_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ABSENCE_REQUEST")),
):
    absence = get_absence_or_404(db, str(absence_id))
    if str(absence["user_id"]) != principal.user_id:
        raise Forbidden("Cette absence ne vous appartient pas")
    if absence["status"] != "EN_ATTENTE":
        raise Conflict("Seule une demande en attente peut être annulée", code="INVALID_STATE")
    execute(
        db,
        "UPDATE absence SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :id",
        {"id": str(absence_id)},
    )
    commit(db)
    return Response(status_code=204)


@router.get("/absences", response_model=AbsencePageOut)
def list_absences(
    scope: Scope = Query(...),
    status: str | None = None,
    department_id: UUID | None = None,
    team_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("ABSENCE_READ")),
):
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {}
    clauses = ["TRUE"]
    scope_clause = _scope_clause("a.user_id", allowed, params)
    if status:
        clauses.append("a.status = :status")
        params["status"] = status
    if date_from:
        clauses.append("a.end_date >= :date_from")
        params["date_from"] = date_from
    if date_to:
        clauses.append("a.start_date <= :date_to")
        params["date_to"] = date_to
    if team_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = a.user_id AND ua.team_id = :team_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["team_id"] = str(team_id)
    if department_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = a.user_id AND ua.department_id = :department_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["department_id"] = str(department_id)
    where = " AND ".join(clauses) + scope_clause
    total = scalar(db, f"SELECT count(*) FROM ({ABSENCE_SELECT} AND {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{ABSENCE_SELECT} AND {where} ORDER BY a.start_date DESC LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [absence_row(row) for row in rows], "meta": page_meta(page, page_size, total)}


@router.post("/absences/{absence_id}/approve", response_model=AbsenceOut)
def approve_absence(
    absence_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ABSENCE_APPROVE_TEAM", "ABSENCE_APPROVE_DEPT", "ABSENCE_APPROVE_ALL")),
):
    absence = get_absence_or_404(db, str(absence_id))
    _assert_absence_in_family_scope(db, principal, absence, "ABSENCE_APPROVE")
    updated = execute(
        db,
        """UPDATE absence SET status = 'APPROUVEE', decided_by = :decided_by, decided_at = now(),
               updated_at = now()
           WHERE id = :id AND status = 'EN_ATTENTE'""",
        {"decided_by": principal.user_id, "id": str(absence_id)},
    ).rowcount
    if not updated:
        raise Conflict("Cette absence n'est pas en attente", code="INVALID_STATE")
    commit(db)
    return get_absence_or_404(db, str(absence_id))


@router.post("/absences/{absence_id}/reject", response_model=AbsenceOut)
def reject_absence(
    absence_id: UUID,
    payload: RejectIn | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ABSENCE_APPROVE_TEAM", "ABSENCE_APPROVE_DEPT", "ABSENCE_APPROVE_ALL")),
):
    absence = get_absence_or_404(db, str(absence_id))
    _assert_absence_in_family_scope(db, principal, absence, "ABSENCE_APPROVE")
    updated = execute(
        db,
        """UPDATE absence SET status = 'REFUSEE', decided_by = :decided_by, decided_at = now(),
               decision_reason = :reason, updated_at = now()
           WHERE id = :id AND status = 'EN_ATTENTE'""",
        {"decided_by": principal.user_id, "reason": payload.reason if payload else None, "id": str(absence_id)},
    ).rowcount
    if not updated:
        raise Conflict("Cette absence n'est pas en attente", code="INVALID_STATE")
    commit(db)
    return get_absence_or_404(db, str(absence_id))


@router.get("/absence-types", response_model=AbsenceTypeListOut)
def list_absence_types(
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    rows = fetch_all(
        db,
        "SELECT id, code, label, has_counter FROM absence_type WHERE is_deleted = FALSE ORDER BY id",
    )
    return {"data": rows}


@router.post("/absence-types", response_model=AbsenceTypeOut, status_code=201)
def create_absence_type(
    payload: AbsenceTypeIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("LEAVE_BALANCE_MANAGE", "ADMIN_MANAGE_CONFIG")),
):
    try:
        row = fetch_one(
            db,
            """INSERT INTO absence_type (id, code, label, has_counter)
               VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM absence_type),
                       :code, :label, :has_counter)
               RETURNING id, code, label, has_counter""",
            {"code": payload.code, "label": payload.label, "has_counter": payload.has_counter},
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce code de type d'absence existe déjà") from exc
    commit(db)
    return row


@router.patch("/absence-types/{type_id}", response_model=AbsenceTypeOut)
def update_absence_type(
    type_id: int,
    payload: AbsenceTypeUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("LEAVE_BALANCE_MANAGE", "ADMIN_MANAGE_CONFIG")),
):
    row = fetch_one(
        db, "SELECT id FROM absence_type WHERE id = :id AND is_deleted = FALSE", {"id": type_id}
    )
    if row is None:
        raise NotFound("Type d'absence introuvable")
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    if fields:
        sets = [f"{name} = :{name}" for name in fields]
        params = dict(fields)
        params["type_id"] = type_id
        execute(db, f"UPDATE absence_type SET {', '.join(sets)}, updated_at = now() WHERE id = :type_id", params)
        commit(db)
    return fetch_one(
        db, "SELECT id, code, label, has_counter FROM absence_type WHERE id = :id", {"id": type_id}
    )


@router.delete("/absence-types/{type_id}", status_code=204)
def delete_absence_type(
    type_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("LEAVE_BALANCE_MANAGE", "ADMIN_MANAGE_CONFIG")),
):
    row = fetch_one(db, "SELECT id FROM absence_type WHERE id = :id AND is_deleted = FALSE", {"id": type_id})
    if row is None:
        raise NotFound("Type d'absence introuvable")
    used = scalar(
        db, "SELECT count(*) FROM absence WHERE type_id = :id AND is_deleted = FALSE", {"id": type_id}
    )
    if used:
        raise Conflict("Ce type est utilisé par des absences existantes")
    execute(
        db,
        "UPDATE absence_type SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :id",
        {"id": type_id},
    )
    commit(db)
    return Response(status_code=204)


@router.get("/me/leave-balances", response_model=LeaveBalanceListOut)
def my_balances(
    period: str | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ABSENCE_READ_OWN")),
):
    params: dict = {"user_id": principal.user_id}
    clause = " AND lb.user_id = :user_id"
    if period:
        clause += " AND lb.period = :period"
        params["period"] = period
    rows = fetch_all(db, BALANCE_SELECT + clause + " ORDER BY lb.period DESC, lb.type_code", params)
    return {"data": [balance_row(row) for row in rows]}


@router.get("/leave-balances", response_model=LeaveBalancePageOut)
def list_balances(
    period: str | None = None,
    user_id: UUID | None = None,
    type_id: int | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("LEAVE_BALANCE_MANAGE")),
):
    params: dict = {}
    clauses = ["TRUE"]
    if period:
        clauses.append("lb.period = :period")
        params["period"] = period
    if user_id:
        clauses.append("lb.user_id = :user_id")
        params["user_id"] = str(user_id)
    if type_id:
        clauses.append("lb.type_code = (SELECT code FROM absence_type WHERE id = :type_id)")
        params["type_id"] = type_id
    where = " AND ".join(clauses)
    total = scalar(db, f"SELECT count(*) FROM ({BALANCE_SELECT} AND {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{BALANCE_SELECT} AND {where} ORDER BY lb.period DESC, lb.type_code LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [balance_row(row) for row in rows], "meta": page_meta(page, page_size, total)}


@router.put("/users/{user_id}/leave-balances/{type_id}", response_model=LeaveBalanceOut)
def set_balance(
    user_id: UUID,
    type_id: int,
    payload: BalanceIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("LEAVE_BALANCE_MANAGE")),
):
    user = fetch_one(db, 'SELECT id FROM "user" WHERE id = :id AND is_deleted = FALSE', {"id": str(user_id)})
    if user is None:
        raise NotFound("Compte introuvable")
    absence_type = fetch_one(
        db, "SELECT id, code FROM absence_type WHERE id = :id AND is_deleted = FALSE", {"id": type_id}
    )
    if absence_type is None:
        raise NotFound("Type d'absence introuvable")
    execute(
        db,
        """INSERT INTO leave_balance (user_id, type_id, period, acquired_days, adjustment_days)
           VALUES (:user_id, :type_id, :period, :acquired, :adjustment)
           ON CONFLICT (user_id, type_id, period)
           DO UPDATE SET acquired_days = :acquired, adjustment_days = :adjustment, updated_at = now()""",
        {
            "user_id": str(user_id),
            "type_id": type_id,
            "period": payload.period,
            "acquired": payload.acquired_days,
            "adjustment": payload.adjustment_days,
        },
    )
    commit(db)
    row = fetch_one(
        db,
        BALANCE_SELECT + " AND lb.user_id = :user_id AND lb.type_code = :type_code AND lb.period = :period",
        {"user_id": str(user_id), "type_code": absence_type["code"], "period": payload.period},
    )
    if row is None:
        raise NotFound("Solde introuvable après écriture")
    return balance_row(row)
