import uuid


def test_pagination_envelope(client, as_super_admin):
    response = client.get("/v1/users", params={"page": 1, "page_size": 5}, headers=as_super_admin)
    assert response.status_code == 200
    body = response.json()
    assert len(body["data"]) <= 5
    assert body["meta"]["page"] == 1
    assert body["meta"]["pageSize"] == 5
    assert body["meta"]["total"] >= 10
    assert body["meta"]["totalPages"] >= 1


def test_page_size_is_capped(client, as_super_admin):
    response = client.get("/v1/users", params={"page_size": 500}, headers=as_super_admin)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_error_details_use_camel_case_fields(client, as_super_admin):
    response = client.post("/v1/departments", headers=as_super_admin, json={"code": "X"})
    assert response.status_code == 400
    body = response.json()
    assert body["error"]["code"] == "VALIDATION_ERROR"
    assert body["error"]["details"]
    assert "field" in body["error"]["details"][0]


def test_ceo_can_read_every_dashboard(client, as_ceo):
    for path, params in [
        ("/v1/dashboard/me", {}),
        ("/v1/dashboard/organisation", {}),
        ("/v1/dashboard/team", {"team_id": "44444444-4444-4444-4444-444444444441"}),
        ("/v1/dashboard/department", {"department_id": "33333333-3333-3333-3333-333333333333"}),
    ]:
        response = client.get(path, params=params, headers=as_ceo)
        assert response.status_code == 200, (path, response.text)
        body = response.json()
        assert {"headcount", "presenceRate", "anomalyCount", "anonymized"} <= set(body)
        assert "from" in body and "to" in body


def test_read_endpoints_never_return_500(client, as_ceo):
    paths = [
        "/v1/users",
        "/v1/profiles",
        "/v1/features",
        "/v1/organisation",
        "/v1/departments",
        "/v1/teams",
        "/v1/work-schedules",
        "/v1/public-holidays",
        "/v1/config",
        "/v1/notifications",
        "/v1/clock-events?scope=ALL",
        "/v1/clock-events/to-validate?scope=ALL",
        "/v1/absences?scope=ALL",
        "/v1/leave-balances?period=2026",
        "/v1/anomalies?scope=ALL",
        "/v1/corrections?scope=ALL",
        "/v1/me/planning",
        "/v1/me/anomalies",
        "/v1/me/corrections",
        "/v1/me/telework",
        "/v1/me/work-schedule",
    ]
    for path in paths:
        response = client.get(path, headers=as_ceo)
        assert response.status_code < 500, (path, response.status_code, response.text)


def test_notifications_envelope(client, as_employee):
    response = client.get("/v1/notifications", headers=as_employee)
    assert response.status_code == 200
    body = response.json()
    assert "data" in body and "unreadCount" in body


def test_soft_deleted_department_is_hidden(client, as_super_admin):
    created = client.post("/v1/departments", headers=as_super_admin, json={"code": "TMP", "name": "Temporaire"})
    assert created.status_code == 201
    department_id = created.json()["id"]
    assert client.delete(f"/v1/departments/{department_id}", headers=as_super_admin).status_code == 204
    listed = client.get("/v1/departments", headers=as_super_admin).json()["data"]
    assert department_id not in {row["id"] for row in listed}


def test_profile_creation_and_feature_assignment(client, as_super_admin):
    created = client.post(
        "/v1/profiles",
        headers=as_super_admin,
        json={"code": f"AUDIT_{uuid.uuid4().hex[:6]}", "label": "Auditeur", "hierarchyLevel": 4},
    )
    assert created.status_code == 201
    code = created.json()["code"]
    updated = client.put(
        f"/v1/profiles/{code}/features",
        headers=as_super_admin,
        json={"features": ["KPI_READ_ALL", "POINTAGE_READ_ALL"]},
    )
    assert updated.status_code == 200
    assert {row["code"] for row in updated.json()["data"]} == {"KPI_READ_ALL", "POINTAGE_READ_ALL"}


def test_hr_can_create_absence_type_without_id_collision(client, login):
    """Le seed insère des ids explicites : la création ne doit pas réutiliser id=1."""
    hr = login("nadia.roux@trinity-market.example")
    response = client.post(
        "/v1/absence-types", headers=hr, json={"code": "RECUP_T", "label": "Récupération"}
    )
    assert response.status_code == 201
    assert response.json()["id"] > 6


def test_hr_can_upsert_leave_balance(client, login):
    hr = login("nadia.roux@trinity-market.example")
    response = client.put(
        "/v1/users/55555555-5555-5555-5555-555555555506/leave-balances/2",
        headers=hr,
        json={"period": "2026", "acquiredDays": 10, "adjustmentDays": 1},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["totalDays"] == 11.0
    assert body["typeCode"] == "RTT"
