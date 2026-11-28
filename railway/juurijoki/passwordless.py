"""Sign-in without a password: passkeys and e-mailed login links.

- Passkeys (WebAuthn, with the py_webauthn library). A signed-in user adds
  passkeys to their account; anyone can then sign in with one, without
  typing a user name, as the passkeys are discoverable. They are bound to
  the site's host name (BASE_URL), so they stop working if the site moves
  to another domain and have to be added again there.
- Login links ("magic links"): one-time links that sign in. A user asks for
  one by e-mail on the login page (valid 15 minutes); invitations and the
  recovery links an administrator creates for a user are links of the same
  kind, valid longer (see invites.py). Only a hash of a link's token is
  stored.
- Password sign-in can be turned off by an administrator. Then the API's
  password login, password changes and resets are refused. It can only be
  turned off when the server can send e-mail and the administrator has a
  passkey, so that no one is locked out.

Endpoints, under /api/juurijoki/:
  GET  auth-config/                 public: which sign-in methods work
  PUT  auth-config/                 administrators: password sign-in on/off
  POST login-link/                  public: e-mail a login link to a user
  POST login-link/verify/           public: exchange a link's token for tokens
  POST passkeys/login/options/      public: options for signing in
  POST passkeys/login/verify/       public: verify and get tokens
  POST passkeys/register/options/   signed in: options for adding a passkey
  POST passkeys/register/verify/    signed in: verify and store it
  GET  passkeys/                    signed in: own passkeys
  DELETE passkeys/<id>/             signed in: remove an own passkey

An administrator locked out of the site can get a recovery link on the
server: python -m juurijoki.login_link <user name> (see login_link.py).
"""

import datetime
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
import uuid
from contextlib import closing
from urllib.parse import urlparse

from flask import Flask, current_app, jsonify, request
from flask_jwt_extended import get_jwt_identity, verify_jwt_in_request
from gramps_webapi.api.auth import has_permissions
from gramps_webapi.api.ratelimiter import limiter
from gramps_webapi.api.resources.token import (
    get_tokens,
    get_tree_id_and_permissions,
)
from gramps_webapi.api.util import abort_with_message, get_config, send_email
from gramps_webapi.auth import get_guid, get_name, get_role, get_user_details
from gramps_webapi.auth.const import PERM_EDIT_SETTINGS, ROLE_GUEST
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

DB_PATH = os.environ.get("JUURIJOKI_AUTH_DB", "/data/users/juurijoki_auth.sqlite")
PREFIX = "/api/juurijoki/"
CHALLENGE_SECONDS = 300
EMAIL_LINK_VALID = datetime.timedelta(minutes=15)

MSG_PASSWORD_OFF = "Password sign-in is turned off."
MSG_LINK_INVALID = "This link is not valid. Ask for a new link."
MSG_LINK_USED = "This link has already been used."
MSG_LINK_EXPIRED = "This link has expired. Ask for a new link."
MSG_ACCOUNT_DISABLED = "This account is disabled."
MSG_NO_EMAIL_SERVER = "The server cannot send e-mail."
MSG_PASSKEY_UNKNOWN = "This passkey is not known here."
MSG_PASSKEY_FAILED = "The passkey could not be verified."
MSG_NEED_EMAIL = "Set up e-mail (SMTP) before turning password sign-in off."
MSG_NEED_PASSKEY = "Add a passkey to your own account before turning password sign-in off."

# API paths that use a password, refused while password sign-in is off
PASSWORD_PATHS = [
    ("POST", re.compile(r"^/api/token/$")),
    ("POST", re.compile(r"^/api/users/[^/]+/password/reset/trigger/$")),
    ("POST", re.compile(r"^/api/users/-/password/reset/$")),
    ("POST", re.compile(r"^/api/users/[^/]+/password/change/$")),
    ("POST", re.compile(r"^/api/juurijoki/password-reset/[^/]+/$")),
    ("POST", re.compile(r"^/api/register/$")),
]


# --- storage ---------------------------------------------------------------


def _connect():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(
        "CREATE TABLE IF NOT EXISTS passkeys ("
        " id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key BLOB NOT NULL,"
        " sign_count INTEGER NOT NULL, name TEXT, created REAL, last_used REAL);"
        "CREATE TABLE IF NOT EXISTS challenges ("
        " id TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id TEXT,"
        " challenge BLOB NOT NULL, expires REAL NOT NULL);"
        "CREATE TABLE IF NOT EXISTS login_tokens ("
        " hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, purpose TEXT NOT NULL,"
        " expires REAL NOT NULL, used REAL);"
        "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);"
    )
    return conn


def _setting(key, default=None):
    with closing(_connect()) as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row[0] if row else default


def _set_setting(key, value):
    with closing(_connect()) as conn, conn:
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?)"
            " ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            (key, value),
        )


def password_login_enabled():
    return _setting("password_login", "1") == "1"


def user_passkeys(user_id):
    with closing(_connect()) as conn:
        rows = conn.execute(
            "SELECT id, name, created, last_used FROM passkeys WHERE user_id = ?"
            " ORDER BY created",
            (user_id,),
        ).fetchall()
    return [
        {"id": r[0], "name": r[1] or "", "created": r[2], "last_used": r[3]}
        for r in rows
    ]


def _hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_login_token(user_id, purpose, valid_for):
    """A new one-time login token for the user; only its hash is stored."""
    token = secrets.token_urlsafe(32)
    with closing(_connect()) as conn, conn:
        conn.execute("DELETE FROM login_tokens WHERE expires < ?", (time.time(),))
        conn.execute(
            "INSERT INTO login_tokens (hash, user_id, purpose, expires)"
            " VALUES (?, ?, ?, ?)",
            (_hash(token), str(user_id), purpose, time.time() + valid_for.total_seconds()),
        )
    return token


def login_link_url(token, reason):
    base_url = (get_config("BASE_URL") or "").rstrip("/")
    return f"{base_url}/login-link?token={token}&reason={reason}"


def _consume_login_token(token):
    """(user_id, purpose) of a valid token, which is used up; else aborts."""
    if not token:
        abort_with_message(422, MSG_LINK_INVALID)
    with closing(_connect()) as conn, conn:
        row = conn.execute(
            "SELECT user_id, purpose, expires, used FROM login_tokens WHERE hash = ?",
            (_hash(token),),
        ).fetchone()
        if row is None:
            abort_with_message(422, MSG_LINK_INVALID)
        user_id, purpose, expires, used = row
        if used:
            abort_with_message(409, MSG_LINK_USED)
        if expires < time.time():
            abort_with_message(401, MSG_LINK_EXPIRED)
        # only one request can use the token, even when two arrive at once
        changed = conn.execute(
            "UPDATE login_tokens SET used = ? WHERE hash = ? AND used IS NULL",
            (time.time(), _hash(token)),
        ).rowcount
    if changed != 1:
        abort_with_message(409, MSG_LINK_USED)
    return user_id, purpose


def _save_challenge(kind, challenge, user_id=None):
    challenge_id = secrets.token_urlsafe(16)
    with closing(_connect()) as conn, conn:
        conn.execute("DELETE FROM challenges WHERE expires < ?", (time.time(),))
        conn.execute(
            "INSERT INTO challenges (id, kind, user_id, challenge, expires)"
            " VALUES (?, ?, ?, ?, ?)",
            (challenge_id, kind, user_id, challenge, time.time() + CHALLENGE_SECONDS),
        )
    return challenge_id


def _take_challenge(challenge_id, kind, user_id=None):
    """The challenge, removed so that it is used once; else aborts."""
    with closing(_connect()) as conn, conn:
        row = conn.execute(
            "SELECT challenge, user_id, expires FROM challenges"
            " WHERE id = ? AND kind = ?",
            (challenge_id or "", kind),
        ).fetchone()
        conn.execute("DELETE FROM challenges WHERE id = ?", (challenge_id or "",))
    if row is None or row[2] < time.time() or (user_id and row[1] != user_id):
        abort_with_message(422, MSG_PASSKEY_FAILED)
    return row[0]


# --- helpers ---------------------------------------------------------------


def email_configured():
    return bool(get_config("DEFAULT_FROM_EMAIL")) and get_config("EMAIL_HOST") not in (
        None,
        "",
        "localhost",
    )


def relying_party():
    """(rp_id, origin): the host name and origin of the site, from BASE_URL."""
    base_url = os.environ.get("JUURIJOKI_WEBAUTHN_ORIGIN") or get_config("BASE_URL") or ""
    parsed = urlparse(base_url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    rp_id = os.environ.get("JUURIJOKI_WEBAUTHN_RP_ID") or parsed.hostname or ""
    return rp_id, origin


def _tokens_for(user_id):
    """Access and refresh tokens, as the API's password login gives them."""
    user_id = str(user_id)
    try:
        role = get_role(user_id)
        user_name = get_name(uuid.UUID(user_id))
    except ValueError:
        abort_with_message(422, MSG_LINK_INVALID)
    if role < ROLE_GUEST:
        abort_with_message(403, MSG_ACCOUNT_DISABLED)
    tree_id, permissions = get_tree_id_and_permissions(
        user_id=user_id, username=user_name
    )
    return get_tokens(
        user_id=user_id,
        permissions=permissions,
        tree_id=tree_id,
        include_refresh=True,
        fresh=True,
    )


def _signed_in_user():
    verify_jwt_in_request()
    return str(get_jwt_identity())


def _lang():
    body = request.get_json(silent=True) or {}
    lang = body.get("lang")
    if not lang and request.accept_languages:
        lang = next(iter(request.accept_languages.values()), "")
    return "fi" if str(lang or "").lower().startswith("fi") else "en"


EMAIL_TEXTS = {
    "fi": (
        "Kirjautumislinkki",
        "Hei {name},\n\nkirjaudu sukupuuhun tästä linkistä:\n{url}\n\n"
        "Linkki on voimassa 15 minuuttia ja toimii vain kerran.\n\n"
        "Jos et pyytänyt linkkiä, voit jättää tämän viestin huomiotta.\n",
    ),
    "en": (
        "Your sign-in link",
        "Hello {name},\n\nsign in to the family tree with this link:\n{url}\n\n"
        "The link is valid for 15 minutes and works only once.\n\n"
        "If you did not ask for it, you can ignore this message.\n",
    ),
}


# --- endpoints ---------------------------------------------------------------


def _auth_config():
    return jsonify(
        {
            "password_login": password_login_enabled(),
            "login_link_email": email_configured(),
            "passkeys": True,
        }
    )


def _set_auth_config():
    user_id = _signed_in_user()
    if not has_permissions({PERM_EDIT_SETTINGS}):
        abort_with_message(403, "Forbidden")
    body = request.get_json(silent=True) or {}
    enabled = bool(body.get("password_login", True))
    if not enabled:
        if not email_configured():
            abort_with_message(422, MSG_NEED_EMAIL)
        if not user_passkeys(user_id):
            abort_with_message(422, MSG_NEED_PASSKEY)
    _set_setting("password_login", "1" if enabled else "0")
    return _auth_config()


@limiter.limit("1/second")
def _request_login_link():
    if not email_configured():
        abort_with_message(503, MSG_NO_EMAIL_SERVER)
    body = request.get_json(silent=True) or {}
    user_name = str(body.get("username") or "").strip()
    details = get_user_details(user_name) if user_name else None
    email = (details or {}).get("email")
    # the same answer whether the user exists or not
    if not email:
        return "", 201

    user_id = str(get_guid(user_name))
    if get_role(user_id) < ROLE_GUEST:
        return "", 201
    token = create_login_token(user_id, "email", EMAIL_LINK_VALID)
    subject, text = EMAIL_TEXTS[_lang()]
    name = details.get("full_name") or user_name
    try:
        send_email(
            subject=subject,
            body=text.format(name=name, url=login_link_url(token, "email")),
            to=[email],
        )
    except ValueError as exc:
        current_app.logger.error("Login link e-mail failed: %s", exc)
        abort_with_message(500, "Error while trying to send e-mail")
    return "", 201


@limiter.limit("2/second")
def _verify_login_link():
    body = request.get_json(silent=True) or {}
    user_id, purpose = _consume_login_token(str(body.get("token") or ""))
    tokens = _tokens_for(user_id)
    tokens["purpose"] = purpose
    tokens["has_passkey"] = bool(user_passkeys(user_id))
    return jsonify(tokens)


def _register_options():
    user_id = _signed_in_user()
    user_name = get_name(uuid.UUID(user_id))
    details = get_user_details(user_name) or {}
    rp_id, _ = relying_party()
    options = generate_registration_options(
        rp_id=rp_id,
        rp_name="Gramps Web",
        user_name=user_name,
        user_id=uuid.UUID(user_id).bytes,
        user_display_name=details.get("full_name") or user_name,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(p["id"]))
            for p in user_passkeys(user_id)
        ],
    )
    challenge_id = _save_challenge("register", options.challenge, user_id)
    return jsonify(
        {"challenge_id": challenge_id, "options": json.loads(options_to_json(options))}
    )


def _register_verify():
    user_id = _signed_in_user()
    body = request.get_json(silent=True) or {}
    challenge = _take_challenge(body.get("challenge_id"), "register", user_id)
    rp_id, origin = relying_party()
    try:
        verified = verify_registration_response(
            credential=body.get("credential") or {},
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
        )
    except Exception as exc:  # pylint: disable=broad-except
        current_app.logger.warning("Passkey registration failed: %s", exc)
        abort_with_message(422, MSG_PASSKEY_FAILED)
    name = str(body.get("name") or "").strip()[:60]
    with closing(_connect()) as conn, conn:
        conn.execute(
            "INSERT INTO passkeys (id, user_id, public_key, sign_count, name, created)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                bytes_to_base64url(verified.credential_id),
                user_id,
                verified.credential_public_key,
                verified.sign_count,
                name,
                time.time(),
            ),
        )
    return jsonify(user_passkeys(user_id)), 201


def _list_passkeys():
    return jsonify(user_passkeys(_signed_in_user()))


def _delete_passkey(passkey_id):
    user_id = _signed_in_user()
    with closing(_connect()) as conn, conn:
        deleted = conn.execute(
            "DELETE FROM passkeys WHERE id = ? AND user_id = ?", (passkey_id, user_id)
        ).rowcount
    if not deleted:
        abort_with_message(404, "Not found")
    return jsonify(user_passkeys(user_id))


@limiter.limit("2/second")
def _login_options():
    rp_id, _ = relying_party()
    options = generate_authentication_options(
        rp_id=rp_id, user_verification=UserVerificationRequirement.PREFERRED
    )
    challenge_id = _save_challenge("login", options.challenge)
    return jsonify(
        {"challenge_id": challenge_id, "options": json.loads(options_to_json(options))}
    )


@limiter.limit("2/second")
def _login_verify():
    body = request.get_json(silent=True) or {}
    challenge = _take_challenge(body.get("challenge_id"), "login")
    credential = body.get("credential") or {}
    with closing(_connect()) as conn:
        row = conn.execute(
            "SELECT user_id, public_key, sign_count FROM passkeys WHERE id = ?",
            (str(credential.get("id") or ""),),
        ).fetchone()
    if row is None:
        abort_with_message(422, MSG_PASSKEY_UNKNOWN)
    user_id, public_key, sign_count = row
    rp_id, origin = relying_party()
    try:
        verified = verify_authentication_response(
            credential=credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            credential_public_key=public_key,
            credential_current_sign_count=sign_count,
        )
    except Exception as exc:  # pylint: disable=broad-except
        current_app.logger.warning("Passkey sign-in failed: %s", exc)
        abort_with_message(422, MSG_PASSKEY_FAILED)
    with closing(_connect()) as conn, conn:
        conn.execute(
            "UPDATE passkeys SET sign_count = ?, last_used = ? WHERE id = ?",
            (verified.new_sign_count, time.time(), str(credential.get("id"))),
        )
    return jsonify(_tokens_for(user_id))


def _before_request():
    if password_login_enabled():
        return None
    for method, pattern in PASSWORD_PATHS:
        if request.method == method and pattern.match(request.path):
            abort_with_message(403, MSG_PASSWORD_OFF, error_type="password_login_off")
    return None


def init_app(app: Flask) -> None:
    app.before_request(_before_request)
    rules = [
        ("auth-config/", _auth_config, ["GET"]),
        ("auth-config/", _set_auth_config, ["PUT"]),
        ("login-link/", _request_login_link, ["POST"]),
        ("login-link/verify/", _verify_login_link, ["POST"]),
        ("passkeys/", _list_passkeys, ["GET"]),
        ("passkeys/<string:passkey_id>/", _delete_passkey, ["DELETE"]),
        ("passkeys/register/options/", _register_options, ["POST"]),
        ("passkeys/register/verify/", _register_verify, ["POST"]),
        ("passkeys/login/options/", _login_options, ["POST"]),
        ("passkeys/login/verify/", _login_verify, ["POST"]),
    ]
    for path, view, methods in rules:
        app.add_url_rule(
            PREFIX + path,
            f"juurijoki_{view.__name__.strip('_')}",
            view,
            methods=methods,
        )
