"""Standard-library web server bridging the UI to ChaseGameCore.

The bridge intentionally uses only the public ``reset``/``step``/render/replay
surface. It does not reproduce or depend on vendor services, private IPC, or
closed-source training frameworks.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib
import json
import mimetypes
import os
from pathlib import Path
import sys
from threading import Lock
from time import perf_counter
from typing import Any, Callable
from urllib.parse import urlparse
from uuid import uuid4


MAX_BODY_BYTES = 1_048_576
STATIC_ROOT = Path(__file__).with_name("static")


class CoreUnavailableError(RuntimeError):
    """Raised when the independent simulator cannot be located."""


def _candidate_core_roots() -> list[Path]:
    candidates: list[Path] = []
    configured = os.environ.get("CHASE_GAMECORE_PATH")
    if configured:
        candidates.append(Path(configured).expanduser())

    module_path = Path(__file__).resolve()
    for ancestor in module_path.parents:
        candidates.extend((ancestor, ancestor / "ChaseGameCore"))

    working = Path.cwd().resolve()
    candidates.extend((working, working.parent / "ChaseGameCore"))
    return candidates


def load_core_class() -> type[Any]:
    """Load ChaseGameCore from an install or a nearby clean-room checkout."""

    try:
        return importlib.import_module("chase_gamecore").ChaseGameCore
    except (ImportError, AttributeError):
        pass

    checked: list[str] = []
    for root in _candidate_core_roots():
        source = root if root.name.casefold() == "src" else root / "src"
        source = source.resolve()
        marker = source / "chase_gamecore" / "__init__.py"
        checked.append(str(source))
        if not marker.is_file():
            continue
        source_text = str(source)
        if source_text not in sys.path:
            sys.path.insert(0, source_text)
        try:
            return importlib.import_module("chase_gamecore").ChaseGameCore
        except (ImportError, AttributeError):
            continue

    hint = os.pathsep.join(dict.fromkeys(checked[-5:]))
    raise CoreUnavailableError(
        "ChaseGameCore was not found. Keep both repositories under the same parent "
        "directory, install chase-gamecore, or set CHASE_GAMECORE_PATH. "
        f"Recent locations checked: {hint}"
    )


@dataclass(slots=True)
class _Session:
    simulator: Any
    lock: Lock = field(default_factory=Lock)


class PlatformStore:
    """Thread-safe ownership of independent simulator instances."""

    def __init__(self, factory: Callable[[], Any]) -> None:
        self._factory = factory
        self._sessions: dict[str, _Session] = {}
        self._lock = Lock()

    def create(self, config: dict[str, Any] | None, seed: int | None) -> tuple[str, dict[str, Any]]:
        simulator = self._factory()
        started = perf_counter()
        observation = simulator.reset(config, seed=seed)
        elapsed_ms = (perf_counter() - started) * 1000
        session_id = uuid4().hex
        with self._lock:
            self._sessions[session_id] = _Session(simulator)
        return session_id, self._snapshot(simulator, observation, elapsed_ms, include_map=True)

    def reset(
        self,
        session_id: str,
        config: dict[str, Any] | None,
        seed: int | None,
    ) -> dict[str, Any]:
        session = self.get(session_id)
        with session.lock:
            started = perf_counter()
            observation = session.simulator.reset(config, seed=seed)
            elapsed_ms = (perf_counter() - started) * 1000
            return self._snapshot(session.simulator, observation, elapsed_ms, include_map=True)

    def step(self, session_id: str, action: Any) -> dict[str, Any]:
        session = self.get(session_id)
        with session.lock:
            started = perf_counter()
            reward, observation = session.simulator.step(action)
            elapsed_ms = (perf_counter() - started) * 1000
            return {
                "reward": reward,
                **self._snapshot(session.simulator, observation, elapsed_ms, include_map=False),
            }

    def state(self, session_id: str) -> dict[str, Any]:
        session = self.get(session_id)
        with session.lock:
            return session.simulator.render_state()

    def replay(self, session_id: str) -> dict[str, Any]:
        session = self.get(session_id)
        with session.lock:
            return session.simulator.replay_document()

    def get(self, session_id: str) -> _Session:
        with self._lock:
            try:
                return self._sessions[session_id]
            except KeyError as error:
                raise KeyError(f"unknown session: {session_id}") from error

    def delete(self, session_id: str) -> bool:
        with self._lock:
            session = self._sessions.pop(session_id, None)
        if session is None:
            return False
        with session.lock:
            session.simulator.close()
        return True

    @staticmethod
    def _snapshot(
        simulator: Any,
        observation: dict[str, Any],
        elapsed_ms: float,
        *,
        include_map: bool,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "observation": observation,
            "state": simulator.render_state(),
            "timing_ms": round(elapsed_ms, 3),
        }
        if include_map:
            replay = simulator.replay_document()
            payload["map"] = replay["map"]
            payload["metadata"] = replay["metadata"]
        return payload


class PlatformHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    *,
    core_factory: Callable[[], Any] | None = None,
    static_root: Path | None = None,
) -> PlatformHTTPServer:
    """Create the local platform server without starting its serve loop."""

    if core_factory is None:
        core_class = load_core_class()
        core_factory = core_class
    store = PlatformStore(core_factory)
    assets = (static_root or STATIC_ROOT).resolve()

    class Handler(BaseHTTPRequestHandler):
        server_version = "ChaseGamePlatform/0.1"

        def do_GET(self) -> None:  # noqa: N802 - stdlib handler API
            path = urlparse(self.path).path
            if path == "/api/health":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "platform": "chase-game-platform/v1",
                        "core": "independent-research-v1",
                    },
                )
                return

            parts = self._parts(path)
            if len(parts) == 3 and parts[:2] == ["api", "sessions"]:
                try:
                    self._send_json(200, store.state(parts[2]))
                except KeyError as error:
                    self._send_error(404, "unknown_session", error)
                return
            if len(parts) == 4 and parts[:2] == ["api", "sessions"] and parts[3] == "replay":
                try:
                    self._send_json(200, store.replay(parts[2]))
                except KeyError as error:
                    self._send_error(404, "unknown_session", error)
                return

            self._serve_static(path, assets)

        def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
            try:
                body = self._read_json()
                parts = self._parts(urlparse(self.path).path)
                if parts == ["api", "sessions"]:
                    session_id, payload = store.create(body.get("config"), body.get("seed"))
                    self._send_json(201, {"session_id": session_id, **payload})
                    return
                if len(parts) == 4 and parts[:2] == ["api", "sessions"]:
                    if parts[3] == "step":
                        self._send_json(200, store.step(parts[2], body.get("action")))
                        return
                    if parts[3] == "reset":
                        payload = store.reset(parts[2], body.get("config"), body.get("seed"))
                        self._send_json(200, payload)
                        return
                self._send_error(404, "not_found", "unknown endpoint")
            except json.JSONDecodeError as error:
                self._send_error(400, "invalid_json", error)
            except (TypeError, ValueError) as error:
                self._send_error(400, "invalid_request", error)
            except KeyError as error:
                self._send_error(404, "unknown_session", error)
            except RuntimeError as error:
                if type(error).__name__ == "EpisodeDoneError":
                    self._send_error(409, "episode_complete", error)
                else:
                    self._send_error(500, "core_error", error)
            except Exception as error:  # pragma: no cover - defensive boundary
                self._send_error(500, "internal_error", error)

        def do_DELETE(self) -> None:  # noqa: N802 - stdlib handler API
            parts = self._parts(urlparse(self.path).path)
            if len(parts) == 3 and parts[:2] == ["api", "sessions"]:
                deleted = store.delete(parts[2])
                if deleted:
                    self._send_json(200, {"status": "closed"})
                else:
                    self._send_error(404, "unknown_session", f"unknown session: {parts[2]}")
                return
            self._send_error(404, "not_found", "unknown endpoint")

        def log_message(self, format_string: str, *args: object) -> None:
            print(f"{self.address_string()} - {format_string % args}")

        @staticmethod
        def _parts(path: str) -> list[str]:
            return [part for part in path.split("/") if part]

        def _read_json(self) -> dict[str, Any]:
            raw_length = self.headers.get("Content-Length", "0")
            try:
                length = int(raw_length)
            except ValueError as error:
                raise ValueError("invalid Content-Length") from error
            if not 0 <= length <= MAX_BODY_BYTES:
                raise ValueError("request body must be between 0 and 1 MiB")
            if length == 0:
                return {}
            value = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(value, dict):
                raise ValueError("JSON request body must be an object")
            return value

        def _serve_static(self, path: str, root: Path) -> None:
            routes = {
                "/": "index.html",
                "/index.html": "index.html",
                "/assets/styles.css": "styles.css",
                "/assets/app.js": "app.js",
            }
            filename = routes.get(path)
            if filename is None:
                self._send_error(404, "not_found", "unknown endpoint")
                return
            target = root / filename
            try:
                data = target.read_bytes()
            except OSError as error:
                self._send_error(500, "asset_error", error)
                return
            content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if content_type.startswith("text/") or content_type == "application/javascript":
                content_type = f"{content_type}; charset=utf-8"
            self._send_bytes(200, data, content_type, cache="no-cache")

        def _send_error(self, status: int, code: str, error: object) -> None:
            self._send_json(status, {"error": code, "message": str(error)})

        def _send_json(self, status: int, value: Any) -> None:
            data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self._send_bytes(status, data, "application/json; charset=utf-8", cache="no-store")

        def _send_bytes(
            self,
            status: int,
            data: bytes,
            content_type: str,
            *,
            cache: str,
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; "
                "base-uri 'none'; frame-ancestors 'none'",
            )
            self.end_headers()
            self.wfile.write(data)

    return PlatformHTTPServer((host, int(port)), Handler)
