"""Fail-closed route authorization and secret-safe access logging.

Keep the route policy explicit: newly added routes default to Admin rather than
silently becoming public or writable by Readers. Tests inventory every route.
"""

import logging
import re
from urllib.parse import urlencode

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import PlainTextResponse, RedirectResponse
from starlette.routing import Match

from app.accounts import (
    ROLES,
    SESSION_COOKIE,
    AuthUnavailable,
    access_state,
    session_user,
)
from app.config import account_transport_allowed

READ_ROUTES = {
    "links_home",
    "link_personal_favorite",
    "library_home",
    "categories_home",
    "all_games",
    "category_detail",
    "pinned_home",
    "favorites_home",
    "recent_home",
    "activity_history",
    "game_detail",
    "game_artwork",
    "resource_reprint_generate",
    "resource_reprint_regenerate",
    "resource_reprint_view",
    "resource_reprint_download",
    "resource_preview",
    "resource_fgs_preview",
    "resource_fgs_preview_image",
    "resource_view",
    "resource_download",
    "account_home",
    "account_password",
    "logout_view",
}
CONTRIBUTOR_ROUTES = {
    "sheet_designer",
    "sheet_designer_document",
    "sheet_designer_save",
    "sheet_designer_documents",
    "sheet_designer_create",
    "sheet_designer_import",
    "resource_open_in_designer",
    "resource_open_matching_fgs",
    "resource_open_selected_fgs",
    "sheet_designer_edit_document",
    "sheet_designer_livesheet_setup",
    "sheet_designer_preview",
    "sheet_game_association",
    "sheet_game_association_save",
    "sheet_game_association_remove",
    "sheet_designer_open",
    "sheet_designer_duplicate",
    "sheet_designer_delete",
    "sheet_designer_fgs",
    "sheet_designer_pdf",
    "livesheets_home",
    "livesheet_setup",
    "livesheet_start",
    "livesheet_host",
    "livesheet_host_score",
    "livesheet_end",
    "game_bgg_manual",
    "game_bgg_edition_save",
    "game_bgg_edition_remove",
    "game_bgg_resolve_url",
    "assign_categories",
    "assign_categories_apply",
    "library_rescan",
    "resource_favorite",
    "resource_pin",
    "resource_edit",
    "resource_edit_save",
    "resource_reset",
    "game_edit",
    "game_edit_save",
    "game_links_save",
    "game_reset",
    "game_artwork_upload",
    "game_artwork_reset",
    "game_bgg_find",
    "game_bgg_select",
    "game_bgg_refresh",
    "game_bgg_retry",
    "game_bgg_unlink",
    "game_bgg_lookup_toggle",
}
ADMIN_ROUTES = {
    "links_manage",
    "link_create_form",
    "link_edit",
    "link_create",
    "link_update",
    "link_delete",
    "link_delete_confirm",
    "link_pin",
    "links_categories",
    "link_category_create",
    "link_category_update",
    "link_category_delete",
    "links_add_starters",
    "links_starters_confirm",
    "link_portability",
    "link_portability_export",
    "link_manifest_preview",
    "link_scan_preview",
    "link_import_apply",
    "settings_scanning",
    "settings_home",
    "settings_bgg_test",
    "settings_bgg_refresh_all",
    "settings_bgg_categories",
    "settings_bgg_retry_failed",
    "settings_categories_add_defaults",
    "settings_preferences_save",
    "settings_footer_reset",
    "settings_category_create",
    "settings_category_rename",
    "settings_category_delete",
    "accounts_home",
    "accounts_create",
    "accounts_update",
    "accounts_password",
    "resource_qr_policy_save",
    "session_policy_save",
    "reprint_maintenance",
    "reprint_maintenance_confirm",
    "reprint_maintenance_start",
    "reprint_maintenance_job",
    "reprint_maintenance_cancel",
    "reprint_maintenance_resume",
}
PUBLIC_ROUTES = {
    "owner_setup_form",
    "owner_setup_submit",
    "health",
    "login_form",
    "login_submit",
    "resource_reprint",
    "resource_qr_original",
    "resource_qr_reprint",
    "livesheet_join",
    "livesheet_claim",
    "livesheet_player",
    "livesheet_player_score",
    "livesheet_qr",
    "livesheet_name",
    "livesheet_checklist",
    "livesheet_notes",
    "livesheet_tracker",
}


def safe_next(value: str) -> str:
    """Only plain local paths; no external, encoded, or header-injection targets."""
    if (
        not value.startswith("/")
        or value.startswith("//")
        or len(value) > 512
        or any(c in value for c in ("\\", "%", "?", "#"))
        or any(ord(c) < 32 or ord(c) > 126 for c in value)
    ):
        return "/"
    if value in {"/login", "/logout"}:
        return "/"
    return value


class AccessControl:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        request = Request(scope)
        state = scope.setdefault("state", {})
        state.update(
            auth_enabled=False,
            user=None,
            can_admin=False,
            can_contribute=False,
            owner_setup_required=False,
        )
        path = scope["path"]
        # Static assets and a minimal liveness endpoint never expose library data.
        if path.startswith("/static/") or path == "/health":
            return await self.app(scope, receive, send)
        database = scope["app"].state.database
        try:
            enabled, setup_required = await run_in_threadpool(access_state, database)
            mode = scope["app"].state.settings.access_mode
            setup_required = not enabled and (
                mode == "owner" or (mode is None and setup_required)
            )
        except AuthUnavailable:
            return await PlainTextResponse(
                "Authentication unavailable. "
                "The operator must use local Admin recovery.",
                503,
                headers={"Cache-Control": "no-store"},
            )(scope, receive, send)
        state["auth_enabled"] = enabled
        state["owner_setup_required"] = setup_required
        if setup_required and path != "/setup":
            response = (
                RedirectResponse("/setup", 303)
                if scope["method"] in {"GET", "HEAD"}
                else PlainTextResponse("Create the owner account first.", 403)
            )
            response.headers["Cache-Control"] = "no-store"
            return await response(scope, receive, send)
        user = (
            await run_in_threadpool(
                session_user,
                database,
                request.cookies.get(SESSION_COOKIE),
                secure=scope["scheme"] == "https",
            )
            if enabled
            and account_transport_allowed(
                scope["app"].state.settings, request.url.scheme, request.url.hostname
            )
            else None
        )
        state["user"] = user
        state["can_admin"] = not enabled or bool(user and user.role == "admin")
        state["can_contribute"] = not enabled or bool(user and ROLES[user.role] >= 2)

        name = None
        for route in scope["app"].state.access_routes:
            match, _ = route.matches(scope)
            if match == Match.FULL:
                name = route.name
                break
        if not enabled or name in PUBLIC_ROUTES:
            return await self._private_response(
                scope, receive, send, enabled or path == "/setup"
            )
        if not user:
            if scope["method"] in {"GET", "HEAD"}:
                response = RedirectResponse(
                    "/login?" + urlencode({"next": safe_next(path)}), status_code=303
                )
            else:
                response = PlainTextResponse("Sign in to continue.", 401)
            response.headers["Cache-Control"] = "no-store"
            return await response(scope, receive, send)
        required = 1 if name in READ_ROUTES else 2 if name in CONTRIBUTOR_ROUTES else 3
        if ROLES[user.role] < required:
            return await PlainTextResponse(
                "Your role does not permit this action.",
                403,
                headers={"Cache-Control": "no-store"},
            )(scope, receive, send)
        return await self._private_response(scope, receive, send, enabled)

    async def _private_response(self, scope, receive, send, enabled):
        async def wrapped(message):
            if message["type"] == "http.response.start" and enabled:
                from starlette.datastructures import MutableHeaders

                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store"
                headers["Vary"] = "Cookie"
            await send(message)

        await self.app(scope, receive, wrapped)


class RedactSharingLinks(logging.Filter):
    """Uvicorn logs paths; redact capability URLs, including login return paths."""

    def filter(self, record):
        def scrub(value):
            if isinstance(value, str):
                # Query strings are not needed for access diagnostics and can
                # carry nested or alternatively encoded bearer credentials.
                value = re.sub(r"\?[^\s\"]*", "?[redacted]", value)
                return re.sub(
                    r"(?i)(/s/|%2fs%2f)[A-Za-z0-9_.%-]+", r"\1[redacted]", value
                )
            return value

        if isinstance(record.args, tuple):
            record.args = tuple(scrub(arg) for arg in record.args)
        record.msg = scrub(record.msg)
        return True
