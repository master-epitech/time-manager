from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.api.deps import Principal, require_codes
from app.core.errors import NotFound
from app.db.session import commit, execute, fetch_all, fetch_one, get_db
from app.schemas.common import CamelModel
from app.schemas.misc import ConfigEntryOut, ConfigListOut

router = APIRouter(prefix="/config")

DEFAULTS = [
    ("SESSION_MAX_MINUTES", "960", "POINTAGE", "Durée max d'une session (min)"),
    ("CLOCK_MIN_GAP_SEC", "60", "POINTAGE", "Écart minimal entre deux pointages"),
    ("CORRECTION_WINDOW_DAYS", "30", "POINTAGE", "Délai max pour corriger un pointage"),
    ("KPI_MIN_MEMBERS", "3", "KPI", "Seuil de k-anonymat des KPI de groupe"),
    ("JWT_EXPIRY_HOURS", "12", "AUTH", "Durée de vie du JWT"),
    ("DEFAULT_COUNTRY", "FR", "GENERAL", "Pays par défaut"),
]


class ConfigIn(CamelModel):
    value: str
    module: str | None = None
    description: str | None = None


class ConfigItemIn(ConfigIn):
    config_key: str


class ConfigBulkIn(CamelModel):
    items: list[ConfigItemIn]


def _get_entry(db: Session, key: str) -> dict:
    row = fetch_one(
        db,
        "SELECT config_key, value, module, description FROM app_config WHERE config_key = :key AND is_deleted = FALSE",
        {"key": key},
    )
    if row is None:
        raise NotFound("Paramètre introuvable")
    return row


@router.get("", response_model=ConfigListOut)
def list_config(
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_CONFIG")),
):
    rows = fetch_all(
        db,
        """SELECT config_key, value, module, description FROM app_config
           WHERE is_deleted = FALSE ORDER BY module NULLS LAST, config_key""",
    )
    return {"data": rows}


@router.put("/{config_key}", response_model=ConfigEntryOut)
def set_config(
    config_key: str,
    payload: ConfigIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_CONFIG")),
):
    execute(
        db,
        """INSERT INTO app_config (config_key, value, module, description)
           VALUES (:key, :value, :module, :description)
           ON CONFLICT (config_key) DO UPDATE
           SET value = :value,
               module = COALESCE(:module, app_config.module),
               description = COALESCE(:description, app_config.description),
               is_deleted = FALSE,
               deleted_at = NULL,
               updated_at = now()""",
        {
            "key": config_key,
            "value": payload.value,
            "module": payload.module,
            "description": payload.description,
        },
    )
    commit(db)
    return _get_entry(db, config_key)


@router.put("", response_model=ConfigListOut)
def set_config_bulk(
    payload: ConfigBulkIn,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_CONFIG")),
):
    for item in payload.items:
        execute(
            db,
            """INSERT INTO app_config (config_key, value, module, description)
               VALUES (:key, :value, :module, :description)
               ON CONFLICT (config_key) DO UPDATE
               SET value = :value,
                   module = COALESCE(:module, app_config.module),
                   description = COALESCE(:description, app_config.description),
                   is_deleted = FALSE,
                   deleted_at = NULL,
                   updated_at = now()""",
            {
                "key": item.config_key,
                "value": item.value,
                "module": item.module,
                "description": item.description,
            },
        )
    commit(db)
    rows = fetch_all(
        db,
        """SELECT config_key, value, module, description FROM app_config
           WHERE is_deleted = FALSE ORDER BY config_key""",
    )
    return {"data": rows}


@router.post("/reset", status_code=204)
def reset_config(
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_CONFIG")),
):
    execute(db, "DELETE FROM app_config")
    for key, value, module, description in DEFAULTS:
        execute(
            db,
            """INSERT INTO app_config (config_key, value, module, description)
               VALUES (:key, :value, :module, :description)""",
            {"key": key, "value": value, "module": module, "description": description},
        )
    commit(db)
    return Response(status_code=204)


@router.delete("/{config_key}", status_code=204)
def delete_config(
    config_key: str,
    db: Session = Depends(get_db),
    principal: Principal = Depends(require_codes("ADMIN_MANAGE_CONFIG")),
):
    row = fetch_one(
        db, "SELECT id FROM app_config WHERE config_key = :key AND is_deleted = FALSE", {"key": config_key}
    )
    if row is None:
        raise NotFound("Paramètre introuvable")
    execute(
        db,
        """UPDATE app_config SET is_deleted = TRUE, deleted_at = now(), updated_at = now()
           WHERE config_key = :key""",
        {"key": config_key},
    )
    commit(db)
    return Response(status_code=204)
