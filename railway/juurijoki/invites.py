"""Invitations and recovery links: one-time links that sign a user in.

Whoever adds a user does not give them a password. The account is created
with a random password nobody sees, and POST /api/juurijoki/invites/<name>/
returns a login link (see passwordless.py), valid for 7 days, which signs
the user in once; the page it opens then offers to add a passkey. With an
e-mail account set up, the link is also sent to the user, in Finnish and
English. An administrator creates a link the same way for a user who has
lost their passkey and cannot get e-mail.

A link signs its holder in as the user, so only someone with a higher role
than the user may create one, as for setting another user's password in
Gramps Web API.
"""

import datetime

from flask import Flask, current_app, jsonify, request
from flask_jwt_extended import verify_jwt_in_request
from gramps_webapi.api.auth import has_permissions
from gramps_webapi.api.resources.user import abort_unless_lower_role
from gramps_webapi.api.util import (
    abort_with_message,
    get_config,
    get_tree_from_jwt,
    send_email,
)
from gramps_webapi.auth import get_guid, get_tree, get_user_details
from gramps_webapi.auth.const import PERM_ADD_OTHER_TREE_USER, PERM_EDIT_OTHER_USER

from .passwordless import create_login_token, login_link_url
from .userlinks import MSG_LINK_FIRST, get_link

INVITES_PATH = "/api/juurijoki/invites/"
VALID_FOR = datetime.timedelta(days=7)

MSG_NO_EMAIL = "The user has no e-mail address."


def email_configured():
    """Whether the server has an e-mail account to send from.

    The settings come from the user database, as set in the frontend's
    administration settings, or else from the environment.
    """
    return bool(get_config("DEFAULT_FROM_EMAIL")) and get_config(
        "EMAIL_HOST"
    ) not in (None, "", "localhost")


# Both languages in every invitation: the recipient's language is not known
# when it is sent. The page the link opens follows their browser.
INVITE_SUBJECT = "Kutsu sukupuuhun / Invitation to the family tree"


def invite_email_body(full_name, user_name, url):
    """The invitation in Finnish, then in English, with the link in each."""
    fi_greeting = f"Hei {full_name}," if full_name else "Hei,"
    en_greeting = f"Hello {full_name}," if full_name else "Hello,"
    return (
        "(In English below)\n\n"
        f"{fi_greeting}\n\n"
        "sinulle on luotu käyttäjätunnus sukupuuhun.\n\n"
        f"Käyttäjätunnus: {user_name}\n\n"
        "Kirjaudu sisään tästä linkistä. Sen jälkeen voit luoda itsellesi "
        "pääsyavaimen (passkey), jolla kirjaudut jatkossa ilman salasanaa:\n"
        f"{url}\n\n"
        "Linkki on voimassa 7 vuorokautta ja toimii vain kerran. "
        "Jos se ehtii vanhentua, pyydä uusi linkki ylläpitäjältä.\n\n"
        "----------------------------------------\n\n"
        f"{en_greeting}\n\n"
        "a user account has been created for you in the family tree.\n\n"
        f"User name: {user_name}\n\n"
        "Sign in with this link. You can then add a passkey, with which you "
        "sign in from then on without a password:\n"
        f"{url}\n\n"
        "The link is valid for 7 days and works only once. "
        "If it expires, ask the administrator for a new link.\n"
    )


def _create_invite(user_name):
    verify_jwt_in_request()
    if not has_permissions({PERM_EDIT_OTHER_USER}):
        abort_with_message(403, "Forbidden")
    try:
        user_id = str(get_guid(user_name))
    except ValueError:
        abort_with_message(404, "User not found")
    if get_tree(user_id) not in (get_tree_from_jwt(), None):
        abort_with_message(404, "User not found")
    abort_unless_lower_role(user_id)
    is_admin = has_permissions({PERM_ADD_OTHER_TREE_USER})
    if not is_admin and get_link(user_id) is None:
        abort_with_message(422, MSG_LINK_FIRST)

    token = create_login_token(user_id, "invite", VALID_FOR)
    url = login_link_url(token, "invite")
    expires = datetime.datetime.now(datetime.timezone.utc) + VALID_FOR

    email_sent = False
    email_error = None
    wants_email = request.args.get("send_email", "1") != "0"
    if wants_email and email_configured():
        details = get_user_details(user_name) or {}
        email = details.get("email")
        if not email:
            email_error = MSG_NO_EMAIL
        else:
            try:
                send_email(
                    subject=INVITE_SUBJECT,
                    body=invite_email_body(
                        details.get("full_name"), user_name, url
                    ),
                    to=[email],
                )
                email_sent = True
            except Exception as exc:  # pylint: disable=broad-except
                current_app.logger.warning("Invitation e-mail failed: %s", exc)
                email_error = "The e-mail could not be sent."
    return jsonify(
        {
            "url": url,
            "expires": expires.isoformat(),
            "email_configured": email_configured(),
            "email_sent": email_sent,
            "email_error": email_error,
        }
    )


def init_app(app: Flask) -> None:
    app.add_url_rule(
        INVITES_PATH + "<string:user_name>/",
        "juurijoki_invite",
        _create_invite,
        methods=["POST"],
    )
