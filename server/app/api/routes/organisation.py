from fastapi import APIRouter, Depends
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import ORG_SELECT, Principal, get_principal, require_codes
from app.core.errors import Conflict, NotFound, ValidationApiError
from app.db.session import commit, execute, fetch_one, get_db
from app.schemas.common import CamelModel
from app.schemas.organisation import OrganisationOut

router = APIRouter()


class OrganisationUpdateIn(CamelModel):
    name: str | None = None
    country: str | None = None
    country_code: str | None = None
    region_code: str | None = None
    timezone: str | None = None
    matricule_prefix: str | None = None
    email_domain: str | None = None
    microsoft_tenant_id: str | None = None
    is_active: bool | None = None


@router.get("/organisation", response_model=OrganisationOut)
def get_organisation(
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    organisation = fetch_one(db, ORG_SELECT)
    if organisation is None:
        raise NotFound("Organisation introuvable")
    return organisation


@router.patch("/organisation", response_model=OrganisationOut)
def update_organisation(
    payload: OrganisationUpdateIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_STRUCTURE")),
):
    organisation = fetch_one(db, ORG_SELECT)
    if organisation is None:
        raise NotFound("Organisation introuvable")
    fields = payload.model_dump(exclude_unset=True, exclude_none=True)
    if fields:
        if "email_domain" in fields and "@" in str(fields["email_domain"]):
            raise ValidationApiError("Le domaine email ne doit pas contenir '@'")
        sets = [f"{name} = :{name}" for name in fields]
        params = dict(fields)
        params["org_id"] = organisation["id"]
        try:
            execute(
                db,
                f"UPDATE organisation SET {', '.join(sets)}, updated_at = now() WHERE id = :org_id",
                params,
            )
        except IntegrityError as exc:
            db.rollback()
            raise Conflict("Valeur déjà utilisée") from exc
        commit(db)
    return fetch_one(db, ORG_SELECT)
