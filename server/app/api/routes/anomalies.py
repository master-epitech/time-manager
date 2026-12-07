from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import (
    Principal,
    Scope,
    family_scope,
    require_codes,
    require_scope,
    scope_user_ids,
)
from app.core.errors import Conflict, Forbidden, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.anomalies import (
    AnomalyListOut,
    AnomalyOut,
    AnomalyPageOut,
    CorrectionListOut,
    CorrectionOut,
    CorrectionPageOut,
)
from app.schemas.common import CamelModel, page_meta

router = APIRouter()

ANOMALY_SELECT = """
SELECT an.id, an.user_id, an.anomaly_date, an.type, an.clock_event_id, an.status,
       an.absence_type_id, an.employee_comment, an.justified_at, an.decided_by, an.decided_at,
       an.detail,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM anomaly an
JOIN "user" u ON u.id = an.user_id AND u.is_deleted = FALSE
WHERE TRUE
"""

CORRECTION_SELECT = """
SELECT c.id, c.user_id, c.anomaly_id, c.work_date, c.proposed_entry_at, c.proposed_exit_at,
       c.work_mode, c.reason, c.status, c.decided_by, c.decided_at, c.decision_note,
       c.created_entry_id, c.created_exit_id,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM correction_request c
JOIN "user" u ON u.id = c.user_id AND u.is_deleted = FALSE
WHERE c.is_deleted = FALSE
"""


class JustifyIn(CamelModel):
    reason: str | None = None
    absence_type_code: str | None = None


class ResolveIn(CamelModel):
    note: str | None = None


class CorrectionIn(CamelModel):
    work_date: date
    proposed_entry_at: str | None = None
    proposed_exit_at: str | None = None
    work_mode: str | None = None
    reason: str | None = None
    anomaly_id: UUID | None = None


class CorrectionDecisionIn(CamelModel):
    note: str | None = None


def _user_dict(result: dict) -> dict:
    return {
        "id": result["user_id"],
        "first_name": result.pop("user_first_name"),
        "last_name": result.pop("user_last_name"),
        "email": result.pop("user_email"),
        "matricule": result.pop("user_matricule"),
        "status": result.pop("user_status"),
        "is_active": result.pop("user_is_active"),
    }


def anomaly_row(row: dict) -> dict:
    result = dict(row)
    result["user"] = _user_dict(result)
    return result


def correction_row(row: dict) -> dict:
    result = dict(row)
    result["user"] = _user_dict(result)
    return result


def _scope_clause(alias: str, allowed: set[str] | None, params: dict) -> str:
    if allowed is None:
        return ""
    if not allowed:
        return " AND FALSE"
    params["allowed_users"] = list(allowed)
    return f" AND {alias} = ANY(:allowed_users)"


def get_anomaly_or_404(db: Session, anomaly_id: str) -> dict:
    row = fetch_one(db, ANOMALY_SELECT + " AND an.id = :id", {"id": anomaly_id})
    if row is None:
        raise NotFound("Anomalie introuvable")
    return anomaly_row(row)


def get_correction_or_404(db: Session, correction_id: str) -> dict:
    row = fetch_one(db, CORRECTION_SELECT + " AND c.id = :id", {"id": correction_id})
    if row is None:
        raise NotFound("Correction introuvable")
    return correction_row(row)


def _assert_user_in_family(db: Session, principal: Principal, user_id: str, family: str) -> None:
    scope = family_scope(principal, family)
    if scope is None:
        raise Forbidden(f"Feature {family} requise")
    allowed = scope_user_ids(db, principal, scope)
    if allowed is not None and str(user_id) not in allowed:
        raise Forbidden("Élément hors de votre périmètre")


@router.get("/me/anomalies", response_model=AnomalyListOut)
def my_anomalies(
    status: str | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ANOMALY_READ_OWN")),
):
    params: dict = {"user_id": principal.user_id}
    clause = " AND an.user_id = :user_id"
    if status:
        clause += " AND an.status = :status"
        params["status"] = status
    rows = fetch_all(db, ANOMALY_SELECT + clause + " ORDER BY an.anomaly_date DESC", params)
    return {"data": [anomaly_row(row) for row in rows]}


@router.get("/anomalies", response_model=AnomalyPageOut)
def list_anomalies(
    scope: Scope = Query(...),
    status: str | None = None,
    team_id: UUID | None = None,
    department_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("ANOMALY_MANAGE")),
):
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {}
    clauses = ["TRUE"]
    scope_clause = _scope_clause("an.user_id", allowed, params)
    if status:
        clauses.append("an.status = :status")
        params["status"] = status
    if date_from:
        clauses.append("an.anomaly_date >= :date_from")
        params["date_from"] = date_from
    if date_to:
        clauses.append("an.anomaly_date <= :date_to")
        params["date_to"] = date_to
    if team_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = an.user_id AND ua.team_id = :team_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["team_id"] = str(team_id)
    if department_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = an.user_id AND ua.department_id = :department_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["department_id"] = str(department_id)
    where = " AND ".join(clauses) + scope_clause
    total = scalar(db, f"SELECT count(*) FROM ({ANOMALY_SELECT} AND {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{ANOMALY_SELECT} AND {where} ORDER BY an.anomaly_date DESC LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [anomaly_row(row) for row in rows], "meta": page_meta(page, page_size, total)}


@router.post("/anomalies/{anomaly_id}/justify", response_model=AnomalyOut)
def justify_anomaly(
    anomaly_id: UUID,
    payload: JustifyIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ANOMALY_JUSTIFY")),
):
    anomaly = get_anomaly_or_404(db, str(anomaly_id))
    if str(anomaly["user_id"]) != principal.user_id:
        raise Forbidden("Vous ne pouvez justifier que vos propres anomalies")
    if anomaly["status"] == "RESOLUE":
        raise Conflict("Cette anomalie est déjà résolue", code="INVALID_STATE")

    absence_type_id = None
    if payload.absence_type_code:
        absence_type = fetch_one(
            db,
            "SELECT id FROM absence_type WHERE code = :code AND is_deleted = FALSE",
            {"code": payload.absence_type_code},
        )
        if absence_type is None:
            raise ValidationApiError(
                "Type d'absence inconnu",
                details=[{"field": "absenceTypeCode", "message": "inconnu"}],
            )
        absence_type_id = absence_type["id"]

    execute(
        db,
        """UPDATE anomaly
           SET status = 'A_JUSTIFIER', employee_comment = :comment, justified_at = now(),
               absence_type_id = COALESCE(:absence_type_id, absence_type_id)
           WHERE id = :id""",
        {
            "comment": payload.reason,
            "absence_type_id": absence_type_id,
            "id": str(anomaly_id),
        },
    )
    commit(db)
    return get_anomaly_or_404(db, str(anomaly_id))


@router.post("/anomalies/{anomaly_id}/resolve", response_model=AnomalyOut)
def resolve_anomaly(
    anomaly_id: UUID,
    payload: ResolveIn | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ANOMALY_MANAGE_TEAM", "ANOMALY_MANAGE_DEPT", "ANOMALY_MANAGE_ALL")),
):
    anomaly = get_anomaly_or_404(db, str(anomaly_id))
    _assert_user_in_family(db, principal, str(anomaly["user_id"]), "ANOMALY_MANAGE")
    execute(
        db,
        """UPDATE anomaly
           SET status = 'RESOLUE', decided_by = :decided_by, decided_at = now(),
               detail = COALESCE(:note, detail)
           WHERE id = :id""",
        {
            "decided_by": principal.user_id,
            "note": payload.note if payload else None,
            "id": str(anomaly_id),
        },
    )
    commit(db)
    return get_anomaly_or_404(db, str(anomaly_id))


@router.get("/me/corrections", response_model=CorrectionListOut)
def my_corrections(
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_CORRECTION_REQUEST")),
):
    rows = fetch_all(
        db,
        CORRECTION_SELECT + " AND c.user_id = :user_id ORDER BY c.work_date DESC",
        {"user_id": principal.user_id},
    )
    return {"data": [correction_row(row) for row in rows]}


@router.post("/me/corrections", response_model=CorrectionOut, status_code=201)
def request_correction(
    payload: CorrectionIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_CORRECTION_REQUEST")),
):
    if payload.anomaly_id:
        anomaly = fetch_one(
            db,
            "SELECT id, user_id FROM anomaly WHERE id = :id",
            {"id": str(payload.anomaly_id)},
        )
        if anomaly is None:
            raise ValidationApiError("Anomalie inconnue", details=[{"field": "anomalyId", "message": "inconnue"}])
        if str(anomaly["user_id"]) != principal.user_id:
            raise Forbidden("Cette anomalie ne vous appartient pas")
    row = fetch_one(
        db,
        """INSERT INTO correction_request
           (user_id, anomaly_id, work_date, proposed_entry_at, proposed_exit_at, work_mode, reason, status)
           VALUES (:user_id, :anomaly_id, :work_date, :entry, :exit, :work_mode, :reason, 'EN_ATTENTE')
           RETURNING id""",
        {
            "user_id": principal.user_id,
            "anomaly_id": str(payload.anomaly_id) if payload.anomaly_id else None,
            "work_date": payload.work_date,
            "entry": payload.proposed_entry_at,
            "exit": payload.proposed_exit_at,
            "work_mode": payload.work_mode or "BUREAU",
            "reason": payload.reason,
        },
    )
    commit(db)
    return get_correction_or_404(db, str(row["id"]))


@router.get("/corrections", response_model=CorrectionPageOut)
def list_corrections(
    scope: Scope = Query(...),
    status: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("POINTAGE_CORRECT")),
):
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {}
    clauses = ["TRUE"]
    scope_clause = _scope_clause("c.user_id", allowed, params)
    if status:
        clauses.append("c.status = :status")
        params["status"] = status
    where = " AND ".join(clauses) + scope_clause
    total = scalar(db, f"SELECT count(*) FROM ({CORRECTION_SELECT} AND {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{CORRECTION_SELECT} AND {where} ORDER BY c.work_date DESC LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [correction_row(row) for row in rows], "meta": page_meta(page, page_size, total)}


def _get_correction_raw(db: Session, correction_id: str) -> dict:
    row = fetch_one(
        db,
        "SELECT id, user_id, anomaly_id, status FROM correction_request WHERE id = :id AND is_deleted = FALSE",
        {"id": correction_id},
    )
    if row is None:
        raise NotFound("Correction introuvable")
    return row


def _primary_team(db: Session, user_id: str) -> str | None:
    row = fetch_one(
        db,
        """SELECT team_id FROM user_assignment
           WHERE user_id = :user_id AND is_primary AND end_date IS NULL AND is_deleted = FALSE
           ORDER BY start_date DESC LIMIT 1""",
        {"user_id": user_id},
    )
    return str(row["team_id"]) if row and row["team_id"] else None


@router.post("/corrections/{correction_id}/approve", response_model=CorrectionOut)
def approve_correction(
    correction_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_CORRECT_TEAM", "POINTAGE_CORRECT_ALL")),
):
    correction = _get_correction_raw(db, str(correction_id))
    _assert_user_in_family(db, principal, str(correction["user_id"]), "POINTAGE_CORRECT")
    if correction["status"] != "EN_ATTENTE":
        raise Conflict("Cette correction n'est pas en attente", code="INVALID_STATE")

    detail = fetch_one(
        db,
        """SELECT proposed_entry_at, proposed_exit_at, work_mode, user_id
           FROM correction_request WHERE id = :id""",
        {"id": str(correction_id)},
    )
    team_id = _primary_team(db, str(detail["user_id"]))
    entry_id = exit_id = None
    if detail["proposed_entry_at"]:
        entry = fetch_one(
            db,
            """INSERT INTO clock_event
               (user_id, team_id, type, work_mode, occurred_at, source, status, validated_by, validated_at)
               VALUES (:user_id, :team_id, 'ENTREE', :mode, :at, 'APP', 'CORRIGE', :validator, now())
               RETURNING id""",
            {
                "user_id": str(detail["user_id"]),
                "team_id": team_id,
                "mode": detail["work_mode"] or "BUREAU",
                "at": detail["proposed_entry_at"],
                "validator": principal.user_id,
            },
        )
        entry_id = str(entry["id"])
    if detail["proposed_exit_at"]:
        exit_row = fetch_one(
            db,
            """INSERT INTO clock_event
               (user_id, team_id, type, work_mode, occurred_at, source, status, validated_by, validated_at)
               VALUES (:user_id, :team_id, 'SORTIE', :mode, :at, 'APP', 'CORRIGE', :validator, now())
               RETURNING id""",
            {
                "user_id": str(detail["user_id"]),
                "team_id": team_id,
                "mode": detail["work_mode"] or "BUREAU",
                "at": detail["proposed_exit_at"],
                "validator": principal.user_id,
            },
        )
        exit_id = str(exit_row["id"])

    execute(
        db,
        """UPDATE correction_request
           SET status = 'APPROUVEE', decided_by = :decided_by, decided_at = now(),
               created_entry_id = :entry_id, created_exit_id = :exit_id, updated_at = now()
           WHERE id = :id""",
        {
            "decided_by": principal.user_id,
            "entry_id": entry_id,
            "exit_id": exit_id,
            "id": str(correction_id),
        },
    )
    if correction["anomaly_id"]:
        execute(
            db,
            """UPDATE anomaly SET status = 'RESOLUE', decided_by = :decided_by, decided_at = now()
               WHERE id = :id""",
            {"decided_by": principal.user_id, "id": str(correction["anomaly_id"])},
        )
    commit(db)
    return get_correction_or_404(db, str(correction_id))


@router.post("/corrections/{correction_id}/reject", response_model=CorrectionOut)
def reject_correction(
    correction_id: UUID,
    payload: CorrectionDecisionIn | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_CORRECT_TEAM", "POINTAGE_CORRECT_ALL")),
):
    correction = _get_correction_raw(db, str(correction_id))
    _assert_user_in_family(db, principal, str(correction["user_id"]), "POINTAGE_CORRECT")
    updated = execute(
        db,
        """UPDATE correction_request
           SET status = 'REFUSEE', decided_by = :decided_by, decided_at = now(),
               decision_note = :note, updated_at = now()
           WHERE id = :id AND status = 'EN_ATTENTE'""",
        {
            "decided_by": principal.user_id,
            "note": payload.note if payload else None,
            "id": str(correction_id),
        },
    ).rowcount
    if not updated:
        raise Conflict("Cette correction n'est pas en attente", code="INVALID_STATE")
    commit(db)
    return get_correction_or_404(db, str(correction_id))
