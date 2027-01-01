"""TM-127 telework decisions

Revision ID: 0001_tm127_telework
Revises:
Create Date: 2026-12-28
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0001_tm127_telework"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE telework_plan ADD COLUMN IF NOT EXISTS status VARCHAR(20) "
        "NOT NULL DEFAULT 'EN_ATTENTE'"
    )
    op.execute('ALTER TABLE telework_plan ADD COLUMN IF NOT EXISTS decided_by UUID REFERENCES "user"(id)')
    op.execute("ALTER TABLE telework_plan ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ")
    op.execute("ALTER TABLE telework_plan ADD COLUMN IF NOT EXISTS decision_reason TEXT")
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'telework_plan_status_check'
                  AND conrelid = 'telework_plan'::regclass
            ) THEN
                ALTER TABLE telework_plan
                    ADD CONSTRAINT telework_plan_status_check
                    CHECK (status IN ('EN_ATTENTE', 'APPROUVEE', 'REFUSEE'));
            END IF;
        END $$;
        """
    )
    op.execute(
        """
        UPDATE telework_plan
        SET status = 'APPROUVEE',
            decided_by = COALESCE(decided_by, validated_by),
            decided_at = COALESCE(decided_at, validated_at)
        WHERE validated_at IS NOT NULL AND status = 'EN_ATTENTE'
        """
    )
    op.execute(
        """
        INSERT INTO feature (code, label, module, scope) VALUES
            ('TELEWORK_VALIDATE_DEPT', 'Valider le télétravail du département', 'SCHEDULE', 'DEPARTMENT'),
            ('TELEWORK_VALIDATE_ALL',  'Valider tout le télétravail',           'SCHEDULE', 'ALL')
        ON CONFLICT (code) DO NOTHING
        """
    )
    op.execute(
        """
        INSERT INTO profile_feature (profile_id, feature_id)
        SELECT p.id, f.id
        FROM (VALUES
            ('MANAGER',  'TELEWORK_VALIDATE_TEAM'),
            ('DIRECTOR', 'TELEWORK_VALIDATE_DEPT'),
            ('HR',       'TELEWORK_VALIDATE_ALL'),
            ('CEO',      'TELEWORK_VALIDATE_ALL')
        ) AS mapping(profile_code, feature_code)
        JOIN profile p ON p.code = mapping.profile_code
        JOIN feature f ON f.code = mapping.feature_code
        ON CONFLICT DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DELETE FROM profile_feature
        WHERE feature_id IN (
            SELECT id FROM feature
            WHERE code IN ('TELEWORK_VALIDATE_DEPT', 'TELEWORK_VALIDATE_ALL')
        )
        """
    )
    op.execute("DELETE FROM feature WHERE code IN ('TELEWORK_VALIDATE_DEPT', 'TELEWORK_VALIDATE_ALL')")
    op.execute("ALTER TABLE telework_plan DROP COLUMN IF EXISTS decision_reason")
    op.execute("ALTER TABLE telework_plan DROP COLUMN IF EXISTS decided_at")
    op.execute("ALTER TABLE telework_plan DROP COLUMN IF EXISTS decided_by")
    op.execute("ALTER TABLE telework_plan DROP CONSTRAINT IF EXISTS telework_plan_status_check")
    op.execute("ALTER TABLE telework_plan DROP COLUMN IF EXISTS status")
