YANIS = "yanis.petit@trinity-market.example"


def test_punch_state_machine(client, login):
    headers = login(YANIS)

    first = client.post("/v1/me/clock-events", headers=headers, json={"type": "ENTREE"})
    assert first.status_code == 201
    assert first.json()["type"] == "ENTREE"
    assert first.json()["workMode"] in ("BUREAU", "REMOTE")

    duplicate = client.post("/v1/me/clock-events", headers=headers, json={"type": "ENTREE"})
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "POINTAGE_ALREADY_OPEN"

    closing = client.post("/v1/me/clock-events", headers=headers, json={"type": "SORTIE"})
    assert closing.status_code == 201

    again = client.post("/v1/me/clock-events", headers=headers, json={"type": "SORTIE"})
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "POINTAGE_NO_OPEN_SESSION"


def test_punch_rejects_unknown_type(client, login):
    headers = login(YANIS)
    response = client.post("/v1/me/clock-events", headers=headers, json={"type": "PAUSE"})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_sessions_are_derived_from_events(client, as_employee):
    response = client.get("/v1/me/clock-sessions", headers=as_employee)
    assert response.status_code == 200
    sessions = response.json()["data"]
    assert sessions
    assert {"workDate", "entryAt", "status"} <= set(sessions[0])


def test_manager_validates_team_event_once(client, as_manager):
    event_id = "ac000000-0000-0000-0000-000000000003"
    first = client.post(f"/v1/clock-events/{event_id}/validate", headers=as_manager, json={"note": "ok"})
    assert first.status_code == 200
    assert first.json()["status"] == "VALIDE"
    assert first.json()["validatedAt"]

    second = client.post(f"/v1/clock-events/{event_id}/validate", headers=as_manager, json={"note": "ok"})
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "INVALID_STATE"


def test_batch_validation_reports_counts(client, as_manager):
    response = client.post(
        "/v1/clock-events/validate-batch",
        headers=as_manager,
        json={"eventIds": ["ac000000-0000-0000-0000-000000000003"], "decision": "REJETER", "note": "lot"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body == {"validated": 0, "rejected": 1, "skipped": 0}


def test_export_returns_csv(client, as_ceo):
    response = client.get("/v1/exports/clock-events", params={"scope": "ALL"}, headers=as_ceo)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert "userId" in response.text
