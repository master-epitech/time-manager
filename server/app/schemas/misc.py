from datetime import date, datetime
from uuid import UUID

from pydantic import Field

from app.schemas.common import CamelModel, PageMeta, UtcDateTime
from app.schemas.users import UserBrief


class DashboardOut(CamelModel):
    scope: str
    scope_id: str | None = None
    date_from: date = Field(alias="from")
    date_to: date = Field(alias="to")
    headcount: int
    presence_rate: float
    late_count: int
    overtime_minutes: int
    absence_count: int
    anomaly_count: int
    anonymized: bool


class NotificationOut(CamelModel):
    id: UUID
    type: str
    title: str
    message: str | None = None
    is_read: bool
    read_at: datetime | None = None
    created_at: datetime


class NotificationListOut(CamelModel):
    data: list[NotificationOut]
    unread_count: int


class ConfigEntryOut(CamelModel):
    config_key: str
    value: str
    module: str | None = None
    description: str | None = None


class ConfigListOut(CamelModel):
    data: list[ConfigEntryOut]


class HealthOut(CamelModel):
    status: str
    version: str


class AuditLogOut(CamelModel):
    id: UUID
    action: str
    actor: UserBrief
    target_user_id: UUID | None = None
    occurred_at: UtcDateTime
    metadata: dict = Field(default_factory=dict)


class AuditLogPageOut(CamelModel):
    data: list[AuditLogOut]
    meta: PageMeta
