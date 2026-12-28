from sqlalchemy import text

LEA_ID = "55555555-5555-5555-5555-555555555506"
YANIS_ID = "55555555-5555-5555-5555-555555555507"
LEA_EMAIL = "lea.dubois@trinity-market.example"
SUPER_ADMIN_ID = "55555555-5555-5555-5555-555555555501"
PASSWORD = "MotDePasse!2026"


def _scalar(db, sql, params=None):
    return db.execute(text(sql), params or {}).scalar()


def test_anonymize_active_account_is_refused_and_requires_rights(
    client, as_manager, as_super_admin
):
    forbidden = client.post(
        f"/v1/users/{LEA_ID}/anonymize", headers=as_manager
    )
    assert forbidden.status_code == 403

    active = client.post(
        f"/v1/users/{LEA_ID}/anonymize", headers=as_super_admin
    )
    assert active.status_code == 409
    assert active.json()["error"]["code"] == "INVALID_STATE"


def test_anonymize_deactivated_account_cleans_identity_and_keeps_hours(
    client, db, as_super_admin, as_ceo, as_manager
):
    logged = client.post(
        "/v1/auth/login", json={"email": LEA_EMAIL, "password": PASSWORD}
    )
    assert logged.status_code == 200
    refresh_token = logged.json()["refreshToken"]

    client.patch(
        f"/v1/users/{LEA_ID}", headers=as_super_admin, json={"phone": "0601020304"}
    )
    db.execute(
        text(
            """INSERT INTO notification (user_id, type, title, message, data)
               VALUES (:user_id, 'TEST', 'Ancienne adresse', :message, '{}'::jsonb)"""
        ),
        {"user_id": SUPER_ADMIN_ID, "message": f"Contacter {LEA_EMAIL}"},
    )
    db.commit()

    deactivated = client.post(
        f"/v1/users/{LEA_ID}/deactivate", headers=as_super_admin
    )
    assert deactivated.status_code == 204

    response = client.post(f"/v1/users/{LEA_ID}/anonymize", headers=as_super_admin)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == LEA_ID
    assert body["isAnonymized"] is True
    assert body["firstName"] == "Ancien"
    assert body["lastName"] == "salarié"
    assert body["email"].startswith("anonyme-") and body["email"].endswith("@invalid")
    assert body["matricule"].startswith("ANON-")
    assert body["phone"] is None
    assert body["profileCodes"] == []
    assert body["departmentId"] is None
    assert body["teamId"] is None
    assert body["isActive"] is False

    # Connexion et rafraîchissement impossibles.
    assert (
        client.post(
            "/v1/auth/login", json={"email": LEA_EMAIL, "password": PASSWORD}
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/v1/auth/refresh", json={"refreshToken": refresh_token}
        ).status_code
        == 401
    )

    # L'ancienne identité n'apparaît plus dans les tables indexées.
    assert _scalar(db, 'SELECT count(*) FROM "user" WHERE lower(email) = :email', {"email": LEA_EMAIL}) == 0
    assert _scalar(db, 'SELECT count(*) FROM "user" WHERE id = :id', {"id": LEA_ID}) == 1
    assert _scalar(db, "SELECT count(*) FROM notification WHERE user_id = :id", {"id": LEA_ID}) == 0
    assert _scalar(
        db,
        """SELECT count(*) FROM notification
           WHERE position(lower(:email) IN lower(COALESCE(title, '') || ' ' || COALESCE(message, '') || ' ' || COALESCE(data::text, ''))) > 0
              OR position(lower('Léa') IN lower(COALESCE(title, '') || ' ' || COALESCE(message, '') || ' ' || COALESCE(data::text, ''))) > 0
              OR position(lower('Dubois') IN lower(COALESCE(title, '') || ' ' || COALESCE(message, '') || ' ' || COALESCE(data::text, ''))) > 0""",
        {"email": LEA_EMAIL},
    ) == 0

    # Profils, affectations et textes libres nettoyés.
    assert _scalar(
        db,
        "SELECT count(*) FROM user_profile WHERE user_id = :id AND end_date IS NULL",
        {"id": LEA_ID},
    ) == 0
    assert _scalar(
        db,
        "SELECT count(*) FROM user_assignment WHERE user_id = :id AND end_date IS NULL",
        {"id": LEA_ID},
    ) == 0
    absence = db.execute(
        text("SELECT reason, decision_reason, is_deleted FROM absence WHERE id = 'aa000000-0000-0000-0000-000000000001'")
    ).mappings().one()
    assert absence["reason"] is None
    assert absence["decision_reason"] is None
    assert absence["is_deleted"] is True
    anomaly = db.execute(
        text("SELECT employee_comment, detail FROM anomaly WHERE id = 'ad000000-0000-0000-0000-000000000001'")
    ).mappings().one()
    assert anomaly["employee_comment"] is None
    assert anomaly["detail"] is None

    # Les heures et absences restent rattachées au compte anonymisé.
    assert _scalar(db, "SELECT count(*) FROM clock_event WHERE user_id = :id", {"id": LEA_ID}) >= 4
    assert _scalar(db, "SELECT count(*) FROM absence WHERE user_id = :id", {"id": LEA_ID}) >= 1
    assert _scalar(db, "SELECT count(*) FROM anomaly WHERE user_id = :id", {"id": LEA_ID}) >= 1

    events = client.get(
        "/v1/clock-events", params={"scope": "ALL"}, headers=as_ceo
    )
    assert events.status_code == 200
    anonymized_events = [row for row in events.json()["data"] if row["userId"] == LEA_ID]
    assert anonymized_events
    assert anonymized_events[0]["user"]["firstName"] == "Ancien"
    assert anonymized_events[0]["user"]["lastName"] == "salarié"

    dashboard = client.get("/v1/dashboard/organisation", headers=as_ceo)
    assert dashboard.status_code == 200

    # Audit : qui, quand, cible, sans l'ancienne identité.
    audit = client.get(
        "/v1/audit-logs",
        params={"action": "USER_ANONYMIZED", "target_user_id": LEA_ID},
        headers=as_super_admin,
    )
    assert audit.status_code == 200
    entries = audit.json()["data"]
    assert len(entries) == 1
    entry = entries[0]
    assert entry["action"] == "USER_ANONYMIZED"
    assert entry["targetUserId"] == LEA_ID
    assert entry["actor"]["id"] == SUPER_ADMIN_ID
    assert entry["occurredAt"]
    assert entry["metadata"] == {}
    assert "lea.dubois" not in audit.text
    assert "Dubois" not in audit.text

    assert client.get("/v1/audit-logs", headers=as_ceo).status_code == 403
    assert client.get("/v1/audit-logs", headers=as_manager).status_code == 403

    # Irréversibilité et compte gelé.
    assert (
        client.post(f"/v1/users/{LEA_ID}/anonymize", headers=as_super_admin).status_code
        == 409
    )
    assert (
        client.post(f"/v1/users/{LEA_ID}/activate", headers=as_super_admin).status_code
        == 409
    )
    assert (
        client.patch(
            f"/v1/users/{LEA_ID}",
            headers=as_super_admin,
            json={"firstName": "Léa"},
        ).status_code
        == 409
    )


def test_anonymized_identifiers_are_unique_across_accounts(client, as_super_admin):
    for user_id in (LEA_ID, YANIS_ID):
        assert (
            client.post(f"/v1/users/{user_id}/deactivate", headers=as_super_admin).status_code
            == 204
        )
    first = client.post(f"/v1/users/{LEA_ID}/anonymize", headers=as_super_admin)
    second = client.post(f"/v1/users/{YANIS_ID}/anonymize", headers=as_super_admin)
    assert first.status_code == 200 and second.status_code == 200
    assert first.json()["email"] != second.json()["email"]
    assert first.json()["matricule"] != second.json()["matricule"]
