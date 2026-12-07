from uuid import UUID

from app.schemas.common import CamelModel
from app.schemas.users import ProfileFeatureOut, ProfileOut, UserBrief, UserOut, UserProfileOut


class OrganisationOut(CamelModel):
    id: UUID
    code: str
    name: str
    country: str | None = None
    country_code: str
    region_code: str | None = None
    timezone: str
    matricule_prefix: str
    email_domain: str | None = None
    microsoft_tenant_id: str | None = None
    is_active: bool


class DepartmentOut(CamelModel):
    id: UUID
    code: str
    name: str
    is_active: bool
    manager: UserBrief | None = None
    teams_count: int


class TeamOut(CamelModel):
    id: UUID
    department_id: UUID
    code: str
    name: str
    is_active: bool
    members_count: int
    manager: UserBrief | None = None


class DepartmentListOut(CamelModel):
    data: list[DepartmentOut]


class TeamListOut(CamelModel):
    data: list[TeamOut]


class AuthContextOut(CamelModel):
    user: UserOut
    organisation: OrganisationOut
    profiles: list[UserProfileOut]
    active_profile: ProfileOut
    features: list[ProfileFeatureOut]


class LoginOut(CamelModel):
    access_token: str
    refresh_token: str | None = None
    token_type: str = "Bearer"
    expires_in: int


class MicrosoftConfigOut(CamelModel):
    client_id: str
    tenant_id: str
    redirect_uri: str
    scopes: list[str]
    email_domain: str | None = None
    authorization_endpoint: str
