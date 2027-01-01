import pytest
from sqlalchemy import text

from tests.conftest import PASSWORD

LEA = "lea.dubois@trinity-market.example"
KARIM = "karim.benali@trinity-market.example"


def test_login_returns_token(client):
    response = client.post("/v1/auth/login", json={"email": LEA, "password": PASSWORD})
    assert response.status_code == 200
    body = response.json()
    assert body["tokenType"] == "Bearer"
    assert body["accessToken"]
    assert body["expiresIn"] > 0


def test_login_rejects_bad_password(client):
    response = client.post("/v1/auth/login", json={"email": LEA, "password": "wrong"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_CREDENTIALS"


def test_login_does_not_leak_account_existence(client):
    unknown = client.post("/v1/auth/login", json={"email": "ghost@trinity-market.example", "password": PASSWORD})
    wrong = client.post("/v1/auth/login", json={"email": LEA, "password": "wrong"})
    assert unknown.status_code == wrong.status_code == 401
    assert unknown.json()["error"]["code"] == wrong.json()["error"]["code"]


@pytest.mark.parametrize("password_hash", ["$argon2id$HASH_LEA", "HASH_LEA"])
def test_login_rejects_unreadable_hash(client, db, password_hash):
    db.execute(text('UPDATE "user" SET password_hash = :h WHERE email = :e'), {"h": password_hash, "e": LEA})
    response = client.post("/v1/auth/login", json={"email": LEA, "password": PASSWORD})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_CREDENTIALS"


def test_me_exposes_context_in_camel_case(client, as_employee):
    response = client.get("/v1/auth/me", headers=as_employee)
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["firstName"] == "Léa"
    assert body["activeProfile"]["code"] == "EMPLOYEE"
    assert body["organisation"]["code"] == "TRINITY"
    assert body["features"]
    assert "hierarchyLevel" in body["activeProfile"]


def test_logout_revokes_session(client, as_employee):
    assert client.post("/v1/auth/logout", headers=as_employee).status_code == 204
    response = client.get("/v1/auth/me", headers=as_employee)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "SESSION_EXPIRED"


def test_switch_active_profile_changes_features(client, login):
    headers = login(KARIM)
    before = client.get("/v1/auth/me", headers=headers).json()
    assert before["activeProfile"]["code"] == "MANAGER"

    switched = client.post("/v1/auth/active-profile", headers=headers, json={"profileCode": "EMPLOYEE"})
    assert switched.status_code == 200
    after = switched.json()
    assert after["activeProfile"]["code"] == "EMPLOYEE"
    assert len(after["features"]) < len(before["features"])

    forbidden = client.post("/v1/auth/active-profile", headers=headers, json={"profileCode": "CEO"})
    assert forbidden.status_code == 403


def test_change_password_then_login_with_new_password(client, login):
    headers = login(LEA)
    response = client.post(
        "/v1/auth/change-password",
        headers=headers,
        json={"currentPassword": PASSWORD, "newPassword": "NouveauMotDePasse!2026"},
    )
    assert response.status_code == 204

    assert client.post("/v1/auth/login", json={"email": LEA, "password": PASSWORD}).status_code == 401
    assert (
        client.post("/v1/auth/login", json={"email": LEA, "password": "NouveauMotDePasse!2026"}).status_code
        == 200
    )


def test_microsoft_link_then_login(client, as_employee):
    code = {"code": "fake:oid-lea-001"}
    assert client.post("/v1/auth/microsoft/link", headers=as_employee, json=code).status_code == 204

    response = client.post("/v1/auth/microsoft", json=code)
    assert response.status_code == 200
    assert response.json()["accessToken"]


def test_microsoft_unlinked_account_is_refused(client):
    response = client.post("/v1/auth/microsoft", json={"code": "fake:never-linked"})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "AUTH_MICROSOFT_NOT_LINKED"


def test_microsoft_config_is_public(client):
    response = client.get("/v1/auth/microsoft/config")
    assert response.status_code == 200
    body = response.json()
    assert body["tenantId"]
    assert "authorizationEndpoint" in body
    assert body["scopes"]


def test_login_returns_a_refresh_token(client):
    response = client.post("/v1/auth/login", json={"email": LEA, "password": PASSWORD})
    body = response.json()
    assert body["refreshToken"]
    assert body["expiresIn"] <= 900


def test_refresh_rotates_and_rejects_reuse(client):
    initial = client.post("/v1/auth/login", json={"email": LEA, "password": PASSWORD}).json()
    first_refresh = initial["refreshToken"]

    refreshed = client.post("/v1/auth/refresh", json={"refreshToken": first_refresh})
    assert refreshed.status_code == 200
    rotated = refreshed.json()
    assert rotated["refreshToken"] != first_refresh
    assert rotated["accessToken"] != initial["accessToken"]

    me = client.get("/v1/auth/me", headers={"Authorization": f"Bearer {rotated['accessToken']}"})
    assert me.status_code == 200

    replay = client.post("/v1/auth/refresh", json={"refreshToken": first_refresh})
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "REFRESH_TOKEN_REUSED"

    second = client.post("/v1/auth/refresh", json={"refreshToken": rotated["refreshToken"]})
    assert second.status_code == 200


def test_refresh_rejected_after_logout(client):
    initial = client.post("/v1/auth/login", json={"email": LEA, "password": PASSWORD}).json()
    headers = {"Authorization": f"Bearer {initial['accessToken']}"}
    assert client.post("/v1/auth/logout", headers=headers).status_code == 204

    response = client.post("/v1/auth/refresh", json={"refreshToken": initial["refreshToken"]})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_REFRESH_TOKEN"


def test_refresh_rejects_unknown_token(client):
    response = client.post("/v1/auth/refresh", json={"refreshToken": "not-a-token"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_REFRESH_TOKEN"
