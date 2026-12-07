from datetime import date, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import (
    Principal,
    managed_department_ids,
    managed_team_ids,
    require_codes,
)
from app.core.errors import Forbidden
from app.db.session import fetch_all, get_db, scalar
from app.schemas.misc import DashboardOut

router = APIRouter(prefix="/dashboard")


def _workdays(start: date, end: date) -> int:
    days = 0
    current = start
    while current <= end:
        if current.isoweekday() <= 5:
            days += 1
        current += timedelta(days=1)
    return days


def _user_filter(user_ids: list[str] | None, params: dict) -> str:
    if user_ids is None:
        return ""
    if not user_ids:
        return " AND FALSE"
    params["user_ids"] = user_ids
    return " AND {alias} = ANY(:user_ids)"


def _metrics(
    db: Session,
    user_ids: list[str] | None,
    start: date,
    end: date,
    scope: str,
    scope_id: str | None,
) -> DashboardOut:
    params = {"start": start, "end": end}
    user_clause = _user_filter(user_ids, params)

    headcount = scalar(
        db,
        f"""SELECT count(*) FROM "user" u
            WHERE u.is_deleted = FALSE AND u.is_active AND u.status = 'ACTIF'
            {user_clause.replace('{alias}', 'u.id')}""",
        params,
    ) or 0

    minutes = scalar(
        db,
        f"""SELECT COALESCE(SUM(s.minutes), 0) FROM v_clock_sessions s
            WHERE s.work_date BETWEEN :start AND :end
            {user_clause.replace('{alias}', 's.user_id')}""",
        params,
    ) or 0

    late = scalar(
        db,
        f"""SELECT count(*) FROM anomaly an
            WHERE an.type = 'RETARD' AND an.anomaly_date BETWEEN :start AND :end
            {user_clause.replace('{alias}', 'an.user_id')}""",
        params,
    ) or 0

    anomaly_count = scalar(
        db,
        f"""SELECT count(*) FROM anomaly an
            WHERE an.anomaly_date BETWEEN :start AND :end
            {user_clause.replace('{alias}', 'an.user_id')}""",
        params,
    ) or 0

    absence_count = scalar(
        db,
        f"""SELECT count(*) FROM absence_day ad
            JOIN absence a ON a.id = ad.absence_id
            WHERE a.status = 'APPROUVEE' AND a.is_deleted = FALSE
              AND ad.day BETWEEN :start AND :end
            {user_clause.replace('{alias}', 'a.user_id')}""",
        params,
    ) or 0

    expected = headcount * _workdays(start, end) * 480
    presence_rate = round(min(100.0, (float(minutes) / expected) * 100), 1) if expected else 0.0
    overtime = max(0, int(minutes) - expected)

    anonymized = scope in ("DEPARTMENT", "ORGANISATION") and headcount < 3
    return DashboardOut(
        scope=scope,
        scope_id=scope_id,
        date_from=start,
        date_to=end,
        headcount=headcount,
        presence_rate=presence_rate,
        late_count=late,
        overtime_minutes=overtime,
        absence_count=absence_count,
        anomaly_count=anomaly_count,
        anonymized=anonymized,
    )


def _range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    start = date_from or date.today().replace(day=1)
    end = date_to or date.today()
    if end < start:
        start, end = end, start
    return start, end


@router.get("/me", response_model=DashboardOut)
def dashboard_me(
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("KPI_READ_SELF")),
):
    start, end = _range(date_from, date_to)
    return _metrics(db, [principal.user_id], start, end, "SELF", principal.user_id)


@router.get("/team", response_model=DashboardOut)
def dashboard_team(
    team_id: UUID = Query(...),
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("KPI_READ_TEAM", "KPI_READ_ALL")),
):
    if not principal.has("KPI_READ_ALL") and str(team_id) not in managed_team_ids(db, principal.user_id):
        raise Forbidden("Cette équipe n'est pas dans votre périmètre")
    members = fetch_all(
        db,
        """SELECT DISTINCT ua.user_id FROM user_assignment ua
           WHERE ua.team_id = :team_id AND ua.end_date IS NULL AND ua.is_deleted = FALSE""",
        {"team_id": str(team_id)},
    )
    user_ids = [str(row["user_id"]) for row in members]
    start, end = _range(date_from, date_to)
    return _metrics(db, user_ids, start, end, "TEAM", str(team_id))


@router.get("/department", response_model=DashboardOut)
def dashboard_department(
    department_id: UUID = Query(...),
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("KPI_READ_DEPT", "KPI_READ_ALL")),
):
    if not principal.has("KPI_READ_ALL") and str(department_id) not in managed_department_ids(
        db, principal.user_id
    ):
        raise Forbidden("Ce département n'est pas dans votre périmètre")
    members = fetch_all(
        db,
        """SELECT DISTINCT ua.user_id FROM user_assignment ua
           WHERE ua.department_id = :department_id AND ua.end_date IS NULL AND ua.is_deleted = FALSE""",
        {"department_id": str(department_id)},
    )
    user_ids = [str(row["user_id"]) for row in members]
    start, end = _range(date_from, date_to)
    return _metrics(db, user_ids, start, end, "DEPARTMENT", str(department_id))


@router.get("/organisation", response_model=DashboardOut)
def dashboard_organisation(
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("KPI_READ_ALL")),
):
    start, end = _range(date_from, date_to)
    return _metrics(db, None, start, end, "ORGANISATION", None)
