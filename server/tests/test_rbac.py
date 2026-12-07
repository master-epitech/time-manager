def test_request_without_token_is_rejected(client):
    response = client.get("/v1/users")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "UNAUTHENTICATED"


def test_invalid_token_is_rejected(client):
    response = client.get("/v1/auth/me", headers={"Authorization": "Bearer not-a-jwt"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_TOKEN"


def test_employee_cannot_list_users(client, as_employee):
    response = client.get("/v1/users", headers=as_employee)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "FORBIDDEN"


def test_employee_cannot_read_team_clock_events(client, as_employee):
    response = client.get("/v1/clock-events", params={"scope": "TEAM"}, headers=as_employee)
    assert response.status_code == 403


def test_manager_can_read_team_but_not_all(client, as_manager):
    team = client.get("/v1/clock-events", params={"scope": "TEAM"}, headers=as_manager)
    assert team.status_code == 200
    every = client.get("/v1/clock-events", params={"scope": "ALL"}, headers=as_manager)
    assert every.status_code == 403


def test_manager_cannot_use_admin_endpoints(client, as_manager):
    response = client.get("/v1/users/55555555-5555-5555-5555-555555555506", headers=as_manager)
    assert response.status_code == 403


def test_manager_cannot_approve_absence_outside_team(client, login):
    """Sofia gère IT-PLAT : elle ne doit pas pouvoir approuver l'absence de Léa (CS-N1)."""
    sofia = login("sofia.lopez@trinity-market.example")
    response = client.post(
        "/v1/absences/aa000000-0000-0000-0000-000000000001/approve",
        headers=sofia,
    )
    assert response.status_code == 403


def test_manager_cannot_validate_event_outside_team(client, login):
    sofia = login("sofia.lopez@trinity-market.example")
    response = client.post(
        "/v1/clock-events/ac000000-0000-0000-0000-000000000003/validate",
        headers=sofia,
        json={"note": "hors périmètre"},
    )
    assert response.status_code == 403


def test_scope_self_is_available_to_every_employee(client, as_employee):
    response = client.get("/v1/clock-events", params={"scope": "SELF"}, headers=as_employee)
    assert response.status_code == 200
    for row in response.json()["data"]:
        assert row["userId"] == "55555555-5555-5555-5555-555555555506"


def test_unknown_resource_returns_404(client, as_super_admin):
    response = client.get("/v1/users/00000000-0000-0000-0000-000000000000", headers=as_super_admin)
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"
