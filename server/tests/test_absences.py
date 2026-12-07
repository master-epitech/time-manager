def test_employee_requests_then_manager_approves(client, as_employee, as_manager):
    created = client.post(
        "/v1/me/absences",
        headers=as_employee,
        json={"typeId": 1, "startDate": "2026-12-14", "endDate": "2026-12-16", "reason": "congés"},
    )
    assert created.status_code == 201
    absence = created.json()
    assert absence["status"] == "EN_ATTENTE"
    assert absence["daysCount"] == 3
    assert absence["typeCode"] == "CP"

    approved = client.post(f"/v1/absences/{absence['id']}/approve", headers=as_manager)
    assert approved.status_code == 200
    assert approved.json()["status"] == "APPROUVEE"

    twice = client.post(f"/v1/absences/{absence['id']}/approve", headers=as_manager)
    assert twice.status_code == 409
    assert twice.json()["error"]["code"] == "INVALID_STATE"


def test_overlapping_request_is_refused(client, as_employee):
    first = client.post(
        "/v1/me/absences",
        headers=as_employee,
        json={"typeId": 1, "startDate": "2026-12-21", "endDate": "2026-12-23"},
    )
    assert first.status_code == 201
    overlap = client.post(
        "/v1/me/absences",
        headers=as_employee,
        json={"typeId": 1, "startDate": "2026-12-23", "endDate": "2026-12-24"},
    )
    assert overlap.status_code == 409
    assert overlap.json()["error"]["code"] == "ABSENCE_OVERLAP"


def test_weekend_days_are_not_counted(client, as_employee):
    response = client.post(
        "/v1/me/absences",
        headers=as_employee,
        json={"typeId": 1, "startDate": "2026-12-18", "endDate": "2026-12-22"},
    )
    assert response.status_code == 201
    # Vendredi 18 + lundi 21 + mardi 22 = 3 jours ouvrés.
    assert response.json()["daysCount"] == 3


def test_employee_cannot_cancel_approved_absence(client, as_employee, as_manager):
    created = client.post(
        "/v1/me/absences",
        headers=as_employee,
        json={"typeId": 1, "startDate": "2027-01-11", "endDate": "2027-01-12"},
    )
    absence_id = created.json()["id"]
    client.post(f"/v1/absences/{absence_id}/approve", headers=as_manager)
    response = client.delete(f"/v1/me/absences/{absence_id}", headers=as_employee)
    assert response.status_code == 409


def test_balance_tracks_approved_days(client, as_employee):
    response = client.get("/v1/me/leave-balances", params={"period": "2026"}, headers=as_employee)
    assert response.status_code == 200
    balances = response.json()["data"]
    cp = next(row for row in balances if row["typeCode"] == "CP")
    assert cp["totalDays"] == 25
    assert cp["remainingDays"] == cp["totalDays"] - cp["usedDays"]


def test_absence_without_balance_row_is_allowed(client, login):
    """Karim n'a pas de solde CP 2026 : la demande reste possible (règle non bloquante)."""
    headers = login("karim.benali@trinity-market.example")
    response = client.post(
        "/v1/me/absences",
        headers=headers,
        json={"typeId": 1, "startDate": "2026-12-28", "endDate": "2026-12-29"},
    )
    assert response.status_code == 201


def test_absence_types_are_listed(client, as_employee):
    response = client.get("/v1/absence-types", headers=as_employee)
    assert response.status_code == 200
    codes = {row["code"] for row in response.json()["data"]}
    assert {"CP", "RTT", "MALADIE"} <= codes
