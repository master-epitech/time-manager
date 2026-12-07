from datetime import date
from uuid import UUID

from app.schemas.common import CamelModel, PageMeta, UtcDateTime
from app.schemas.users import UserBrief


class AnomalyOut(CamelModel):
    id: UUID
    user_id: UUID
    user: UserBrief
    anomaly_date: date
    type: str
    clock_event_id: UUID | None = None
    status: str
    absence_type_id: int | None = None
    employee_comment: str | None = None
    justified_at: UtcDateTime | None = None
    decided_by: UUID | None = None
    decided_at: UtcDateTime | None = None
    detail: str | None = None


class CorrectionOut(CamelModel):
    id: UUID
    user_id: UUID
    user: UserBrief
    anomaly_id: UUID | None = None
    work_date: date
    proposed_entry_at: UtcDateTime | None = None
    proposed_exit_at: UtcDateTime | None = None
    work_mode: str | None = None
    reason: str | None = None
    status: str
    decided_by: UUID | None = None
    decided_at: UtcDateTime | None = None
    decision_note: str | None = None
    created_entry_id: UUID | None = None
    created_exit_id: UUID | None = None


class AnomalyListOut(CamelModel):
    data: list[AnomalyOut]


class AnomalyPageOut(CamelModel):
    data: list[AnomalyOut]
    meta: PageMeta


class CorrectionListOut(CamelModel):
    data: list[CorrectionOut]


class CorrectionPageOut(CamelModel):
    data: list[CorrectionOut]
    meta: PageMeta
