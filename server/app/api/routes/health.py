from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core import redis_client
from app.db.session import get_db
from app.schemas.misc import HealthOut

router = APIRouter()


@router.get("/health", response_model=HealthOut)
def health(db: Session = Depends(get_db)):
    database_ok = True
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        database_ok = False

    redis_ok = True
    try:
        redis_client.ping()
    except Exception:
        redis_ok = False

    status = "ok" if database_ok and redis_ok else "degraded"
    return HealthOut(status=status, version="1.0.0")
