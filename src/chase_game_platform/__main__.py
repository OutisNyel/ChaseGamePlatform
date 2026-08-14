"""Command-line launcher for ChaseGamePlatform."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
from threading import Timer
from typing import Sequence
import webbrowser

from .server import CoreUnavailableError, make_server


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="chase-game-platform",
        description="Local research cockpit for ChaseGameCore",
    )
    parser.add_argument("--host", default="127.0.0.1", help="listen address (default: loopback)")
    parser.add_argument("--port", type=int, default=8765, help="listen port (default: 8765)")
    parser.add_argument(
        "--core-path",
        type=Path,
        help="path to a ChaseGameCore checkout or its src directory",
    )
    parser.add_argument("--open", action="store_true", help="open the platform in the default browser")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.core_path is not None:
        os.environ["CHASE_GAMECORE_PATH"] = str(args.core_path.resolve())

    try:
        server = make_server(args.host, args.port)
    except CoreUnavailableError as error:
        print(f"Unable to start ChaseGamePlatform: {error}")
        return 2

    address = f"http://{args.host}:{server.server_port}"
    print(f"ChaseGamePlatform listening on {address}", flush=True)
    if args.open:
        Timer(0.35, lambda: webbrowser.open(address)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
