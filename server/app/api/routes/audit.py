from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import Principal, require_codes
from app.db.session import fetch_all, get_db, scalar
from app.schemas.common import page_meta
from app.schemas.misc import AuditLogPageOut

router = APIRouter()

AUDIT_SELECT = """
SELECT a.id, a.action, a.target_user_id, a.occurred_at, a.metadata,
       u.id AS actor_id, u.first_name AS actor_first_name, u.last_name AS actor_last_name,
       u.email AS actor_email, u.matricule AS actor_matricule, u.status AS actor_status,
       u.is_active AS actor_is_active
FROM audit_log a
JOIN "user" u ON u.id = a.actor_user_id
WHERE TRUE
"""


def audit_row(row: dict) -> dict:
    result = dict(row)
    result["actor"] = {
        "id": result.pop("actor_id"),
        "first_name": result.pop("actor_first_name"),
        "last_name": result.pop("actor_last_name"),
        "email": result.pop("actor_email"),
        "matricule": result.pop("actor_matricule"),
        "status": result.pop("actor_status"),
        "is_active": result.pop("actor_is_active"),
    }
    result["metadata"] = result.get("metadata") or {}
    return result


@router.get("/audit-logs", response_model=AuditLogPageOut)
def list_audit_logs(
    action: str | None = None,
    actor_id: UUID | None = None,
    target_user_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_USERS")),
):
    params: dict = {}
    clauses = ["TRUE"]
    if action:
        clauses.append("a.action = :action")
        params["action"] = action
    if actor_id:
        clauses.append("a.actor_user_id = :actor_id")
        params["actor_id"] = str(actor_id)
    if target_user_id:
        clauses.append("a.target_user_id = :target_user_id")
        params["target_user_id"] = str(target_user_id)
    if date_from:
        clauses.append("a.occurred_at::date >= :date_from")
        params["date_from"] = date_from
    if date_to:
        clauses.append("a.occurred_at::date <= :date_to")
        params["date_to"] = date_to
    where = " AND ".join(clauses)
    total = scalar(db, f"SELECT count(*) FROM ({AUDIT_SELECT} AND {where}) sub", params) or 0
    params.update({"limit": page_size, "offset": (page - 1) * page_size})
    rows = fetch_all(
        db,
        f"{AUDIT_SELECT} AND {where} ORDER BY a.occurred_at DESC, a.id DESC LIMIT :limit OFFSET :offset",
        params,
    )
    return {"data": [audit_row(row) for row in rows], "meta": page_meta(page, page_size, total)}
