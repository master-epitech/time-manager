import os
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy.engine import make_url

# Doit précéder tout import de l'application : settings est lu à l'import.
ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / ".env"
if ENV_FILE.exists():
    load_dotenv(ENV_FILE, override=False)

TEST_DB = "time_manager_test"
BASE_URL = make_url(
    os.environ.get(
        "DATABASE_URL",
        "postgresql+psycopg://timemanager:timemanager@localhost:5432/timemanager",
    )
)
os.environ["DATABASE_URL"] = BASE_URL.set(database=TEST_DB).render_as_string(hide_password=False)
os.environ["REDIS_URL"] = "redis://localhost:6379/15"
os.environ["ENV"] = "test"
os.environ["MS_AUTH_MODE"] = "fake"

import fakeredis  # noqa: E402
import psycopg  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.core import redis_client  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.session import engine, get_db  # noqa: E402
from app.main import app  # noqa: E402

SCHEMA_FILE = ROOT / "db" / "trinity_market_db-4.sql"
PASSWORD = "MotDePasse!2026"


def _connect_kwargs(database: str) -> dict:
    return {
        "host": BASE_URL.host or "localhost",
        "port": BASE_URL.port or 5432,
        "user": BASE_URL.username,
        "password": BASE_URL.password,
        "dbname": database,
    }


def _prepare_database() -> None:
    with psycopg.connect(**_connect_kwargs("postgres"), autocommit=True) as conn:
        exists = conn.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (TEST_DB,)
        ).fetchone()
        if not exists:
            conn.execute(f'CREATE DATABASE "{TEST_DB}"')

    with psycopg.connect(**_connect_kwargs(TEST_DB), autocommit=True) as conn:
        conn.execute("DROP SCHEMA IF EXISTS public CASCADE")
        conn.execute("CREATE SCHEMA public")
        conn.execute(SCHEMA_FILE.read_text())

    password_hash = hash_password(PASSWORD)
    with psycopg.connect(**_connect_kwargs(TEST_DB), autocommit=True) as conn:
        conn.execute(
            """UPDATE "user"
               SET password_hash = %s, must_change_password = FALSE, auth_provider = 'BOTH'
               WHERE is_deleted = FALSE""",
            (password_hash,),
        )


@pytest.fixture(scope="session", autouse=True)
def database():
    _prepare_database()
    yield


@pytest.fixture(autouse=True)
def redis():
    client = fakeredis.FakeRedis(decode_responses=True)
    redis_client.set_redis(client)
    yield client
    client.flushall()


@pytest.fixture
def db():
    connection = engine.connect()
    transaction = connection.begin()
    session = Session(bind=connection, join_transaction_mode="create_savepoint")
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


@pytest.fixture
def client(db):
    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def login(client):
    def _login(email: str, password: str = PASSWORD) -> dict:
        response = client.post("/v1/auth/login", json={"email": email, "password": password})
        assert response.status_code == 200, response.text
        return {"Authorization": f"Bearer {response.json()['accessToken']}"}

    return _login


@pytest.fixture
def as_employee(login):
    return login("lea.dubois@trinity-market.example")


@pytest.fixture
def as_manager(login):
    return login("karim.benali@trinity-market.example")


@pytest.fixture
def as_super_admin(login):
    return login("superadmin@trinity-market.example")


@pytest.fixture
def as_ceo(login):
    return login("pdg@trinity-market.example")
