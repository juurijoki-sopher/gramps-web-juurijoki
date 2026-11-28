/* eslint-disable lit-a11y/click-events-have-key-events */
import {html, css, LitElement} from 'lit'

import '@material/web/progress/circular-progress.js'
import '@material/web/button/filled-button'
import '@material/web/button/filled-tonal-button.js'

import {mdiCheckCircle} from '@mdi/js'

import './GrampsjsIcon.js'
import {renderOidcButtons} from './GrampsjsOidcButton.js'
import {sharedStyles} from '../SharedStyles.js'
import {
  apiGetTokens,
  apiResetPassword,
  apiGetOIDCConfig,
  apiGetRegistrationEnabled,
  apiOIDCLogin,
} from '../api.js'
import {fireEvent} from '../util.js'
import {passwordPageLang, pwText} from '../passwordPages.js'
import {
  apiAuthConfig,
  passkeysSupported,
  postJson,
  signInWithPasskey,
} from '../passkeys.js'
import {GrampsjsAppStateMixin} from '../mixins/GrampsjsAppStateMixin.js'

// What to tell after a failed reset request, by the response's status
export function resetErrorText(status) {
  if (status === 429) return 'Too many attempts. Wait a moment and try again.'
  if (status === 0) return 'No connection to the server. Try again.'
  if (status === 405) return 'Password sign-in is turned off on this site.'
  // the reset endpoint answers 500 when the e-mail cannot be sent
  if (status === 500) {
    return 'The e-mail could not be sent. Try again later or contact the administrator.'
  }
  return 'Something went wrong on the server. Try again later.'
}

class GrampsjsLogin extends GrampsjsAppStateMixin(LitElement) {
  static get styles() {
    return [
      sharedStyles,
      css`
        #login-container {
          margin: auto;
          height: 100%;
          width: 100%;
          max-width: 25em;
        }

        #login-form {
          margin: auto;
          max-width: 90vw;
          position: relative;
          top: 20vh;
        }

        #login-form md-filled-button {
          width: 100%;
          margin-bottom: 0.5em;
        }

        /* Native outlined text field */
        .text-field-wrapper {
          position: relative;
          width: 100%;
          margin-bottom: 0.7em;
        }

        .text-field-wrapper input {
          width: 100%;
          height: 56px;
          padding: 20px 16px 8px;
          border: 1px solid var(--md-sys-color-outline);
          border-radius: var(--grampsjs-radius-xs);
          background: transparent;
          color: var(--md-sys-color-on-surface);
          font-family: var(--grampsjs-body-font-family);
          font-size: var(--grampsjs-font-size-md);
          font-weight: 400;
          box-sizing: border-box;
          outline: none;
          transition: border-color 0.15s ease;
          caret-color: var(--md-sys-color-primary);
        }

        .text-field-wrapper input:hover:not(:focus) {
          border-color: var(--md-sys-color-on-surface);
        }

        .text-field-wrapper input:focus {
          border: 2px solid var(--md-sys-color-primary);
          /* keep text position stable when border widens */
          padding: 19px 15px 7px;
        }

        .text-field-wrapper label {
          /* override sharedStyles label rules */
          display: block;
          position: absolute;
          left: 12px;
          top: 50%;
          transform: translateY(-50%);
          color: var(--md-sys-color-on-surface-variant);
          font-size: var(--grampsjs-font-size-md);
          font-weight: 400;
          line-height: 1;
          padding: 0 4px;
          pointer-events: none;
          background: transparent;
          transition: top 0.15s ease, font-size 0.15s ease, color 0.15s ease;
          gap: 0;
          place-items: initial;
        }

        /* Float label when focused or filled */
        .text-field-wrapper input:focus ~ label,
        .text-field-wrapper input:not(:placeholder-shown) ~ label {
          top: 0;
          font-size: var(--grampsjs-font-size-2xs);
          background: var(--md-sys-color-background);
        }

        .text-field-wrapper input:focus ~ label {
          color: var(--md-sys-color-primary);
        }

        .button-container {
          display: flex;
          gap: 0.5em;
          margin-top: 1em;
          margin-bottom: 0.5em;
          --button-height: 48px;
        }

        .button-container md-filled-tonal-button,
        .button-container md-filled-button {
          flex: 1;
          height: var(--button-height);
        }

        .button-container md-filled-tonal-button {
          --md-filled-tonal-button-container-height: var(--button-height);
          --md-filled-tonal-button-leading-space: 8px;
          --md-filled-tonal-button-trailing-space: 8px;
          --md-filled-tonal-button-top-space: 0px;
          --md-filled-tonal-button-bottom-space: 0px;
          min-height: var(--button-height);
          max-height: var(--button-height);
        }

        .button-container md-filled-button {
          --md-filled-button-container-height: var(--button-height);
          --md-filled-button-leading-space: 8px;
          --md-filled-button-trailing-space: 8px;
          --md-filled-button-with-leading-icon-leading-space: 8px;
          --md-filled-button-with-leading-icon-trailing-space: 8px;
          --md-filled-button-top-space: 0px;
          --md-filled-button-bottom-space: 0px;
          min-height: var(--button-height);
          max-height: var(--button-height);
        }

        .button-container md-filled-button::part(container) {
          height: var(--button-height);
        }

        p.reset-link {
          padding-top: 1em;
          font-size: 0.9em;
        }

        p.forgot-password {
          text-align: center;
          font-size: 0.85em;
          margin-top: 0.75em;
          margin-bottom: 1.5em;
        }

        .reset-hint {
          color: var(--grampsjs-text-secondary-color);
          font-size: var(--grampsjs-font-size-sm);
        }

        p.success {
          padding-top: 1em;
          color: var(--grampsjs-alert-success-font-color);
          font-size: 1.2em;
          font-weight: 400;
          --mdc-icon-size: 1.6em;
          line-height: 1.4em;
          text-align: center;
        }

        md-filled-button md-circular-progress {
          --md-circular-progress-size: 22px;
          --md-circular-progress-active-indicator-width: 18;
          --md-circular-progress-active-indicator-color: var(
            --md-sys-color-on-primary
          );
          width: 22px;
          height: 22px;
          margin: -2px;
        }

        hr {
          margin-top: 2em;
          margin-bottom: 2em;
        }

        .passwordless {
          display: flex;
          flex-direction: column;
          gap: var(--grampsjs-space-2);
          margin-bottom: var(--grampsjs-space-2);
        }

        .passwordless md-filled-button,
        .passwordless md-filled-tonal-button {
          width: 100%;
        }

        p.or {
          text-align: center;
          color: var(--grampsjs-text-secondary-color);
          font-size: var(--grampsjs-font-size-sm);
          margin: var(--grampsjs-space-3) 0;
        }
      `,
    ]
  }

  static get properties() {
    return {
      resetpw: {type: Boolean},
      isFormValid: {type: Boolean},
      credentials: {type: Object},
      tree: {type: String},
      oidcConfig: {type: Object},
      _loggingIn: {type: Boolean},
      _oidcProvider: {type: String},
      _registrationEnabled: {type: Boolean},
      // which sign-in methods the server offers (passwordless.py)
      _authConfig: {type: Object},
      _linkMode: {type: Boolean},
      _linkSent: {type: Boolean},
      _passkeyBusy: {type: Boolean},
    }
  }

  constructor() {
    super()
    this.resetpw = false
    this.isFormValid = false
    this.credentials = {}
    this.tree = ''
    this.oidcConfig = {}
    this._loggingIn = false
    this._oidcProvider = ''
    // undefined while loading, null when the server does not say
    this._registrationEnabled = undefined
    this._authConfig = null
    this._linkMode = false
    this._linkSent = false
    this._passkeyBusy = false
    this._boundHandlePageShow = this._handlePageShow.bind(this)
  }

  willUpdate(changed) {
    if (changed.has('tree')) {
      this._loadRegistrationEnabled()
    }
  }

  async _loadRegistrationEnabled() {
    const {tree} = this
    this._registrationEnabled = undefined
    const enabled = await apiGetRegistrationEnabled(tree)
    if (this.tree === tree) {
      this._registrationEnabled = enabled
    }
  }

  // Hidden while loading, so that servers without registration never
  // flash the button.
  _showRegisterButton() {
    if (window.grampsjsConfig.hideRegisterLink) {
      return false
    }
    return (
      this._registrationEnabled === true || this._registrationEnabled === null
    )
  }

  async connectedCallback() {
    super.connectedCallback()
    window.addEventListener('pageshow', this._boundHandlePageShow)
    apiAuthConfig().then(config => {
      this._authConfig = config
    })
    const config = await apiGetOIDCConfig()
    if (!config.error) {
      this.oidcConfig = config

      if (
        config.enabled &&
        config.disable_local_auth &&
        config.auto_redirect &&
        config.providers &&
        config.providers.length === 1
      ) {
        requestAnimationFrame(() =>
          this._submitOIDCLogin(config.providers[0].id)
        )
      }
    }
  }

  disconnectedCallback() {
    window.removeEventListener('pageshow', this._boundHandlePageShow)
    super.disconnectedCallback()
  }

  // a page restored from the back/forward cache must not keep showing
  // a login in progress
  _handlePageShow(e) {
    if (e.persisted) {
      this._loggingIn = false
      this._oidcProvider = ''
    }
  }

  render() {
    if (this.resetpw) {
      return this._renderResetPw()
    }
    if (this._linkMode) {
      return this._renderLoginLink()
    }
    return this._renderLogin()
  }

  get _passwordLogin() {
    // until the server has answered, and on servers without the passwordless
    // additions, the password form stays
    return this._authConfig?.password_login !== false
  }

  _renderPasswordless() {
    const passkeys = this._authConfig?.passkeys && passkeysSupported()
    const link = this._authConfig?.login_link_email
    if (!passkeys && !link) return ''
    return html`
      <div class="passwordless">
        ${passkeys
          ? html`<md-filled-button
              class="passkey"
              ?disabled="${this._passkeyBusy}"
              @click="${this._submitPasskey}"
            >
              ${this._passkeyBusy
                ? html`<md-circular-progress
                    slot="icon"
                    indeterminate
                  ></md-circular-progress>`
                : ''}
              ${this._('Sign in with a passkey')}
            </md-filled-button>`
          : ''}
        ${link
          ? html`<md-filled-tonal-button
              @click="${() => {
                this._linkMode = true
                this._linkSent = false
              }}"
            >
              ${this._('E-mail me a sign-in link')}
            </md-filled-tonal-button>`
          : ''}
      </div>
      ${this._passwordLogin ? html`<p class="or">${this._('or')}</p>` : ''}
    `
  }

  _renderLoginLink() {
    return html`
      <div id="login-container">
        <form id="login-form" @submit="${this._submitLoginLink}">
          <h2>${this._('E-mail me a sign-in link')}</h2>
          ${this._linkSent
            ? html`<p class="success">
                <grampsjs-icon
                  path="${mdiCheckCircle}"
                  color="currentColor"
                ></grampsjs-icon
                ><br />
                ${this._(
                  'If the user name exists and has an e-mail address, a sign-in link has been sent to it. The link is valid for 15 minutes.'
                )}
              </p>`
            : html`
                <p class="reset-hint">
                  ${this._(
                    'Enter your username. A one-time sign-in link will be sent to the e-mail address of the account.'
                  )}
                </p>
                <div class="text-field-wrapper">
                  <input
                    id="link-username"
                    name="username"
                    type="text"
                    autocomplete="username"
                    autocapitalize="off"
                    placeholder=" "
                  />
                  <label for="link-username">${this._('Username')}</label>
                </div>
                <md-filled-button type="submit" style="width: 100%;">
                  ${this._('Send the link')}
                </md-filled-button>
              `}
          <p class="reset-link">
            <span
              class="link"
              @click="${() => {
                this._linkMode = false
              }}"
              >${this._('Back to login')}</span
            >
          </p>
        </form>
      </div>
    `
  }

  async _submitLoginLink(e) {
    e?.preventDefault()
    const username = this.shadowRoot.getElementById('link-username')?.value
    if (!username) {
      this._showError(this._('Enter your username.'))
      return
    }
    const res = await postJson('/api/juurijoki/login-link/', {
      username,
      lang: this.appState?.i18n?.lang || passwordPageLang(),
    })
    if (res.status === 201) {
      this._linkSent = true
    } else if (res.status === 429) {
      this._showError(this._('Too many attempts. Wait a moment and try again.'))
    } else if (res.status === 503) {
      this._showError(this._('The server cannot send e-mail.'))
    } else {
      this._showError(
        res.status
          ? this._(
              'The e-mail could not be sent. Try again later or contact the administrator.'
            )
          : this._('No connection to the server. Try again.')
      )
    }
  }

  async _submitPasskey() {
    if (this._passkeyBusy) return
    this._passkeyBusy = true
    const res = await signInWithPasskey()
    if (res.status === 200) {
      document.location.href = '/'
      return
    }
    this._passkeyBusy = false
    if (res.status === 'cancelled') return
    this._showError(this._(res.message || 'The passkey could not be verified.'))
  }

  _renderLogin() {
    const localAuthDisabled =
      this.oidcConfig?.enabled && this.oidcConfig?.disable_local_auth

    return html`
      <div id="login-container">
        <form
          id="login-form"
          @submit="${this._submitLogin}"
          @keydown="${this._handleFormKeydown}"
        >
          <h2>${this._('Log in to Gramps Web')}</h2>
          ${this._renderPasswordless()}
          ${localAuthDisabled || !this._passwordLogin
            ? ''
            : html`
                <div class="text-field-wrapper">
                  <input
                    id="username"
                    name="username"
                    type="text"
                    autocomplete="username"
                    autocapitalize="off"
                    placeholder=" "
                    required
                    .value="${this.credentials.username || ''}"
                    @input="${this._credChanged}"
                    @change="${this._credChanged}"
                  />
                  <label for="username">${this._('Username')}</label>
                </div>
                <div class="text-field-wrapper">
                  <input
                    id="password"
                    name="password"
                    type="password"
                    autocomplete="current-password"
                    placeholder=" "
                    required
                    .value="${this.credentials.password || ''}"
                    @input="${this._credChanged}"
                    @change="${this._credChanged}"
                  />
                  <label for="password">${this._('Password')}</label>
                </div>
                <div class="button-container">
                  ${this._showRegisterButton()
                    ? html`
                        <md-filled-tonal-button
                          @click="${() =>
                            this._handleNav(
                              this.tree ? `register/${this.tree}` : 'register'
                            )}"
                        >
                          ${this._('Register new account')}
                        </md-filled-tonal-button>
                      `
                    : ''}
                  <md-filled-button type="submit">
                    ${this._loggingIn
                      ? html`<md-circular-progress
                          slot="icon"
                          indeterminate
                        ></md-circular-progress>`
                      : ''}
                    ${this._('login')}
                  </md-filled-button>
                </div>
                <p class="forgot-password">
                  <span
                    class="link"
                    @click="${() => {
                      this.resetpw = true
                    }}"
                    >${pwText(passwordPageLang(), 'Lost your password?')}</span
                  >
                </p>
              `}
          ${this.oidcConfig?.enabled &&
          this.oidcConfig?.providers &&
          !localAuthDisabled
            ? html`<hr />`
            : ''}
          ${this.oidcConfig?.enabled && this.oidcConfig?.providers
            ? renderOidcButtons(this.oidcConfig.providers, {
                translate: (...args) => this._(...args),
                loadingProvider: this._oidcProvider,
                onClick: id => this._submitOIDCLogin(id),
              })
            : ''}
        </form>
      </div>
    `
  }

  _handleNav(path) {
    fireEvent(this, 'nav', {path})
  }

  _credChanged(e) {
    this.credentials = {...this.credentials, [e.target.id]: e.target.value}
  }

  // md-filled-button[type="submit"] is not recognized by browsers as the
  // form's default submit button, so pressing Enter in an input does not
  // implicitly submit. Bridge it to a real submit event.
  // eslint-disable-next-line class-methods-use-this
  _handleFormKeydown(event) {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault()
      event.currentTarget.requestSubmit()
    }
  }

  _renderResetPw() {
    // Finnish or English, by the browser (see passwordPages.js)
    const lang = passwordPageLang()
    const t = text => pwText(lang, text)
    return html`
      <div id="login-container" lang="${lang}">
        <form
          id="login-form"
          @submit="${this._resetPw}"
          @keydown="${this._handleFormKeydown}"
        >
          <h2>${t('Lost your password?')}</h2>
          <div id="inner-form">
            <p class="reset-hint">
              ${t(
                'Enter your username. A link to set a new password will be sent to the e-mail address of the account.'
              )}
            </p>
            <div class="text-field-wrapper">
              <input
                id="username"
                name="username"
                type="text"
                autocomplete="username"
                autocapitalize="off"
                placeholder=" "
              />
              <label for="username">${t('Username')}</label>
            </div>
            <md-filled-button type="submit" style="width: 100%;">
              ${t('Send the link')}
            </md-filled-button>
          </div>
          <p class="success" id="reset-success" style="display:none;">
            <grampsjs-icon
              path="${mdiCheckCircle}"
              color="currentColor"
            ></grampsjs-icon
            ><br />
            ${t(
              'If the user name exists and has an e-mail address, a link to set a new password has been sent to it. The link is valid for an hour.'
            )}
          </p>
          <p class="reset-link">
            <span
              class="link"
              @click="${() => {
                this.resetpw = false
              }}"
              >${t('Back to login')}</span
            >
          </p>
        </form>
      </div>
    `
  }

  async _submitLogin(e) {
    // Prevent the native form submit/navigation
    e?.preventDefault()
    e?.stopPropagation()

    // Read directly from the DOM rather than this.credentials: autofill
    // doesn't always fire input/change events, which could otherwise leave
    // stale (empty) values in reactive state.
    const username = this.shadowRoot.getElementById('username')?.value
    const password = this.shadowRoot.getElementById('password')?.value

    if (!username || !password || this._loggingIn) {
      return
    }

    this._loggingIn = true
    apiGetTokens(username, password).then(res => {
      if ('error' in res) {
        this._loggingIn = false
        this._showError(res.error)
      } else {
        document.location.href = '/'
      }
    })
  }

  async _submitOIDCLogin(providerId) {
    if (!providerId) {
      this._showError('No OIDC provider specified')
      return
    }
    this._oidcProvider = providerId
    const res = await apiOIDCLogin(providerId, this.tree)
    if ('error' in res) {
      this._oidcProvider = ''
      this._showError(res.error)
    }
  }

  async _resetPw(e) {
    e?.preventDefault()
    e?.stopPropagation()

    const lang = passwordPageLang()
    const userField = this.shadowRoot.getElementById('username')
    if (userField.value === '') {
      this._showError(pwText(lang, 'Enter your username.'))
      return
    }
    const res = await apiResetPassword(userField.value, lang)
    const innerForm = this.shadowRoot.getElementById('inner-form')
    const divSuccess = this.shadowRoot.getElementById('reset-success')
    if ('error' in res) {
      this._showError(pwText(lang, resetErrorText(res.status)))
    } else {
      divSuccess.style.display = 'block'
      innerForm.style.display = 'none'
    }
  }

  _showError(message) {
    fireEvent(this, 'grampsjs:error', {message})
  }
}

window.customElements.define('grampsjs-login', GrampsjsLogin)
