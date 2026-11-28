/*
Sign-in methods, for administrators: password sign-in on or off. Passkeys
and e-mailed sign-in links are always offered (the links only when the
server can send e-mail). Password sign-in can only be turned off when
e-mail works and the administrator has a passkey, which the server checks
too (passwordless.py), so that no one is locked out.
*/
import {html, css, LitElement} from 'lit'

import '@material/web/switch/switch.js'

import {sharedStyles} from '../SharedStyles.js'
import {GrampsjsAppStateMixin} from '../mixins/GrampsjsAppStateMixin.js'
import {fireEvent} from '../util.js'
import {apiAuthConfig} from '../passkeys.js'

// Why password sign-in cannot be turned off yet, or '' if it can
export function passwordOffBlocker(config, ownPasskeys) {
  if (!config?.login_link_email) {
    return 'Set up e-mail (SMTP) before turning password sign-in off.'
  }
  if (!ownPasskeys) {
    return 'Add a passkey to your own account before turning password sign-in off.'
  }
  return ''
}

class GrampsjsSignInSettings extends GrampsjsAppStateMixin(LitElement) {
  static get styles() {
    return [
      sharedStyles,
      css`
        label.switch {
          display: flex;
          align-items: center;
          gap: var(--grampsjs-space-3);
          margin: var(--grampsjs-space-3) 0;
        }

        .hint {
          color: var(--grampsjs-text-secondary-color);
          font-size: var(--grampsjs-font-size-sm);
        }

        ul {
          padding-left: var(--grampsjs-space-5);
        }
      `,
    ]
  }

  static get properties() {
    return {
      _config: {type: Object},
      _ownPasskeys: {type: Number},
      _busy: {type: Boolean},
    }
  }

  constructor() {
    super()
    this._config = null
    this._ownPasskeys = 0
    this._busy = false
  }

  firstUpdated() {
    this._fetch()
  }

  async _fetch() {
    this._config = await apiAuthConfig()
    const keys = await this.appState.apiGet('/api/juurijoki/passkeys/')
    this._ownPasskeys = Array.isArray(keys?.data) ? keys.data.length : 0
  }

  render() {
    if (!this._config) return html``
    const on = this._config.password_login
    const blocker = on
      ? passwordOffBlocker(this._config, this._ownPasskeys)
      : ''
    return html`
      <ul>
        <li>${this._('Passkeys: always available.')}</li>
        <li>
          ${this._config.login_link_email
            ? this._('Sign-in links by e-mail: available.')
            : this._(
                'Sign-in links by e-mail: not available until e-mail (SMTP) is set up.'
              )}
        </li>
        <li>
          ${this._(
            'Sign-in links from user management: always available, for invitations and for users who have lost their passkey.'
          )}
        </li>
      </ul>
      <label class="switch">
        <md-switch
          ?selected="${on}"
          ?disabled="${this._busy || (on && !!blocker)}"
          @change="${this._toggle}"
        ></md-switch>
        ${this._('Password sign-in')}
      </label>
      ${blocker ? html`<p class="hint">${this._(blocker)}</p>` : ''}
      <p class="hint">
        ${this._(
          'With password sign-in off, no one can sign in, change or reset a password with a password; existing sessions stay signed in.'
        )}
      </p>
    `
  }

  async _toggle(e) {
    const passwordLogin = e.target.selected
    this._busy = true
    const res = await this.appState.apiPut(
      '/api/juurijoki/auth-config/',
      {password_login: passwordLogin},
      {dbChanged: false}
    )
    this._busy = false
    if ('error' in res) {
      fireEvent(this, 'grampsjs:error', {message: this._(res.error)})
      e.target.selected = !passwordLogin
      return
    }
    this._config = res.data
    fireEvent(this, 'grampsjs:notification', {
      message: passwordLogin
        ? this._('Password sign-in turned on')
        : this._('Password sign-in turned off'),
    })
  }
}

window.customElements.define(
  'grampsjs-sign-in-settings',
  GrampsjsSignInSettings
)
