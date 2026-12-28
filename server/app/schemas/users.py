from datetime import date
from uuid import UUID

from app.schemas.common import CamelModel, PageMeta


class UserBrief(CamelModel):
    id: UUID
    first_name: str
    last_name: str
    email: str
    matricule: str | None = None
    status: str
    is_active: bool


class UserOut(CamelModel):
    id: UUID
    first_name: str
    last_name: str
    email: str
    matricule: str | None = None
    status: str
    is_active: bool
    phone: str | None = None
    contract_type: str | None = None
    hire_date: date | None = None
    departure_date: date | None = None
    job_title: str | None = None
    department_id: UUID | None = None
    department_name: str | None = None
    team_id: UUID | None = None
    team_name: str | None = None
    profile_codes: list[str] = []
    auth_provider: str
    invitation_status: str
    is_anonymized: bool = False


class ProfileOut(CamelModel):
    id: int
    code: str
    label: str
    hierarchy_level: int
    is_system: bool
    features_count: int


class ProfileFeatureOut(CamelModel):
    code: str
    label: str
    scope: str
    module: str | None = None


class UserProfileOut(CamelModel):
    id: UUID
    profile: ProfileOut
    start_date: date
    end_date: date | None = None
    reason: str | None = None
    order_priority: int
    is_active: bool


class UserListOut(CamelModel):
    data: list[UserOut]
    meta: PageMeta


class ProfileListOut(CamelModel):
    data: list[ProfileOut]


class FeatureListOut(CamelModel):
    data: list[ProfileFeatureOut]


class UserProfileListOut(CamelModel):
    data: list[UserProfileOut]
