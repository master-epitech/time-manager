from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Configuration lue depuis l'environnement (et `.env` en local)."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    env: str = "development"
    database_url: str = "postgresql+psycopg://tm:tm@localhost:5432/time_manager"
    redis_url: str = "redis://localhost:6379/0"

    jwt_secret: str = "dev-only-secret-change-me-please-32-bytes-minimum"
    jwt_algorithm: str = "HS256"
    jwt_issuer: str = "time-manager-api"
    jwt_audience: str = "time-manager-web"
    access_token_ttl_seconds: int = 15 * 60
    refresh_token_ttl_seconds: int = 8 * 3600

    cors_origins: str = "http://localhost:3000,http://localhost:5173"

    ms_auth_mode: str = "fake"
    ms_client_id: str = ""
    ms_tenant_id: str = "common"
    ms_redirect_uri: str = "http://localhost:3000/auth/callback"
    ms_client_secret: str = ""
    ms_scopes: str = "openid profile email User.Read"

    login_rate_limit_email: int = 5
    login_rate_limit_ip: int = 20
    login_rate_window_seconds: int = 900

    log_level: str = "INFO"

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def ms_scope_list(self) -> list[str]:
        return [scope.strip() for scope in self.ms_scopes.split(" ") if scope.strip()]

    def validate_runtime(self) -> None:
        """Refuse les configurations dangereuses en production."""
        if self.env != "production":
            return
        if self.ms_auth_mode != "real":
            raise RuntimeError("MS_AUTH_MODE=fake est interdit en production")
        if self.jwt_secret.startswith("dev-"):
            raise RuntimeError("JWT_SECRET de développement interdit en production")
        if self.ms_auth_mode == "real" and not self.ms_client_id:
            raise RuntimeError("MS_CLIENT_ID manquant en production")
        origins = self.cors_origin_list
        if not origins or "*" in origins:
            raise RuntimeError("CORS_ORIGINS doit lister le domaine réel en production (pas « * »)")
        if any("localhost" in origin or "127.0.0.1" in origin for origin in origins):
            raise RuntimeError("CORS_ORIGINS de développement (localhost) interdit en production")


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
