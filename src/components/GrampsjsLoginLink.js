/*
The page a one-time login link opens (/login-link?token=...): an e-mailed
sign-in link, an invitation or a recovery link from an administrator. It
signs in, then offers to add a passkey when the account has none, so that
the next sign-in needs neither a link nor a password.
*/
import {html, css, LitElement} from 'lit'

import '@material/web/button/filled-button'
import '@material/web/button/text-button'
import '@material/web/progress/circular-progress.js'

import {sharedStyles} from '../SharedStyles.js'
import {GrampsjsAppStateMixin} from '../mixins/GrampsjsAppStateMixin.js'
import {passwordPageLang, pwText} from '../passwordPages.js'
import {
  addPasskey,
  defaultPasskeyName,
  passkeysSupported,
  postJson,
  storeTokens,
} from '../passkeys.js'

// One verification per token for the life of the page: the app may render
// this page anew once the tokens are stored, and a second request would find
// the one-time token used up
const verifications = new Map()
// the token of this page load, kept after it leaves the address bar
let pageToken = ''
// a verified link, for a reload of the page (the app reloads once it finds
// the stored tokens): {offer: true} while the passkey offer is open
const SESSION_KEY = 'grampsjs_login_link'

function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null')
  } catch (e) {
    return null
  }
}

function writeSession(value) {
  try {
    if (value) sessionStorage.setItem(SESSION_KEY, JSON.stringify(value))
    else sessionStorage.removeItem(SESSION_KEY)
  } catch (e) {
    // no session storage: a reload then starts over at the login page
  }
}

function verifyOnce(token) {
  if (!verifications.has(token)) {
    verifications.set(
      token,
      postJson('/api/juurijoki/login-link/verify/', {token})
    )
  }
  return verifications.get(token)
}

// What went wrong with a link, from the API's answer
export function loginLinkError(status) {
  if (status === 409) return 'This link has already been used.'
  if (status === 401) return 'This link has expired. Ask for a new link.'
  if (status === 403) return 'This account is disabled.'
  if ([400, 404, 422].includes(status)) {
    return 'This link is not valid. Ask for a new link.'
  }
  if (!status) return 'No connection to the server. Try again.'
  return 'Something went wrong on the server. Try again later.'
}

class GrampsjsLoginLink extends GrampsjsAppStateMixin(LitElement) {
  static get styles() {
    return [
      sharedStyles,
      css`
        #container {
          margin: auto;
          width: 100%;
          max-width: 25em;
        }

        .box {
          margin: auto;
          max-width: 90vw;
          position: relative;
          top: 15vh;
        }

        md-filled-button {
          width: 100%;
          margin-top: var(--grampsjs-space-2);
        }

        md-text-button {
          width: 100%;
          margin-top: var(--grampsjs-space-1);
        }

        .error {
          color: var(--grampsjs-alert-error-font-color);
        }

        .hint {
          color: var(--grampsjs-text-secondary-color);
          font-size: var(--grampsjs-font-size-sm);
        }
      `,
    ]
  }

  static get properties() {
    return {
      _state: {type: String},
      _error: {type: String},
      _busy: {type: Boolean},
    }
  }

  constructor() {
    super()
    // verifying | offer | error | added
    this._state = 'verifying'
    this._error = ''
    this._busy = false
    this._lang = passwordPageLang()
    this._accessToken = ''
    this._started = false
  }

  _t(text, ...args) {
    return pwText(this._lang, text, ...args)
  }

  firstUpdated() {
    this._verify()
  }

  async _verify() {
    if (this._started) return
    this._started = true
    const params = new URLSearchParams(window.location.search)
    const token = params.get('token') || pageToken
    pageToken = token
    const session = readSession()
    if (!token && session?.offer) {
      // this page again, after a reload, with the link already used
      this._accessToken = localStorage.getItem('access_token') || ''
      this._state = 'offer'
      return
    }
    if (!token) {
      this._state = 'error'
      this._error = 'This link is not valid. Ask for a new link.'
      return
    }
    const res = await verifyOnce(token)
    if (res.status !== 0) {
      // the token is used up, or no good: keep it out of the address bar and
      // history (on a lost connection it stays, so that a reload tries again)
      window.history.replaceState({}, '', '/login-link')
    }
    if (res.status !== 200) {
      this._state = 'error'
      this._error = loginLinkError(res.status)
      return
    }
    storeTokens(res.data)
    this._accessToken = res.data.access_token
    if (!res.data.has_passkey && passkeysSupported()) {
      writeSession({offer: true})
      this._state = 'offer'
    } else {
      this._continue()
    }
  }

  // into the app, which reads the stored tokens on load
  // eslint-disable-next-line class-methods-use-this
  _continue() {
    writeSession(null)
    document.location.href = '/'
  }

  async _add() {
    this._busy = true
    this._error = ''
    const res = await addPasskey(
      (path, body) => postJson(path, body, this._accessToken),
      defaultPasskeyName()
    )
    this._busy = false
    if (res.ok) {
      this._state = 'added'
    } else if (res.status !== 'cancelled') {
      this._error =
        'The passkey could not be added. You can add it later in your settings.'
    }
  }

  render() {
    return html`<div id="container" lang="${this._lang}">
      <div class="box">${this._renderState()}</div>
    </div>`
  }

  _renderState() {
    if (this._state === 'verifying') {
      return html`<h2>${this._t('Signing in…')}</h2>
        <md-circular-progress indeterminate></md-circular-progress>`
    }
    if (this._state === 'error') {
      return html`<h2>${this._t('Sign-in link')}</h2>
        <p class="error" role="alert">${this._t(this._error)}</p>
        <md-filled-button href="/login">${this._t('Log in')}</md-filled-button>`
    }
    if (this._state === 'added') {
      return html`<h2>${this._t('Passkey added')}</h2>
        <p>
          ${this._t(
            'From now on, sign in with "Sign in with a passkey" on this device.'
          )}
        </p>
        <md-filled-button @click="${this._continue}"
          >${this._t('Continue')}</md-filled-button
        >`
    }
    return html`<h2>${this._t('You are signed in')}</h2>
      <p>
        ${this._t(
          'Add a passkey to sign in next time with your fingerprint, face or device PIN, without a password or a link.'
        )}
      </p>
      ${this._error
        ? html`<p class="error" role="alert">${this._t(this._error)}</p>`
        : ''}
      <md-filled-button ?disabled="${this._busy}" @click="${this._add}"
        >${this._t('Add a passkey')}</md-filled-button
      >
      <md-text-button @click="${this._continue}"
        >${this._t('Later')}</md-text-button
      >`
  }
}

window.customElements.define('grampsjs-login-link', GrampsjsLoginLink)
