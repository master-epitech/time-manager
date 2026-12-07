from datetime import date
from uuid import UUID

from app.schemas.common import CamelModel, PageMeta
from app.schemas.users import UserBrief


class AbsenceOut(CamelModel):
    id: UUID
    user_id: UUID
    user: UserBrief
    type_id: int
    type_code: str
    type_label: str
    start_date: date
    end_date: date
    reason: str | None = None
    status: str
    days_count: int | None = None


class AbsenceTypeOut(CamelModel):
    id: int
    code: str
    label: str
    has_counter: bool


class LeaveBalanceOut(CamelModel):
    user_id: UUID
    user: UserBrief
    type_code: str
    label: str
    period: str
    total_days: float
    used_days: float
    remaining_days: float


class AbsenceListOut(CamelModel):
    data: list[AbsenceOut]


class AbsencePageOut(CamelModel):
    data: list[AbsenceOut]
    meta: PageMeta


class AbsenceTypeListOut(CamelModel):
    data: list[AbsenceTypeOut]


class LeaveBalanceListOut(CamelModel):
    data: list[LeaveBalanceOut]


class LeaveBalancePageOut(CamelModel):
    data: list[LeaveBalanceOut]
    meta: PageMeta
