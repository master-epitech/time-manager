"""TM-128 user anonymization and audit log

Revision ID: 0002_tm128_anonymize
Revises: 0001_tm127_telework
Create Date: 2026-12-28
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0002_tm128_anonymize"
down_revision: Union[str, Sequence[str], None] = "0001_tm127_telework"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute('ALTER TABLE "user" ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ')
    op.execute(
        """
        DO $$
        DECLARE c RECORD;
        BEGIN
            FOR c IN
                SELECT conname FROM pg_constraint
                WHERE conrelid = '"user"'::regclass
                  AND contype = 'c'
                  AND pg_get_constraintdef(oid) ILIKE '%auth_provider%'
            LOOP
                EXECUTE format('ALTER TABLE "user" DROP CONSTRAINT %I', c.conname);
            END LOOP;
            ALTER TABLE "user"
                ADD CONSTRAINT user_auth_credentials_check
                CHECK (auth_provider = 'MICROSOFT' OR password_hash IS NOT NULL OR anonymized_at IS NOT NULL);
        END $$;
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION fn_validate_user_email_domain()
        RETURNS trigger AS $$
        DECLARE
            v_domain TEXT;
        BEGIN
            IF NEW.anonymized_at IS NOT NULL THEN
                RETURN NEW;
            END IF;
            SELECT email_domain INTO v_domain FROM organisation LIMIT 1;
            IF v_domain IS NOT NULL
               AND lower(split_part(NEW.email, '@', 2)) <> lower(v_domain) THEN
                RAISE EXCEPTION 'EMAIL_DOMAIN_NOT_ALLOWED';
            END IF;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS audit_log (
            id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            actor_user_id   UUID REFERENCES "user"(id),
            action          VARCHAR(100) NOT NULL,
            target_user_id  UUID,
            occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
            metadata        JSONB NOT NULL DEFAULT '{}'::jsonb
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_audit_log_occurred_at ON audit_log(occurred_at DESC)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_user_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_audit_log_target ON audit_log(target_user_id)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS audit_log")
    op.execute(
        """
        CREATE OR REPLACE FUNCTION fn_validate_user_email_domain()
        RETURNS trigger AS $$
        DECLARE
            v_domain TEXT;
        BEGIN
            SELECT email_domain INTO v_domain FROM organisation LIMIT 1;
            IF v_domain IS NOT NULL
               AND lower(split_part(NEW.email, '@', 2)) <> lower(v_domain) THEN
                RAISE EXCEPTION 'EMAIL_DOMAIN_NOT_ALLOWED';
            END IF;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        DO $$
        DECLARE c RECORD;
        BEGIN
            FOR c IN
                SELECT conname FROM pg_constraint
                WHERE conrelid = '"user"'::regclass
                  AND contype = 'c'
                  AND pg_get_constraintdef(oid) ILIKE '%auth_provider%'
            LOOP
                EXECUTE format('ALTER TABLE "user" DROP CONSTRAINT %I', c.conname);
            END LOOP;
            ALTER TABLE "user"
                ADD CONSTRAINT user_auth_provider_check
                CHECK (auth_provider = 'MICROSOFT' OR password_hash IS NOT NULL);
        END $$;
        """
    )
    op.execute('ALTER TABLE "user" DROP COLUMN IF EXISTS anonymized_at')
