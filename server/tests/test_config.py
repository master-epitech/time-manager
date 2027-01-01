import pytest

from app.core.config import Settings

PRODUCTION = {
    "env": "production",
    "ms_auth_mode": "real",
    "ms_client_id": "client-id",
    "jwt_secret": "a-production-secret-of-at-least-32-bytes",
    "cors_origins": "https://time-manager.example",
}


def test_production_accepts_real_domain():
    Settings(**PRODUCTION).validate_runtime()


@pytest.mark.parametrize(
    "cors_origins",
    ["*", "", "https://time-manager.example,*", "http://localhost:3000,http://localhost:5173"],
)
def test_production_refuses_open_or_development_cors(cors_origins):
    with pytest.raises(RuntimeError, match="CORS_ORIGINS"):
        Settings(**{**PRODUCTION, "cors_origins": cors_origins}).validate_runtime()


def test_development_keeps_localhost_cors():
    Settings(env="development").validate_runtime()
