from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_principal
from app.core.errors import NotFound
from app.db.session import commit, execute, fetch_all, fetch_one, get_db, scalar
from app.schemas.misc import NotificationListOut

router = APIRouter(prefix="/notifications")


@router.get("", response_model=NotificationListOut)
def list_notifications(
    unread_only: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    clause = " AND is_read = FALSE" if unread_only else ""
    rows = fetch_all(
        db,
        f"""SELECT id, type, title, message, is_read, read_at, created_at
            FROM notification
            WHERE user_id = :user_id{clause}
            ORDER BY created_at DESC
            LIMIT :limit OFFSET :offset""",
        {
            "user_id": principal.user_id,
            "limit": page_size,
            "offset": (page - 1) * page_size,
        },
    )
    unread = scalar(
        db,
        "SELECT count(*) FROM notification WHERE user_id = :user_id AND is_read = FALSE",
        {"user_id": principal.user_id},
    ) or 0
    return {"data": rows, "unread_count": unread}


@router.post("/{notification_id}/read", status_code=204)
def mark_read(
    notification_id: UUID,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    row = fetch_one(
        db,
        "SELECT id FROM notification WHERE id = :id AND user_id = :user_id",
        {"id": str(notification_id), "user_id": principal.user_id},
    )
    if row is None:
        raise NotFound("Notification introuvable")
    execute(
        db,
        """UPDATE notification SET is_read = TRUE, read_at = COALESCE(read_at, now())
           WHERE id = :id""",
        {"id": str(notification_id)},
    )
    commit(db)
    return Response(status_code=204)


@router.post("/read-all", status_code=204)
def mark_all_read(
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_principal),
):
    execute(
        db,
        """UPDATE notification SET is_read = TRUE, read_at = COALESCE(read_at, now())
           WHERE user_id = :user_id AND is_read = FALSE""",
        {"user_id": principal.user_id},
    )
    commit(db)
    return Response(status_code=204)
