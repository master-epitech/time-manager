"""Installe un mot de passe de démonstration sur les comptes du seed.

Usage :
    docker compose exec api python -m scripts.seed_dev
    # ou en local
    uv run python -m scripts.seed_dev

Les hashes du fichier SQL de référence sont des placeholders : sans ce script,
aucune connexion par mot de passe n'est possible.
"""

from sqlalchemy import text

from app.core.security import hash_password
from app.db.session import SessionLocal

PASSWORD = "MotDePasse!2026"

MATRIX_SQL = """
SELECT u.email,
       u.first_name || ' ' || u.last_name AS name,
       COALESCE((
           SELECT string_agg(p.code, ', ' ORDER BY up.order_priority)
           FROM user_profile up
           JOIN profile p ON p.id = up.profile_id
           WHERE up.user_id = u.id AND up.end_date IS NULL
             AND up.is_active AND up.is_deleted = FALSE
       ), '-') AS profiles,
       COALESCE(d.name, '-') AS department,
       COALESCE(t.name, '-') AS team
FROM "user" u
LEFT JOIN LATERAL (
    SELECT ua.department_id, ua.team_id
    FROM user_assignment ua
    WHERE ua.user_id = u.id AND ua.is_primary
      AND ua.end_date IS NULL AND ua.is_deleted = FALSE
    ORDER BY ua.start_date DESC
    LIMIT 1
) ua ON TRUE
LEFT JOIN department d ON d.id = ua.department_id
LEFT JOIN team t ON t.id = ua.team_id
WHERE u.is_deleted = FALSE
ORDER BY u.email
"""


def main() -> None:
    password_hash = hash_password(PASSWORD)
    with SessionLocal() as db:
        result = db.execute(
            text(
                """UPDATE "user"
                   SET password_hash = :hash,
                       must_change_password = FALSE,
                       auth_provider = 'BOTH',
                       updated_at = now()
                   WHERE is_deleted = FALSE"""
            ),
            {"hash": password_hash},
        )
        db.commit()
        rows = db.execute(text(MATRIX_SQL)).mappings().all()

    print(f"Mot de passe de démo : {PASSWORD}")
    print(f"Comptes mis à jour   : {result.rowcount}")
    print()
    print(f"{'EMAIL':42} {'NOM':22} {'PROFILS':28} {'DÉPARTEMENT':22} ÉQUIPE")
    print("-" * 140)
    for row in rows:
        print(
            f"{row['email']:42} {row['name']:22} {row['profiles']:28} "
            f"{row['department']:22} {row['team']}"
        )


if __name__ == "__main__":
    main()
