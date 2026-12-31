from collections import defaultdict
from datetime import date, timedelta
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
from app.core.errors import Conflict, Forbidden, InvalidState, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.common import CamelModel, page_meta
from app.schemas.planning import (
    MyScheduleOut,
    PlanningDayListOut,
    PublicHolidayListOut,
    PublicHolidayOut,
    TeamPlanningListOut,
    TeleworkListOut,
    TeleworkOut,
    TeleworkPageOut,
    WorkScheduleListOut,
    WorkScheduleOut,
)

router = APIRouter()

WORK_SCHEDULE_SELECT = """
SELECT ws.id, ws.name, ws.weekly_minutes, ws.start_time, ws.end_time, ws.late_tolerance_min,
       ws.annual_rtt_days, ws.is_forfait_days, ws.is_active,
       COALESCE((SELECT array_agg(d.iso_weekday ORDER BY d.iso_weekday)
                 FROM work_schedule_day d WHERE d.work_schedule_id = ws.id), '{}') AS days
FROM work_schedule ws
WHERE ws.is_deleted = FALSE
"""

HOLIDAY_SELECT = """
SELECT h.id, h.scope, h.country_code, h.region_code, h.day, h.label,
       (e.public_holiday_id IS NOT NULL) AS is_excluded,
       e.reason AS exclusion_reason
FROM public_holiday h
LEFT JOIN public_holiday_exclusion e ON e.public_holiday_id = h.id
WHERE h.is_deleted = FALSE
"""

TELEWORK_SELECT = """
SELECT tp.id, tp.user_id, tp.iso_weekday, tp.start_date, tp.end_date,
       tp.status, tp.validated_by, tp.validated_at,
       tp.decided_by, tp.decided_at, tp.decision_reason,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM telework_plan tp
JOIN "user" u ON u.id = tp.user_id AND u.is_deleted = FALSE
WHERE tp.is_deleted = FALSE
"""

SESSION_SELECT = """
SELECT s.user_id, s.team_id, s.work_date, s.entry_at, s.exit_at, s.minutes, s.status, s.work_mode,
       u.first_name AS user_first_name, u.last_name AS user_last_name, u.email AS user_email,
       u.matricule AS user_matricule, u.status AS user_status, u.is_active AS user_is_active
FROM v_clock_sessions s
JOIN "user" u ON u.id = s.user_id AND u.is_deleted = FALSE
"""


class WorkScheduleIn(CamelModel):
    name: str
    weekly_minutes: int
    start_time: str | None = None
    end_time: str | None = None
    late_tolerance_min: int = 15
    annual_rtt_days: int = 0
    is_forfait_days: bool = False
    days: list[int] = []


class WorkScheduleUpdateIn(CamelModel):
    name: str | None = None
    weekly_minutes: int | None = None
    start_time: str | None = None
    end_time: str | None = None
    late_tolerance_min: int | None = None
    annual_rtt_days: int | None = None
    is_forfait_days: bool | None = None
    is_active: bool | None = None
    days: list[int] | None = None


class ScheduleAssignIn(CamelModel):
    work_schedule_id: UUID
    start_date: date
    end_date: date | None = None


class HolidayIn(CamelModel):
    scope: str
    day: date
    label: str
    country_code: str = "FR"
    region_code: str | None = None


class HolidayUpdateIn(CamelModel):
    scope: str | None = None
    day: date | None = None
    label: str | None = None
    country_code: str | None = None
    region_code: str | None = None


class ExcludeIn(CamelModel):
    reason: str | None = None


class TeleworkIn(CamelModel):
    iso_weekday: int
    start_date: date
    end_date: date | None = None


class TeleworkRejectIn(CamelModel):
    reason: str | None = None


def telework_row(row: dict) -> dict:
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


def _assert_telework_in_scope(db: Session, principal: Principal, plan: dict) -> None:
    scope = family_scope(principal, "TELEWORK_VALIDATE")
    if principal.has("SCHEDULE_MANAGE"):
        return
    allowed = scope_user_ids(db, principal, scope) if scope else {principal.user_id}
    if allowed is not None and str(plan["user_id"]) not in allowed:
        raise Forbidden("Plan de télétravail hors de votre périmètre")


def get_schedule_or_404(db: Session, schedule_id: str) -> dict:
    row = fetch_one(db, WORK_SCHEDULE_SELECT + " AND ws.id = :id", {"id": schedule_id})
    if row is None:
        raise NotFound("Régime de travail introuvable")
    row["days"] = list(row.get("days") or [])
    return row


def holiday_row(row: dict) -> dict:
    row = dict(row)
    row["is_excluded"] = bool(row["is_excluded"])
    return row


@router.get("/work-schedules", response_model=WorkScheduleListOut)
def list_schedules(db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    rows = fetch_all(db, WORK_SCHEDULE_SELECT + " ORDER BY ws.name")
    for row in rows:
        row["days"] = list(row.get("days") or [])
    return {"data": rows}


@router.post("/work-schedules", response_model=WorkScheduleOut, status_code=201)
def create_schedule(
    payload: WorkScheduleIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("SCHEDULE_MANAGE")),
):
    if payload.days and any(day < 1 or day > 7 for day in payload.days):
        raise ValidationApiError("Jours invalides", details=[{"field": "days", "message": "1 à 7"}])
    row = fetch_one(
        db,
        """INSERT INTO work_schedule
           (name, weekly_minutes, start_time, end_time, late_tolerance_min, annual_rtt_days, is_forfait_days)
           VALUES (:name, :weekly_minutes, :start_time, :end_time, :tolerance, :rtt, :forfait)
           RETURNING id""",
        {
            "name": payload.name,
            "weekly_minutes": payload.weekly_minutes,
            "start_time": payload.start_time,
            "end_time": payload.end_time,
            "tolerance": payload.late_tolerance_min,
            "rtt": payload.annual_rtt_days,
            "forfait": payload.is_forfait_days,
        },
    )
    for day in sorted(set(payload.days)):
        execute(
            db,
            "INSERT INTO work_schedule_day (work_schedule_id, iso_weekday) VALUES (:id, :day)",
            {"id": str(row["id"]), "day": day},
        )
    commit(db)
    return get_schedule_or_404(db, str(row["id"]))


@router.patch("/work-schedules/{schedule_id}", response_model=WorkScheduleOut)
def update_schedule(
    schedule_id: UUID,
    payload: WorkScheduleUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("SCHEDULE_MANAGE")),
):
    get_schedule_or_404(db, str(schedule_id))
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    days = fields.pop("days", None)
    if fields:
        sets = [f"{name} = :{name}" for name in fields]
        params = dict(fields)
        params["id"] = str(schedule_id)
        execute(db, f"UPDATE work_schedule SET {', '.join(sets)}, updated_at = now() WHERE id = :id", params)
    if days is not None:
        execute(db, "DELETE FROM work_schedule_day WHERE work_schedule_id = :id", {"id": str(schedule_id)})
        for day in sorted(set(days)):
            execute(
                db,
                "INSERT INTO work_schedule_day (work_schedule_id, iso_weekday) VALUES (:id, :day)",
                {"id": str(schedule_id), "day": day},
            )
    commit(db)
    return get_schedule_or_404(db, str(schedule_id))


@router.delete("/work-schedules/{schedule_id}", status_code=204)
def delete_schedule(
    schedule_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("SCHEDULE_MANAGE")),
):
    get_schedule_or_404(db, str(schedule_id))
    assigned = scalar(
        db,
        """SELECT count(*) FROM work_schedule_assignment
           WHERE work_schedule_id = :id AND end_date IS NULL AND is_deleted = FALSE""",
        {"id": str(schedule_id)},
    )
    if assigned:
        raise Conflict("Ce régime est encore affecté à des comptes")
    execute(
        db,
        "UPDATE work_schedule SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :id",
        {"id": str(schedule_id)},
    )
    commit(db)
    return Response(status_code=204)


def _current_schedule(db: Session, user_id: str) -> dict | None:
    row = fetch_one(
        db,
        """SELECT wsa.work_schedule_id, wsa.start_date, wsa.end_date
           FROM work_schedule_assignment wsa
           WHERE wsa.user_id = :user_id AND wsa.end_date IS NULL AND wsa.is_deleted = FALSE
           ORDER BY wsa.start_date DESC LIMIT 1""",
        {"user_id": user_id},
    )
    if row is None:
        return None
    schedule = get_schedule_or_404(db, str(row["work_schedule_id"]))
    return {"schedule": schedule, "start_date": row["start_date"], "end_date": row["end_date"]}


@router.put("/users/{user_id}/work-schedule", response_model=MyScheduleOut)
def assign_schedule(
    user_id: UUID,
    payload: ScheduleAssignIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("SCHEDULE_MANAGE")),
):
    user = fetch_one(
        db,
        'SELECT id, anonymized_at FROM "user" WHERE id = :id AND is_deleted = FALSE',
        {"id": str(user_id)},
    )
    if user is None:
        raise NotFound("Compte introuvable")
    if user["anonymized_at"] is not None:
        raise InvalidState("Ce compte anonymisé ne peut plus se voir affecter un régime")
    get_schedule_or_404(db, str(payload.work_schedule_id))
    execute(
        db,
        """UPDATE work_schedule_assignment SET end_date = :start_date, updated_at = now()
           WHERE user_id = :user_id AND end_date IS NULL AND is_deleted = FALSE""",
        {"start_date": payload.start_date, "user_id": str(user_id)},
    )
    execute(
        db,
        """INSERT INTO work_schedule_assignment (user_id, work_schedule_id, start_date, end_date)
           VALUES (:user_id, :schedule_id, :start_date, :end_date)""",
        {
            "user_id": str(user_id),
            "schedule_id": str(payload.work_schedule_id),
            "start_date": payload.start_date,
            "end_date": payload.end_date,
        },
    )
    commit(db)
    result = _current_schedule(db, str(user_id))
    if result is None:
        raise NotFound("Aucun régime affecté")
    return result


@router.get("/users/{user_id}/work-schedule", response_model=MyScheduleOut)
def get_user_schedule(
    user_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    if str(user_id) != principal.user_id and not principal.has("SCHEDULE_MANAGE"):
        raise Forbidden("Consultation réservée à vous-même ou à un administrateur")
    result = _current_schedule(db, str(user_id))
    if result is None:
        raise NotFound("Aucun régime affecté")
    return result


@router.get("/me/work-schedule", response_model=MyScheduleOut)
def get_my_schedule(
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("SCHEDULE_READ_OWN", "SCHEDULE_MANAGE")),
):
    result = _current_schedule(db, principal.user_id)
    if result is None:
        raise NotFound("Aucun régime affecté")
    return result


@router.get("/public-holidays", response_model=PublicHolidayListOut)
def list_holidays(
    year: int | None = None,
    scope: str | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    params: dict = {}
    clauses = ["TRUE"]
    if year:
        clauses.append("EXTRACT(YEAR FROM h.day) = :year")
        params["year"] = year
    if scope:
        clauses.append("h.scope = :scope")
        params["scope"] = scope
    rows = fetch_all(db, HOLIDAY_SELECT + " AND " + " AND ".join(clauses) + " ORDER BY h.day", params)
    return {"data": [holiday_row(row) for row in rows]}


@router.post("/public-holidays", response_model=PublicHolidayOut, status_code=201)
def create_holiday(
    payload: HolidayIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("HOLIDAY_MANAGE")),
):
    if payload.scope not in ("NATIONAL", "REGIONAL", "ENTREPRISE"):
        raise ValidationApiError("Périmètre invalide", details=[{"field": "scope", "message": "invalide"}])
    try:
        row = fetch_one(
            db,
            """INSERT INTO public_holiday (scope, country_code, region_code, day, label)
               VALUES (:scope, :country, :region, :day, :label) RETURNING id""",
            {
                "scope": payload.scope,
                "country": payload.country_code,
                "region": payload.region_code,
                "day": payload.day,
                "label": payload.label,
            },
        )
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Ce jour férié existe déjà") from exc
    commit(db)
    row = fetch_one(db, HOLIDAY_SELECT + " AND h.id = :id", {"id": row["id"]})
    return holiday_row(row)


@router.patch("/public-holidays/{holiday_id}", response_model=PublicHolidayOut)
def update_holiday(
    holiday_id: int,
    payload: HolidayUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("HOLIDAY_MANAGE")),
):
    existing = fetch_one(db, "SELECT id FROM public_holiday WHERE id = :id AND is_deleted = FALSE", {"id": holiday_id})
    if existing is None:
        raise NotFound("Jour férié introuvable")
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    if fields:
        sets = [f"{name} = :{name}" for name in fields]
        params = dict(fields)
        params["id"] = holiday_id
        try:
            execute(db, f"UPDATE public_holiday SET {', '.join(sets)}, updated_at = now() WHERE id = :id", params)
        except IntegrityError as exc:
            db.rollback()
            raise Conflict("Ce jour férié existe déjà") from exc
        commit(db)
    row = fetch_one(db, HOLIDAY_SELECT + " AND h.id = :id", {"id": holiday_id})
    return holiday_row(row)


@router.delete("/public-holidays/{holiday_id}", status_code=204)
def delete_holiday(
    holiday_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("HOLIDAY_MANAGE")),
):
    existing = fetch_one(db, "SELECT id FROM public_holiday WHERE id = :id AND is_deleted = FALSE", {"id": holiday_id})
    if existing is None:
        raise NotFound("Jour férié introuvable")
    execute(
        db,
        "UPDATE public_holiday SET is_deleted = TRUE, deleted_at = now(), updated_at = now() WHERE id = :id",
        {"id": holiday_id},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/public-holidays/{holiday_id}/exclude", response_model=PublicHolidayOut)
def exclude_holiday(
    holiday_id: int,
    payload: ExcludeIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("HOLIDAY_MANAGE")),
):
    existing = fetch_one(db, "SELECT id FROM public_holiday WHERE id = :id AND is_deleted = FALSE", {"id": holiday_id})
    if existing is None:
        raise NotFound("Jour férié introuvable")
    execute(
        db,
        """INSERT INTO public_holiday_exclusion (public_holiday_id, reason)
           VALUES (:id, :reason)
           ON CONFLICT (public_holiday_id) DO UPDATE SET reason = :reason""",
        {"id": holiday_id, "reason": payload.reason},
    )
    commit(db)
    row = fetch_one(db, HOLIDAY_SELECT + " AND h.id = :id", {"id": holiday_id})
    return holiday_row(row)


@router.get("/me/telework", response_model=TeleworkListOut)
def my_telework(
    status: str | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("TELEWORK_READ_OWN")),
):
    params = {"user_id": principal.user_id}
    clause = " AND tp.user_id = :user_id"
    if status:
        clause += " AND tp.status = :status"
        params["status"] = status
    rows = fetch_all(
        db,
        TELEWORK_SELECT + clause + " ORDER BY tp.start_date DESC",
        params,
    )
    return {"data": [telework_row(row) for row in rows]}


@router.post("/me/telework", response_model=TeleworkOut, status_code=201)
def request_telework(
    payload: TeleworkIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("TELEWORK_READ_OWN")),
):
    if payload.iso_weekday < 1 or payload.iso_weekday > 7:
        raise ValidationApiError("Jour invalide", details=[{"field": "isoWeekday", "message": "1 à 7"}])
    if payload.end_date is not None and payload.end_date < payload.start_date:
        raise ValidationApiError(
            "Plage de dates invalide",
            details=[{"field": "endDate", "message": "doit être après startDate"}],
        )
    row = fetch_one(
        db,
        """INSERT INTO telework_plan (user_id, iso_weekday, start_date, end_date)
           VALUES (:user_id, :weekday, :start_date, :end_date)
           RETURNING id""",
        {
            "user_id": principal.user_id,
            "weekday": payload.iso_weekday,
            "start_date": payload.start_date,
            "end_date": payload.end_date,
        },
    )
    commit(db)
    return telework_row(fetch_one(db, TELEWORK_SELECT + " AND tp.id = :id", {"id": row["id"]}))


@router.get("/telework", response_model=TeleworkPageOut)
def list_telework(
    scope: Scope = Query(...),
    status: str | None = None,
    team_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_scope("TELEWORK_VALIDATE")),
):
    if status and status not in ("EN_ATTENTE", "APPROUVEE", "REFUSEE"):
        raise ValidationApiError(
            "Statut invalide",
            details=[{"field": "status", "message": "EN_ATTENTE, APPROUVEE ou REFUSEE"}],
        )
    allowed = scope_user_ids(db, principal, scope)
    params: dict = {}
    clauses = ["TRUE"]
    if allowed is not None:
        if not allowed:
            clauses.append("FALSE")
        else:
            clauses.append("tp.user_id = ANY(:allowed_users)")
            params["allowed_users"] = list(allowed)
    if status:
        clauses.append("tp.status = :status")
        params["status"] = status
    if team_id:
        clauses.append(
            """EXISTS (SELECT 1 FROM user_assignment ua
                       WHERE ua.user_id = tp.user_id AND ua.team_id = :team_id
                         AND ua.end_date IS NULL AND ua.is_deleted = FALSE)"""
        )
        params["team_id"] = str(team_id)
    if date_from:
        clauses.append("COALESCE(tp.end_date, 'infinity'::date) >= :date_from")
        params["date_from"] = date_from
    if date_to:
        clauses.append("tp.start_date <= :date_to")
        params["date_to"] = date_to
    where = " AND ".join(clauses)
    total = scalar(db, f"SELECT count(*) FROM ({TELEWORK_SELECT} AND {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{TELEWORK_SELECT} AND {where} ORDER BY tp.start_date DESC LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [telework_row(row) for row in rows], "meta": page_meta(page, page_size, total)}


@router.post("/telework/{plan_id}/validate", response_model=TeleworkOut)
def validate_telework(
    plan_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(
        require_codes(
            "TELEWORK_VALIDATE_TEAM",
            "TELEWORK_VALIDATE_DEPT",
            "TELEWORK_VALIDATE_ALL",
            "SCHEDULE_MANAGE",
        )
    ),
):
    plan = fetch_one(
        db,
        "SELECT id, user_id, status FROM telework_plan WHERE id = :id AND is_deleted = FALSE",
        {"id": str(plan_id)},
    )
    if plan is None:
        raise NotFound("Plan de télétravail introuvable")
    _assert_telework_in_scope(db, principal, plan)
    updated = execute(
        db,
        """UPDATE telework_plan
           SET status = 'APPROUVEE', validated_by = :validator, validated_at = now(),
               decided_by = :validator, decided_at = now(), updated_at = now()
           WHERE id = :id AND status = 'EN_ATTENTE'""",
        {"validator": principal.user_id, "id": str(plan_id)},
    ).rowcount
    if not updated:
        db.rollback()
        raise InvalidState("Ce plan de télétravail a déjà été traité")
    commit(db)
    return telework_row(fetch_one(db, TELEWORK_SELECT + " AND tp.id = :id", {"id": str(plan_id)}))


@router.post("/telework/{plan_id}/reject", response_model=TeleworkOut)
def reject_telework(
    plan_id: UUID,
    payload: TeleworkRejectIn | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(
        require_codes(
            "TELEWORK_VALIDATE_TEAM",
            "TELEWORK_VALIDATE_DEPT",
            "TELEWORK_VALIDATE_ALL",
            "SCHEDULE_MANAGE",
        )
    ),
):
    plan = fetch_one(
        db,
        "SELECT id, user_id, status FROM telework_plan WHERE id = :id AND is_deleted = FALSE",
        {"id": str(plan_id)},
    )
    if plan is None:
        raise NotFound("Plan de télétravail introuvable")
    _assert_telework_in_scope(db, principal, plan)
    updated = execute(
        db,
        """UPDATE telework_plan
           SET status = 'REFUSEE', decision_reason = :reason,
               decided_by = :validator, decided_at = now(), updated_at = now()
           WHERE id = :id AND status = 'EN_ATTENTE'""",
        {
            "validator": principal.user_id,
            "reason": payload.reason if payload else None,
            "id": str(plan_id),
        },
    ).rowcount
    if not updated:
        db.rollback()
        raise InvalidState("Ce plan de télétravail a déjà été traité")
    commit(db)
    return telework_row(fetch_one(db, TELEWORK_SELECT + " AND tp.id = :id", {"id": str(plan_id)}))


def _build_planning(db: Session, user_ids: list[str], start: date, end: date, organisation: dict) -> dict[str, list[dict]]:
    if not user_ids:
        return {}
    params = {"user_ids": user_ids, "start": start, "end": end, "region": organisation.get("region_code")}
    holidays = fetch_all(
        db,
        """SELECT h.day, h.label FROM public_holiday h
           WHERE h.is_deleted = FALSE AND h.day BETWEEN :start AND :end
             AND (h.scope IN ('NATIONAL','ENTREPRISE')
                  OR (h.scope = 'REGIONAL' AND h.region_code = :region))
             AND NOT EXISTS (SELECT 1 FROM public_holiday_exclusion e
                             WHERE e.public_holiday_id = h.id)""",
        params,
    )
    holiday_map = {row["day"]: row["label"] for row in holidays}
    absences = fetch_all(
        db,
        """SELECT a.user_id, a.start_date, a.end_date, t.label
           FROM absence a JOIN absence_type t ON t.id = a.type_id
           WHERE a.user_id = ANY(:user_ids) AND a.status = 'APPROUVEE' AND a.is_deleted = FALSE
             AND a.start_date <= :end AND a.end_date >= :start""",
        params,
    )
    telework = fetch_all(
        db,
        """SELECT user_id, iso_weekday, start_date, end_date FROM telework_plan
           WHERE user_id = ANY(:user_ids) AND validated_at IS NOT NULL AND is_deleted = FALSE
             AND start_date <= :end AND (end_date IS NULL OR end_date >= :start)""",
        params,
    )
    # Un plan couvre son jour de la semaine entre ses dates de début et de fin : un jour ponctuel
    # (start_date = end_date) ne doit pas s'appliquer aux autres semaines (même règle que fn_expected_work_mode)
    remote_plans: dict[tuple[str, int], list[tuple[date, date | None]]] = {}
    for row in telework:
        remote_plans.setdefault((str(row["user_id"]), row["iso_weekday"]), []).append(
            (row["start_date"], row["end_date"])
        )

    def is_remote(user_id: str, day: date) -> bool:
        return any(
            debut <= day and (fin is None or day <= fin)
            for debut, fin in remote_plans.get((user_id, day.isoweekday()), [])
        )

    sessions = fetch_all(
        db,
        SESSION_SELECT + " AND s.user_id = ANY(:user_ids) AND s.work_date BETWEEN :start AND :end",
        params,
    )
    sessions_map: dict[tuple[str, date], list[dict]] = defaultdict(list)
    for row in sessions:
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
        sessions_map[(str(result["user_id"]), result["work_date"])].append(result)

    result: dict[str, list[dict]] = {}
    day = start
    days = []
    while day <= end:
        days.append(day)
        day += timedelta(days=1)
    for user_id in user_ids:
        payload = []
        for day in days:
            absence_label = next(
                (
                    row["label"]
                    for row in absences
                    if str(row["user_id"]) == user_id and row["start_date"] <= day <= row["end_date"]
                ),
                None,
            )
            payload.append(
                {
                    "date": day,
                    "work_mode": "REMOTE" if is_remote(user_id, day) else "BUREAU",
                    "holiday": holiday_map.get(day),
                    "absence": absence_label,
                    "sessions": sessions_map.get((user_id, day), []),
                }
            )
        result[user_id] = payload
    return result


def _default_range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    start = date_from or date.today()
    end = date_to or (start + timedelta(days=13))
    if end < start:
        raise ValidationApiError("Plage de dates invalide")
    return start, end


@router.get("/me/planning", response_model=PlanningDayListOut)
def my_planning(
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("SCHEDULE_READ_OWN", "SCHEDULE_MANAGE")),
):
    start, end = _default_range(date_from, date_to)
    planning = _build_planning(db, [principal.user_id], start, end, principal.organisation)
    return {"data": planning[principal.user_id]}


@router.get("/teams/{team_id}/planning", response_model=TeamPlanningListOut)
def team_planning(
    team_id: UUID,
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("TEAM_MANAGE", "KPI_READ_TEAM", "SCHEDULE_MANAGE")),
):
    team = fetch_one(db, "SELECT id FROM team WHERE id = :id AND is_deleted = FALSE", {"id": str(team_id)})
    if team is None:
        raise NotFound("Équipe introuvable")
    members = fetch_all(
        db,
        """SELECT u.id, u.first_name, u.last_name, u.email, u.matricule, u.status, u.is_active
           FROM user_assignment ua JOIN "user" u ON u.id = ua.user_id AND u.is_deleted = FALSE
           WHERE ua.team_id = :team_id AND ua.end_date IS NULL AND ua.is_deleted = FALSE
           ORDER BY u.last_name, u.first_name""",
        {"team_id": str(team_id)},
    )
    start, end = _default_range(date_from, date_to)
    user_ids = [str(member["id"]) for member in members]
    planning = _build_planning(db, user_ids, start, end, principal.organisation)
    return {"data": [{"user": member, "days": planning.get(str(member["id"]), [])} for member in members]}
