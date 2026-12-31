LEA_ID = "55555555-5555-5555-5555-555555555506"
KARIM_ID = "55555555-5555-5555-5555-555555555505"
YANIS_ID = "55555555-5555-5555-5555-555555555507"
YANIS_PLAN_ID = "ab000000-0000-0000-0000-000000000001"


def test_manager_lists_only_pending_team_requests(client, as_employee, as_manager, login):
    created = client.post(
        "/v1/me/telework",
        headers=as_employee,
        json={
            "isoWeekday": 1,
            "startDate": "2027-01-04",
            "endDate": "2027-01-04",
        },
    )
    assert created.status_code == 201
    plan = created.json()
    assert plan["status"] == "EN_ATTENTE"
    assert plan["user"]["id"] == LEA_ID

    yanis = login("yanis.petit@trinity-market.example")
    other = client.post(
        "/v1/me/telework",
        headers=yanis,
        json={"isoWeekday": 2, "startDate": "2027-01-05", "endDate": "2027-01-05"},
    )
    assert other.status_code == 201

    listed = client.get(
        "/v1/telework",
        params={"scope": "TEAM", "status": "EN_ATTENTE"},
        headers=as_manager,
    )
    assert listed.status_code == 200
    body = listed.json()
    assert body["meta"]["total"] == 1
    assert body["data"][0]["id"] == plan["id"]
    assert body["data"][0]["status"] == "EN_ATTENTE"
    assert body["data"][0]["user"]["firstName"] == "Léa"
    assert all(row["user"]["id"] != YANIS_ID for row in body["data"])

    forbidden_scope = client.get(
        "/v1/telework", params={"scope": "ALL"}, headers=as_manager
    )
    assert forbidden_scope.status_code == 403

    employee_list = client.get(
        "/v1/telework", params={"scope": "TEAM"}, headers=as_employee
    )
    assert employee_list.status_code == 403

    out_of_team = client.post(
        f"/v1/telework/{other.json()['id']}/reject",
        headers=as_manager,
        json={"reason": "hors équipe"},
    )
    assert out_of_team.status_code == 403


def test_manager_rejects_pending_request_with_reason(client, as_employee, as_manager):
    created = client.post(
        "/v1/me/telework",
        headers=as_employee,
        json={"isoWeekday": 1, "startDate": "2027-01-04", "endDate": "2027-02-01"},
    )
    plan_id = created.json()["id"]

    rejected = client.post(
        f"/v1/telework/{plan_id}/reject",
        headers=as_manager,
        json={"reason": "Trop de jours d'affilée"},
    )
    assert rejected.status_code == 200
    body = rejected.json()
    assert body["status"] == "REFUSEE"
    assert body["decisionReason"] == "Trop de jours d'affilée"
    assert body["decidedBy"] == KARIM_ID
    assert body["decidedAt"]
    assert body["validatedAt"] is None

    mine = client.get("/v1/me/telework", headers=as_employee)
    assert mine.status_code == 200
    row = next(item for item in mine.json()["data"] if item["id"] == plan_id)
    assert row["status"] == "REFUSEE"
    assert row["decisionReason"] == "Trop de jours d'affilée"

    again = client.post(f"/v1/telework/{plan_id}/reject", headers=as_manager)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "INVALID_STATE"

    approve_after_reject = client.post(
        f"/v1/telework/{plan_id}/validate", headers=as_manager
    )
    assert approve_after_reject.status_code == 409


def test_reject_without_reason_is_allowed(client, as_employee, as_manager):
    created = client.post(
        "/v1/me/telework",
        headers=as_employee,
        json={"isoWeekday": 2, "startDate": "2027-01-05", "endDate": "2027-01-05"},
    )
    response = client.post(
        f"/v1/telework/{created.json()['id']}/reject", headers=as_manager
    )
    assert response.status_code == 200
    assert response.json()["status"] == "REFUSEE"
    assert response.json()["decisionReason"] is None


def test_validated_request_cannot_be_rejected(client, as_employee, as_manager):
    created = client.post(
        "/v1/me/telework",
        headers=as_employee,
        json={"isoWeekday": 1, "startDate": "2027-01-04", "endDate": "2027-01-04"},
    )
    plan_id = created.json()["id"]

    approved = client.post(f"/v1/telework/{plan_id}/validate", headers=as_manager)
    assert approved.status_code == 200
    assert approved.json()["status"] == "APPROUVEE"
    assert approved.json()["validatedAt"]

    rejected = client.post(
        f"/v1/telework/{plan_id}/reject",
        headers=as_manager,
        json={"reason": "trop tard"},
    )
    assert rejected.status_code == 409
    assert rejected.json()["error"]["code"] == "INVALID_STATE"

    twice = client.post(f"/v1/telework/{plan_id}/validate", headers=as_manager)
    assert twice.status_code == 409


def test_single_day_request_is_accepted_and_shown_only_that_day(
    client, as_employee, as_manager
):
    created = client.post(
        "/v1/me/telework",
        headers=as_employee,
        json={"isoWeekday": 1, "startDate": "2027-01-04", "endDate": "2027-01-04"},
    )
    assert created.status_code == 201
    plan_id = created.json()["id"]
    assert client.post(f"/v1/telework/{plan_id}/validate", headers=as_manager).status_code == 200

    planning = client.get(
        "/v1/me/planning",
        params={"date_from": "2027-01-04", "date_to": "2027-01-05"},
        headers=as_employee,
    )
    assert planning.status_code == 200
    days = planning.json()["data"]
    assert [day["workMode"] for day in days] == ["REMOTE", "BUREAU"]

    # Sur deux semaines, le jour ponctuel ne s'applique pas au lundi suivant
    two_weeks = client.get(
        "/v1/me/planning",
        params={"date_from": "2027-01-04", "date_to": "2027-01-17"},
        headers=as_employee,
    )
    remote_days = [day["date"] for day in two_weeks.json()["data"] if day["workMode"] == "REMOTE"]
    assert "2027-01-04" in remote_days
    assert "2027-01-11" not in remote_days

    invalid = client.post(
        "/v1/me/telework",
        headers=as_employee,
        json={"isoWeekday": 1, "startDate": "2027-01-04", "endDate": "2027-01-03"},
    )
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "VALIDATION_ERROR"


def test_hr_can_list_all_scopes_and_seed_validated_plan_is_visible(
    client, login
):
    hr = login("nadia.roux@trinity-market.example")
    response = client.get(
        "/v1/telework",
        params={"scope": "ALL", "status": "APPROUVEE"},
        headers=hr,
    )
    assert response.status_code == 200
    ids = {row["id"] for row in response.json()["data"]}
    assert YANIS_PLAN_ID in ids
    row = next(row for row in response.json()["data"] if row["id"] == YANIS_PLAN_ID)
    assert row["status"] == "APPROUVEE"
    assert row["decidedBy"] == "55555555-5555-5555-5555-555555555504"
