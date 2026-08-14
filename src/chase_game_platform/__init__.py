"""Local user interface for independent chase-game research."""

from .server import CoreUnavailableError, make_server

__all__ = ["CoreUnavailableError", "make_server"]
__version__ = "0.1.0"
