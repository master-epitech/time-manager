import csv
import io
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.exc import DBAPIError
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
from app.schemas.clocking import (
    BatchResultOut,
    ClockEventListOut,
    ClockEventOut,
    ClockEventPageOut,
    ClockSessionListOut,
)
from app.schemas.common import CamelModel, page_meta

router = APIRouter()

CLOCK_EVENT_SELECT = """
SELECT ce.id, ce.user_id, ce.type, ce.work_mode, ce.occurred_at, ce.status, ce.team_id,
       ce.declared_at, ce.source, ce.validated_by, ce.validated_at, ce.validation_note,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM clock_event ce
JOIN "user" u ON u.id = ce.user_id AND u.is_deleted = FALSE
"""

SESSION_SELECT = """
SELECT s.user_id, s.team_id, s.work_date, s.entry_at, s.exit_at, s.minutes, s.status, s.work_mode,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM v_clock_sessions s
JOIN "user" u ON u.id = s.user_id AND u.is_deleted = FALSE
"""


class PunchIn(CamelModel):
    type: str


class ValidateIn(CamelModel):
    note: str | None = None


class RejectIn(CamelModel):
    reason: str | None = None


class ValidateBatchIn(CamelModel):
    event_ids: list[UUID]
    decision: str
    note: str | None = None


def event_row(row: dict) -> dict:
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


def session_row(row: dict) -> dict:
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


def _date_filters(alias: str, date_from: date | None, date_to: date | None, params: dict) -> list[str]:
    clauses = []
    if date_from:
        clauses.append(f"{alias}::date >= :date_from")
        params["date_from"] = date_from
    if date_to:
        clauses.append(f"{alias}::date <= :date_to")
        params["date_to"] = date_to
    return clauses


def _scope_clause(alias: str, allowed: set[str] | None, params: dict) -> str:
    if allowed is None:
        return ""
    if not allowed:
        return " AND FALSE"
    params["allowed_users"] = list(allowed)
    return f" AND {alias} = ANY(:allowed_users)"


def _get_event(db: Session, event_id: str) -> dict:
    row = fetch_one(db, CLOCK_EVENT_SELECT + " WHERE ce.id = :event_id", {"event_id": event_id})
    if row is None:
        raise NotFound("Pointage introuvable")
    return event_row(row)


@router.post("/me/clock-events", response_model=ClockEventOut, status_code=201)
def punch(
    payload: PunchIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_BADGER")),
):
    event_type = payload.type.upper()
    if event_type not in ("ENTREE", "SORTIE"):
        raise ValidationApiError("Type invalide", details=[{"field": "type", "message": "ENTREE ou SORTIE"}])
    try:
        row = fetch_one(
            db,
            "SELECT * FROM fn_record_clock_event(:user_id, :type)",
            {"user_id": principal.user_id, "type": event_type},
        )
    except DBAPIError as exc:
        db.rollback()
        message = str(getattr(exc, "orig", exc))
        if "POINTAGE_ALREADY_OPEN" in message:
            raise Conflict("Une entrée est déjà ouverte", code="POINTAGE_ALREADY_OPEN") from exc
        if "POINTAGE_NO_OPEN_SESSION" in message:
            raise Conflict("Aucune session ouverte à clôturer", code="POINTAGE_NO_OPEN_SESSION") from exc
        if "TYPE_INVALIDE" in message:
            raise ValidationApiError("Type invalide") from exc
        raise
    commit(db)
    return _get_event(db, str(row["id"]))


@router.get("/me/clock-events", response_model=ClockEventListOut)
def my_events(
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_READ_OWN")),
):
    params: dict = {"user_id": principal.user_id}
    clauses = ["ce.user_id = :user_id"] + _date_filters("ce.occurred_at", date_from, date_to, params)
    rows = fetch_all(
        db,
        CLOCK_EVENT_SELECT + " WHERE " + " AND ".join(clauses) + " ORDER BY ce.occurred_at DESC",
        params,
    )
    return {"data": [event_row(row) for row in rows]}


@router.get("/me/clock-sessions", response_model=ClockSessionListOut)
def my_sessions(
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_READ_OWN")),
):
    params: dict = {"user_id": principal.user_id}
    clauses = ["s.user_id = :user_id"] + _date_filters("s.work_date", date_from, date_to, params)
    rows = fetch_all(
        db,
        SESSION_SELECT + " WHERE " + " AND ".join(clauses) + " ORDER BY s.entry_at DESC",
        params,
    )
    return {"data": [session_row(row) for row in rows]}


@router.get("/clock-events", response_model=ClockEventPageOut)
def list_events(
    scope: Scope = Query(...),
    team_id: UUID | None = None,
    department_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    status: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("POINTAGE_READ")),
):
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {}
    clauses = ["TRUE"] + _date_filters("ce.occurred_at", date_from, date_to, params)
    scope_clause = _scope_clause("ce.user_id", allowed, params)
    if team_id:
        clauses.append("ce.team_id = :team_id")
        params["team_id"] = str(team_id)
    if department_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = ce.user_id AND ua.department_id = :department_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["department_id"] = str(department_id)
    if status:
        clauses.append("ce.status = :status")
        params["status"] = status
    where = " AND ".join(clauses) + scope_clause
    total = scalar(db, f"SELECT count(*) FROM ({CLOCK_EVENT_SELECT} WHERE {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{CLOCK_EVENT_SELECT} WHERE {where} ORDER BY ce.occurred_at DESC LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [event_row(row) for row in rows], "meta": page_meta(page, page_size, total)}


@router.get("/clock-events/to-validate", response_model=ClockEventListOut)
def events_to_validate(
    scope: Scope = Query(...),
    team_id: UUID | None = None,
    department_id: UUID | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("POINTAGE_VALIDATE")),
):
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {"status": "EN_ATTENTE_VALIDATION"}
    clauses = ["ce.status = :status"]
    scope_clause = _scope_clause("ce.user_id", allowed, params)
    if team_id:
        clauses.append("ce.team_id = :team_id")
        params["team_id"] = str(team_id)
    if department_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = ce.user_id AND ua.department_id = :department_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["department_id"] = str(department_id)
    rows = fetch_all(
        db,
        CLOCK_EVENT_SELECT + " WHERE " + " AND ".join(clauses) + scope_clause + " ORDER BY ce.occurred_at",
        params,
    )
    return {"data": [event_row(row) for row in rows]}


def _assert_event_in_family_scope(db: Session, principal: Principal, event_id: str, family: str) -> dict:
    scope = family_scope(principal, family)
    if scope is None:
        raise Forbidden(f"Feature {family} requise")
    event = fetch_one(db, "SELECT id, user_id, status FROM clock_event WHERE id = :id", {"id": event_id})
    if event is None:
        raise NotFound("Pointage introuvable")
    allowed = scope_user_ids(db, principal, scope)
    if allowed is not None and str(event["user_id"]) not in allowed:
        raise Forbidden("Pointage hors de votre périmètre")
    return event


@router.post("/clock-events/{event_id}/validate", response_model=ClockEventOut)
def validate_event(
    event_id: UUID,
    payload: ValidateIn | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_VALIDATE_TEAM", "POINTAGE_VALIDATE_ALL")),
):
    _assert_event_in_family_scope(db, principal, str(event_id), "POINTAGE_VALIDATE")
    updated = execute(
        db,
        """UPDATE clock_event
           SET status = 'VALIDE', validated_by = :validator, validated_at = now(),
               validation_note = :note
           WHERE id = :event_id AND status = 'EN_ATTENTE_VALIDATION'""",
        {
            "validator": principal.user_id,
            "note": payload.note if payload else None,
            "event_id": str(event_id),
        },
    ).rowcount
    if not updated:
        raise Conflict("Ce pointage n'est pas en attente de validation", code="INVALID_STATE")
    commit(db)
    return _get_event(db, str(event_id))


@router.post("/clock-events/{event_id}/reject", response_model=ClockEventOut)
def reject_event(
    event_id: UUID,
    payload: RejectIn | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_VALIDATE_TEAM", "POINTAGE_VALIDATE_ALL")),
):
    _assert_event_in_family_scope(db, principal, str(event_id), "POINTAGE_VALIDATE")
    updated = execute(
        db,
        """UPDATE clock_event
           SET status = 'REJETE', validated_by = :validator, validated_at = now(),
               validation_note = :note
           WHERE id = :event_id AND status = 'EN_ATTENTE_VALIDATION'""",
        {
            "validator": principal.user_id,
            "note": payload.reason if payload else None,
            "event_id": str(event_id),
        },
    ).rowcount
    if not updated:
        raise Conflict("Ce pointage n'est pas en attente de validation", code="INVALID_STATE")
    commit(db)
    return _get_event(db, str(event_id))


@router.post("/clock-events/validate-batch", response_model=BatchResultOut)
def validate_batch(
    payload: ValidateBatchIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("POINTAGE_VALIDATE_TEAM", "POINTAGE_VALIDATE_ALL")),
):
    decision = payload.decision.upper()
    if decision in ("VALIDER", "VALIDATE", "VALIDE"):
        target = "VALIDE"
    elif decision in ("REJETER", "REJECT", "REJETE"):
        target = "REJETE"
    else:
        raise ValidationApiError("Décision invalide", details=[{"field": "decision", "message": "VALIDER ou REJETER"}])

    validated = rejected = skipped = 0
    for raw_id in payload.event_ids:
        event = fetch_one(db, "SELECT id FROM clock_event WHERE id = :id", {"id": str(raw_id)})
        if event is None:
            skipped += 1
            continue
        try:
            _assert_event_in_family_scope(db, principal, str(raw_id), "POINTAGE_VALIDATE")
        except Forbidden:
            skipped += 1
            continue
        updated = execute(
            db,
            """UPDATE clock_event
               SET status = :target, validated_by = :validator, validated_at = now(),
                   validation_note = :note
               WHERE id = :event_id AND status = 'EN_ATTENTE_VALIDATION'""",
            {
                "target": target,
                "validator": principal.user_id,
                "note": payload.note,
                "event_id": str(raw_id),
            },
        ).rowcount
        if not updated:
            skipped += 1
        elif target == "VALIDE":
            validated += 1
        else:
            rejected += 1
    commit(db)
    return {"validated": validated, "rejected": rejected, "skipped": skipped}


@router.get("/exports/clock-events")
def export_events(
    scope: Scope = Query(...),
    team_id: UUID | None = None,
    department_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("POINTAGE_EXPORT")),
):
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {}
    clauses = ["TRUE"] + _date_filters("ce.occurred_at", date_from, date_to, params)
    scope_clause = _scope_clause("ce.user_id", allowed, params)
    if team_id:
        clauses.append("ce.team_id = :team_id")
        params["team_id"] = str(team_id)
    if department_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = ce.user_id AND ua.department_id = :department_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["department_id"] = str(department_id)
    rows = fetch_all(
        db,
        CLOCK_EVENT_SELECT + " WHERE " + " AND ".join(clauses) + scope_clause + " ORDER BY ce.occurred_at",
        params,
    )
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["id", "userId", "lastName", "firstName", "type", "workMode", "occurredAt", "status"])
    for row in rows:
        writer.writerow(
            [
                row["id"],
                row["user_id"],
                row["user_last_name"],
                row["user_first_name"],
                row["type"],
                row["work_mode"],
                row["occurred_at"].isoformat(),
                row["status"],
            ]
        )
    buffer.seek(0)
    return StreamingResponse(
        iter([buffer.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="clock-events.csv"'},
    )
