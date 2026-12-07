from datetime import date
from uuid import UUID

from app.schemas.common import CamelModel, PageMeta, UtcDateTime
from app.schemas.users import UserBrief


class ClockEventOut(CamelModel):
    id: UUID
    user_id: UUID
    type: str
    work_mode: str
    occurred_at: UtcDateTime
    status: str
    user: UserBrief
    team_id: UUID | None = None
    declared_at: UtcDateTime | None = None
    source: str
    validated_by: UUID | None = None
    validated_at: UtcDateTime | None = None
    validation_note: str | None = None


class ClockSessionOut(CamelModel):
    user_id: UUID
    user: UserBrief
    team_id: UUID | None = None
    work_date: date
    entry_at: UtcDateTime
    exit_at: UtcDateTime | None = None
    minutes: int | None = None
    status: str
    work_mode: str


class ClockEventListOut(CamelModel):
    data: list[ClockEventOut]


class ClockSessionListOut(CamelModel):
    data: list[ClockSessionOut]


class ClockEventPageOut(CamelModel):
    data: list[ClockEventOut]
    meta: PageMeta


class BatchResultOut(CamelModel):
    validated: int
    rejected: int
    skipped: int
