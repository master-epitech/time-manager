from collections.abc import Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings

engine = create_engine(settings.database_url, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    with SessionLocal() as db:
        yield db


def fetch_all(db: Session, sql: str, params: dict | None = None) -> list[dict]:
    result = db.execute(text(sql), params or {})
    return [dict(row._mapping) for row in result]


def fetch_one(db: Session, sql: str, params: dict | None = None) -> dict | None:
    result = db.execute(text(sql), params or {}).first()
    return dict(result._mapping) if result else None


def scalar(db: Session, sql: str, params: dict | None = None):
    return db.execute(text(sql), params or {}).scalar()


def execute(db: Session, sql: str, params: dict | None = None):
    return db.execute(text(sql), params or {})


def commit(db: Session) -> None:
    db.commit()
