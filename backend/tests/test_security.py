import hashlib
import os
import secrets
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("JWT_SECRET_KEY", "unit-test-key-that-is-not-a-production-secret-000000")
os.environ.setdefault("CORS_ORIGINS", "http://localhost:8000")
os.environ.setdefault("IOT_API_TOKEN", "unit-test-device-token")

import jwt
from argon2.exceptions import VerifyMismatchError
from fastapi.testclient import TestClient

from backend import server


class SecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client_context = TestClient(server.app)
        cls.client = cls.client_context.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.client_context.__exit__(None, None, None)

    def make_registered_user(self, user_id="security.test"):
        user = {
            "user_id": user_id,
            "password_hash": server._hash_password("test-password-123"),
            "name": "Security Test",
            "role": "STAFF",
            "account_type": "REGISTERED",
        }
        server.REGISTERED_USERS[user_id] = user
        token = server._issue_access_token(user)
        return token

    def test_password_hashes_are_salted_and_verifiable(self):
        first = server._hash_password("correct horse battery staple")
        second = server._hash_password("correct horse battery staple")

        self.assertNotEqual(first, second)
        self.assertTrue(server.PASSWORD_HASHER.verify(first, "correct horse battery staple"))
        with self.assertRaises(VerifyMismatchError):
            server.PASSWORD_HASHER.verify(first, "incorrect password")

    def test_missing_jwt_secret_fails_configuration_check(self):
        with patch.dict(os.environ, {"JWT_SECRET_KEY": ""}):
            with self.assertRaisesRegex(RuntimeError, "JWT_SECRET_KEY"):
                server._jwt_secret()

    def test_valid_invalid_and_expired_jwts(self):
        token = self.make_registered_user()
        self.assertEqual(self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code, 200)

        invalid = token[:-1] + ("a" if token[-1] != "a" else "b")
        self.assertEqual(self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {invalid}"}).status_code, 401)

        expired = jwt.encode(
            {
                "sub": "security.test",
                "role": "STAFF",
                "account_type": "REGISTERED",
                "iat": datetime.now(timezone.utc) - timedelta(hours=2),
                "exp": datetime.now(timezone.utc) - timedelta(hours=1),
                "iss": server.JWT_ISSUER,
                "aud": server.JWT_AUDIENCE,
                "jti": "expired-test-token",
            },
            server._jwt_secret(),
            algorithm="HS256",
        )
        self.assertEqual(self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {expired}"}).status_code, 401)

    def test_request_models_reject_conflicting_or_unphysical_inputs(self):
        response = self.client.post("/api/auth/login", json={"password": "a-password"})
        self.assertEqual(response.status_code, 422)

        with self.assertRaises(ValueError):
            server.DispatchTruckPayload.model_validate(
                {"target_site_id": "SITE_TUM_001", "site_id": "SITE_TUM_002"}
            )
        with self.assertRaises(ValueError):
            server.SimulatorUpdatePayload.model_validate(
                {
                    "site_id": "SITE_TUM_001",
                    "bin_type": "organic",
                    "fill_percent": 100,
                    "noise_cm": -20,
                }
            )

    def test_staff_routes_reject_anonymous_and_regular_users(self):
        self.assertEqual(self.client.get("/api/auth/registered-users").status_code, 401)
        self.assertEqual(self.client.post("/api/simulator/city-surge").status_code, 401)

        token = self.make_registered_user("regular.user")
        response = self.client.post(
            "/api/simulator/city-surge",
            headers={"Authorization": f"Bearer {token}"},
        )
        self.assertEqual(response.status_code, 403)

    def test_provisioned_staff_can_access_staff_routes(self):
        user_id = "commissioner.test"
        account = {
            "user_id": user_id,
            "password_hash": server._hash_password("commissioner-test-password"),
            "name": "Test Commissioner",
            "role": "COMMISSIONER",
            "account_type": "STAFF",
        }
        with patch.dict(server.TUMAKURU_STAFF_USERS, {user_id: account}):
            login = self.client.post(
                "/api/auth/login",
                json={"user_id": user_id, "password": "commissioner-test-password"},
            )
            headers = {"Authorization": f"Bearer {login.json()['token']}"}
            self.assertEqual(login.status_code, 200)
            self.assertEqual(self.client.get("/api/auth/registered-users", headers=headers).status_code, 200)
            self.assertEqual(self.client.get("/api/logs/csv", headers=headers).status_code, 200)
            busy_truck = self.client.post(
                "/api/fleet/dispatch",
                headers=headers,
                json={"truck_id": "TRUCK-KA06-01", "target_site_id": "SITE_TUM_001"},
            )
            self.assertEqual(busy_truck.status_code, 409)

    def test_registration_cannot_grant_privileged_role(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            with patch.object(server, "_REGISTERED_USERS_FILE", str(Path(temp_dir) / "users.json")):
                with patch.dict(server.REGISTERED_USERS, {}, clear=True):
                    response = self.client.post(
                        "/api/auth/register",
                        json={
                            "user_id": "unprivileged.test",
                            "password": "long-test-password",
                            "confirm_password": "long-test-password",
                            "full_name": "Test User",
                            "corporation_name": "Test Organization",
                            "role": "ADMIN",
                        },
                    )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["user"]["role"], "STAFF")

    def test_legacy_account_hash_upgrades_after_successful_login(self):
        user_id = "legacy.test"
        password = "legacy-test-password"
        salt = secrets.token_hex(16)
        user = {
            "user_id": user_id,
            "password_hash": hashlib.sha256(f"{salt}{password}".encode()).hexdigest(),
            "name": "Legacy Test",
            "role": "ZONAL_OFFICER",
            "account_type": "REGISTERED",
        }
        upgraded_hash = ""
        with tempfile.TemporaryDirectory() as temp_dir:
            with patch.object(server, "_REGISTERED_USERS_FILE", str(Path(temp_dir) / "users.json")):
                with patch.dict(os.environ, {"LEGACY_PASSWORD_SALT": salt}):
                    with patch.dict(server.REGISTERED_USERS, {user_id: user}, clear=True):
                        server._save_registered_users(server.REGISTERED_USERS)
                        response = self.client.post(
                            "/api/auth/login",
                            json={"user_id": user_id, "password": password},
                        )
                        upgraded_hash = server.REGISTERED_USERS[user_id]["password_hash"]

        self.assertEqual(response.status_code, 200)
        self.assertTrue(upgraded_hash.startswith("$argon2"))
        self.assertEqual(response.json()["user"]["role"], "STAFF")

    def test_iot_write_requires_device_token_and_valid_payload(self):
        payload = {
            "site_id": "SITE_TUM_001",
            "bin_type": "organic",
            "fill_percent": 45,
            "distance_cm": 27.5,
        }
        url = "/readings/SITE_TUM_001/organic.json"
        self.assertEqual(self.client.put(url, json=payload).status_code, 401)

        headers = {"Authorization": f"Bearer {os.environ['IOT_API_TOKEN']}"}
        self.assertEqual(self.client.put(url, json=payload, headers=headers).status_code, 200)
        payload["fill_percent"] = 101
        self.assertEqual(self.client.put(url, json=payload, headers=headers).status_code, 422)
        with patch.dict(os.environ, {"IOT_API_TOKEN": ""}):
            self.assertEqual(self.client.put(url, json=payload, headers=headers).status_code, 503)

    def test_health_is_public_and_cors_is_restricted(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        response = self.client.options(
            "/api/health",
            headers={
                "Origin": "http://localhost:8000",
                "Access-Control-Request-Method": "GET",
            },
        )
        self.assertEqual(response.headers.get("access-control-allow-origin"), "http://localhost:8000")
        self.assertNotEqual(response.headers.get("access-control-allow-origin"), "*")

        blocked = self.client.options(
            "/api/health",
            headers={
                "Origin": "https://untrusted.example",
                "Access-Control-Request-Method": "GET",
            },
        )
        self.assertIsNone(blocked.headers.get("access-control-allow-origin"))

    def test_websocket_disconnect_cleans_up_connection(self):
        with self.client.websocket_connect("/ws") as websocket:
            self.assertEqual(websocket.receive_json()["type"], "INITIAL_STATE")

        self.assertEqual(server.ws_manager.active_connections, [])


if __name__ == "__main__":
    unittest.main()
