"""Recovery link for an administrator who cannot sign in.

With password sign-in off, a user who has lost their passkey and gets no
e-mail cannot sign in. For a user, an administrator creates a login link in
user management; for an administrator, this creates one on the server:

    railway ssh   (or the service's shell in the Railway dashboard)
    cd /opt/juurijoki && python3 -m juurijoki.login_link <user name>

It prints a one-time link, valid for an hour, that signs the user in.
"""

import datetime
import sys

from gramps_webapi.app import create_app
from gramps_webapi.auth import get_guid

from .passwordless import create_login_token, login_link_url


def main(argv):
    if len(argv) != 2:
        print(__doc__)
        return 2
    app = create_app()
    with app.app_context():
        try:
            user_id = get_guid(argv[1])
        except ValueError:
            print(f"No user named {argv[1]!r}.", file=sys.stderr)
            return 1
        token = create_login_token(
            user_id, "recovery", datetime.timedelta(hours=1)
        )
        print(login_link_url(token, "recovery"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
