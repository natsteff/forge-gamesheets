"""Explicit HTTP transport opt-in preserves account and browser boundaries."""

import shutil
import subprocess

import pytest
from fastapi.testclient import TestClient

from app import accounts
from app.config import ConfigurationError, Settings
from tests.test_owner_setup import PASSWORD, form_token, make_app, submit


def login(client):
    return client.post(
        "/login",
        data={"username": "owner", "password": PASSWORD},
        follow_redirects=False,
    )


@pytest.mark.parametrize("scheme", ["http", "https"])
def test_opt_in_owner_setup_login_cookies_and_authorization(tmp_path, scheme):
    app = make_app(tmp_path, access_mode="owner", allow_lan_http=True)
    origin = f"{scheme}://testserver"
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        assert client.get("/", follow_redirects=False).headers["location"] == "/setup"
        setup = client.get("/setup")
        assert ("; Secure" in setup.headers["set-cookie"]) == (scheme == "https")
        assert submit(client, form_token(client)).status_code == 303
        assert client.get("/settings", follow_redirects=False).status_code == 303
        response = login(client)
        assert response.status_code == 303
        cookie = response.headers["set-cookie"]
        assert "HttpOnly" in cookie and "SameSite=strict" in cookie
        assert ("; Secure" in cookie) == (scheme == "https")
        assert client.get("/settings").status_code == 200
        assert (
            client.post("/rescan", headers={"Origin": "http://evil.test"}).status_code
            == 403
        )
        assert client.get("/", headers={"Host": "evil.test"}).status_code == 400
        assert client.get("/setup").status_code == 404
        client.get("/logout")
        client.cookies.clear()
        assert client.get("/settings", follow_redirects=False).status_code == 303


def test_http_session_stops_authorizing_when_opt_in_removed(tmp_path):
    app = make_app(tmp_path, allow_lan_http=True)
    origin = "http://testserver"
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        submit(client, form_token(client))
        assert login(client).status_code == 303
        token = client.cookies.get(accounts.SESSION_COOKIE)
        assert client.get("/settings").status_code == 200
    app = make_app(tmp_path, allow_lan_http=False)
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        client.cookies.set(accounts.SESSION_COOKIE, token)
        assert client.get("/settings", follow_redirects=False).status_code == 303
        assert client.post("/rescan", follow_redirects=False).status_code == 401
        assert client.get("/login").status_code == 400
        assert login(client).status_code == 400


def test_https_session_cannot_be_replayed_over_opted_in_http(tmp_path):
    app = make_app(tmp_path, allow_lan_http=True)
    with TestClient(
        app, base_url="https://testserver", headers={"Origin": "https://testserver"}
    ) as client:
        submit(client, form_token(client))
        login(client)
        token = client.cookies.get(accounts.SESSION_COOKIE)
    with TestClient(app, base_url="http://testserver") as client:
        client.cookies.set(accounts.SESSION_COOKIE, token)
        assert client.get("/settings", follow_redirects=False).status_code == 303


@pytest.mark.parametrize("value", ["true", "false", "TRUE", " false "])
def test_environment_parses_explicit_transport_choice(monkeypatch, value):
    monkeypatch.setenv("FORGE_GAMESHEETS_ALLOW_LAN_HTTP", value)
    assert Settings.from_environment().allow_lan_http is (
        value.strip().lower() == "true"
    )


@pytest.mark.parametrize("value", ["", "yes", "1", "ture"])
def test_invalid_transport_choice_fails_closed(monkeypatch, value):
    monkeypatch.setenv("FORGE_GAMESHEETS_ALLOW_LAN_HTTP", value)
    with pytest.raises(ConfigurationError):
        Settings.from_environment()


def test_transport_default_is_https(monkeypatch):
    monkeypatch.delenv("FORGE_GAMESHEETS_ALLOW_LAN_HTTP", raising=False)
    assert Settings.from_environment().allow_lan_http is False


def test_designer_ids_without_secure_context_uuid():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node is required for browser helper tests")
    subprocess.run([node, "--test", "tests/designer-id.test.mjs"], check=True)


def test_http_reader_cannot_gain_admin_or_contributor_permissions(tmp_path):
    app = make_app(tmp_path, allow_lan_http=True)
    origin = "http://testserver"
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        submit(client, form_token(client))
        accounts.create_user(
            app.state.database,
            accounts.User(1, "owner", "admin"),
            "reader",
            PASSWORD,
            "reader",
        )
        assert (
            client.post(
                "/login",
                data={"username": "reader", "password": PASSWORD},
                follow_redirects=False,
            ).status_code
            == 303
        )
        assert client.get("/").status_code == 200
        assert client.get("/settings").status_code == 403
        assert client.post("/rescan", follow_redirects=False).status_code == 403
