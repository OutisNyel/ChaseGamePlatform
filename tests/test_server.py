from __future__ import annotations

from http.client import HTTPConnection
import json
import os
from pathlib import Path
import sys
import threading
import unittest


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY_ROOT / "src"))

for candidate in (REPOSITORY_ROOT.parent / "ChaseGameCore", *REPOSITORY_ROOT.parents):
    marker = candidate / "src" / "chase_gamecore" / "__init__.py"
    if marker.is_file():
        os.environ["CHASE_GAMECORE_PATH"] = str(candidate)
        sys.path.insert(0, str(candidate / "src"))
        break

from chase_game_platform.server import make_server  # noqa: E402


class PlatformServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.server = make_server("127.0.0.1", 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)

    def request(
        self,
        method: str,
        path: str,
        body: dict[str, object] | str | None = None,
    ) -> tuple[int, dict[str, object] | str, dict[str, str]]:
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        headers: dict[str, str] = {}
        data: str | None
        if isinstance(body, dict):
            data = json.dumps(body)
            headers["Content-Type"] = "application/json"
        else:
            data = body
        connection.request(method, path, body=data, headers=headers)
        response = connection.getresponse()
        raw = response.read().decode("utf-8")
        response_headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        if "application/json" in response_headers.get("content-type", ""):
            return response.status, json.loads(raw), response_headers
        return response.status, raw, response_headers

    @staticmethod
    def episode_body(*, max_step: int = 3) -> dict[str, object]:
        return {
            "seed": 11,
            "config": {
                "env_conf": {
                    "map": [1],
                    "treasure_count": 0,
                    "buff_count": 0,
                    "monster_interval": 300,
                    "monster_speedup": 500,
                    "monster_pursuit": "official-astar-v1",
                    "max_step": max_step,
                }
            },
        }

    def test_health_and_static_application(self) -> None:
        status, health, headers = self.request("GET", "/api/health")
        self.assertEqual(200, status)
        self.assertEqual("ok", health["status"])
        self.assertEqual("no-store", headers["cache-control"])

        status, html, headers = self.request("GET", "/")
        self.assertEqual(200, status)
        self.assertIn("追逐智能体研究台", html)
        self.assertIn("default-src 'self'", headers["content-security-policy"])
        self.assertEqual("nosniff", headers["x-content-type-options"])

        status, _, _ = self.request("GET", "/../pyproject.toml")
        self.assertEqual(404, status)

    def test_session_step_replay_and_close(self) -> None:
        status, created, _ = self.request("POST", "/api/sessions", self.episode_body())
        self.assertEqual(201, status)
        session_id = created["session_id"]
        self.assertEqual(128, created["map"]["width"])
        self.assertEqual(128, len(created["map"]["cells"]))
        self.assertEqual(0, created["state"]["step_no"])
        self.assertEqual("official-astar-v1", created["metadata"]["rules"]["monster_pursuit"])

        status, stepped, _ = self.request(
            "POST",
            f"/api/sessions/{session_id}/step",
            {"action": 0},
        )
        self.assertEqual(200, status)
        self.assertEqual(1, stepped["state"]["step_no"])
        self.assertEqual(1.5, stepped["reward"]["reward"])
        self.assertIn("timing_ms", stepped)

        status, replay, _ = self.request("GET", f"/api/sessions/{session_id}/replay")
        self.assertEqual(200, status)
        self.assertEqual("chase-gamecore-replay/v1", replay["schema"])
        self.assertEqual(2, len(replay["frames"]))

        status, closed, _ = self.request("DELETE", f"/api/sessions/{session_id}")
        self.assertEqual(200, status)
        self.assertEqual("closed", closed["status"])
        status, error, _ = self.request("GET", f"/api/sessions/{session_id}")
        self.assertEqual(404, status)
        self.assertEqual("unknown_session", error["error"])

    def test_invalid_action_and_completed_episode_are_reported(self) -> None:
        status, created, _ = self.request("POST", "/api/sessions", self.episode_body(max_step=1))
        self.assertEqual(201, status)
        session_id = created["session_id"]

        status, error, _ = self.request(
            "POST",
            f"/api/sessions/{session_id}/step",
            {"action": 16},
        )
        self.assertEqual(400, status)
        self.assertEqual("invalid_request", error["error"])

        status, _, _ = self.request(
            "POST",
            f"/api/sessions/{session_id}/step",
            {"action": 0},
        )
        self.assertEqual(200, status)
        status, error, _ = self.request(
            "POST",
            f"/api/sessions/{session_id}/step",
            {"action": 0},
        )
        self.assertEqual(409, status)
        self.assertEqual("episode_complete", error["error"])

    def test_invalid_json_is_rejected(self) -> None:
        status, error, _ = self.request("POST", "/api/sessions", "{")
        self.assertEqual(400, status)
        self.assertEqual("invalid_json", error["error"])


if __name__ == "__main__":
    unittest.main()
