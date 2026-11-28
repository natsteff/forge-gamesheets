"""Application configuration and filesystem boundary validation."""

from __future__ import annotations

import ipaddress
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


class ConfigurationError(RuntimeError):
    """Raised when configured application paths are unsafe or unusable."""


@dataclass(frozen=True, slots=True)
class Settings:
    """Filesystem locations required by FORGE GameSheets."""

    library_path: Path
    data_path: Path
    base_url: str | None = None
    bgg_api_token: str | None = field(default=None, repr=False)
    allowed_hosts: tuple[str, ...] = ()
    access_mode: str | None = None
    allow_lan_http: bool = False

    @classmethod
    def from_environment(cls) -> Settings:
        """Load settings from environment variables without changing the filesystem."""
        return cls(
            library_path=Path(os.environ.get("FORGE_GAMESHEETS_LIBRARY", "/library")),
            data_path=Path(os.environ.get("FORGE_GAMESHEETS_DATA", "/data")),
            base_url=os.environ.get("FORGE_GAMESHEETS_BASE_URL"),
            bgg_api_token=os.environ.get("FORGE_GAMESHEETS_BGG_API_TOKEN"),
            access_mode=os.environ.get("FORGE_GAMESHEETS_ACCESS_MODE"),
            allow_lan_http=_http_opt_in(
                os.environ.get("FORGE_GAMESHEETS_ALLOW_LAN_HTTP", "false")
            ),
            allowed_hosts=tuple(
                host.strip()
                for host in os.environ.get("FORGE_GAMESHEETS_ALLOWED_HOSTS", "").split(
                    ","
                )
                if host.strip()
            ),
        )

    def validated(self) -> Settings:
        """Return canonical settings or raise with a useful startup error."""
        if not isinstance(self.allow_lan_http, bool):
            raise ConfigurationError("allow_lan_http must be a boolean.")
        access_mode = (self.access_mode or "").strip().lower() or None
        if access_mode not in {None, "owner", "trusted"}:
            raise ConfigurationError(
                "FORGE_GAMESHEETS_ACCESS_MODE must be owner or trusted."
            )
        library_path = _validate_directory(
            self.library_path,
            label="Library",
            access_mode=os.R_OK | os.X_OK,
            access_description="readable",
        )
        data_path = _validate_directory(
            self.data_path,
            label="Data",
            access_mode=os.W_OK | os.X_OK,
            access_description="writable",
        )

        if library_path == data_path:
            raise ConfigurationError(
                "Library and data directories must be separate locations."
            )

        if library_path.is_relative_to(data_path) or data_path.is_relative_to(
            library_path
        ):
            raise ConfigurationError(
                "Library and data directories must not contain one another."
            )

        base_url = _validate_base_url(self.base_url)
        hosts = ["localhost", "127.0.0.1", "::1", *self.allowed_hosts]
        if base_url:
            hosts.append(urlsplit(base_url).hostname or "")
        return Settings(
            library_path=library_path,
            data_path=data_path,
            base_url=base_url,
            bgg_api_token=_optional_secret(self.bgg_api_token),
            access_mode=access_mode,
            allow_lan_http=self.allow_lan_http,
            allowed_hosts=tuple(dict.fromkeys(normalize_host(host) for host in hosts)),
        )


def _http_opt_in(value: str) -> bool:
    normalized = value.strip().lower()
    if normalized not in {"true", "false"}:
        raise ConfigurationError(
            "FORGE_GAMESHEETS_ALLOW_LAN_HTTP must be true or false."
        )
    return normalized == "true"


def account_transport_allowed(settings: Settings, scheme: str, hostname: str) -> bool:
    """Transport opt-in never infers safety from spoofable proxy/client addresses."""
    return (
        scheme == "https"
        or hostname in {"localhost", "127.0.0.1", "::1"}
        or (scheme == "http" and settings.allow_lan_http)
    )


def normalize_host(value: str) -> str:
    """Accept exact DNS names or IP literals, never patterns, URLs or ports."""
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        pass
    if (
        not value
        or len(value) > 253
        or any(
            not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
            for label in value.split(".")
        )
    ):
        raise ConfigurationError(
            "Allowed hosts must be exact hostnames or IP addresses."
        )
    return value.lower()


def _validate_directory(
    path: Path,
    *,
    label: str,
    access_mode: int,
    access_description: str,
) -> Path:
    """Resolve and validate one configured directory without creating it."""
    expanded = path.expanduser()
    if not expanded.is_absolute():
        raise ConfigurationError(f"{label} directory must use an absolute path.")

    try:
        resolved = expanded.resolve(strict=True)
    except (FileNotFoundError, OSError) as error:
        raise ConfigurationError(
            f"{label} directory does not exist: {expanded}"
        ) from error

    if not resolved.is_dir():
        raise ConfigurationError(f"{label} path is not a directory: {resolved}")

    if not os.access(resolved, access_mode):
        raise ConfigurationError(
            f"{label} directory is not {access_description}: {resolved}"
        )

    return resolved


def _validate_base_url(value: str | None) -> str | None:
    """Normalize an optional absolute URL used in generated QR destinations."""
    if value is None or not value.strip():
        return None

    normalized = value.strip().rstrip("/")
    if any(character.isspace() for character in normalized):
        raise ConfigurationError("Base URL must not contain whitespace.")

    try:
        parsed = urlsplit(normalized)
        parsed_port = parsed.port
    except ValueError as error:
        raise ConfigurationError("Base URL is invalid.") from error

    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ConfigurationError("Base URL must be an absolute HTTP or HTTPS URL.")
    if parsed.username is not None or parsed.password is not None:
        raise ConfigurationError("Base URL must not contain credentials.")
    if parsed.query or parsed.fragment:
        raise ConfigurationError("Base URL must not contain a query or fragment.")
    if parsed_port is not None and not 1 <= parsed_port <= 65535:
        raise ConfigurationError("Base URL port is invalid.")

    return normalized


def _optional_secret(value: str | None) -> str | None:
    """Normalize an optional secret without ever including it in errors."""
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None
