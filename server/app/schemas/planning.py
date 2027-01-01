from datetime import date, time
from typing import Annotated
from uuid import UUID

from pydantic import PlainSerializer

from app.schemas.clocking import ClockSessionOut
from app.schemas.common import CamelModel, PageMeta, UtcDateTime
from app.schemas.users import UserBrief

TimeStr = Annotated[time, PlainSerializer(lambda v: v.strftime("%H:%M"), return_type=str)]


class WorkScheduleOut(CamelModel):
    id: UUID
    name: str
    weekly_minutes: int
    start_time: TimeStr | None = None
    end_time: TimeStr | None = None
    late_tolerance_min: int
    annual_rtt_days: int
    is_forfait_days: bool
    is_active: bool
    days: list[int] = []


class PublicHolidayOut(CamelModel):
    id: int
    scope: str
    country_code: str
    region_code: str | None = None
    day: date
    label: str
    is_excluded: bool = False
    exclusion_reason: str | None = None


class TeleworkOut(CamelModel):
    id: UUID
    user_id: UUID
    user: UserBrief
    iso_weekday: int
    start_date: date
    end_date: date | None = None
    status: str
    validated_by: UUID | None = None
    validated_at: UtcDateTime | None = None
    decided_by: UUID | None = None
    decided_at: UtcDateTime | None = None
    decision_reason: str | None = None


class WorkScheduleListOut(CamelModel):
    data: list[WorkScheduleOut]


class PublicHolidayListOut(CamelModel):
    data: list[PublicHolidayOut]


class TeleworkListOut(CamelModel):
    data: list[TeleworkOut]


class TeleworkPageOut(CamelModel):
    data: list[TeleworkOut]
    meta: PageMeta


class MyScheduleOut(CamelModel):
    schedule: WorkScheduleOut
    start_date: date
    end_date: date | None = None


class PlanningDayOut(CamelModel):
    date: date
    work_mode: str
    holiday: str | None = None
    absence: str | None = None
    sessions: list[ClockSessionOut] = []


class PlanningDayListOut(CamelModel):
    data: list[PlanningDayOut]


class TeamPlanningRowOut(CamelModel):
    user: UserBrief
    days: list[PlanningDayOut]


class TeamPlanningListOut(CamelModel):
    data: list[TeamPlanningRowOut]
