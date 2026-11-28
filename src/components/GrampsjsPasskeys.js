/*
The signed-in user's passkeys in their settings: listed with the date they
were added and last used, added and removed. See passkeys.js.
*/
import {html, css, LitElement} from 'lit'

import '@material/web/button/outlined-button'
import '@material/web/iconbutton/icon-button'

import {mdiDeleteForever, mdiKeyPlus} from '@mdi/js'

import {sharedStyles} from '../SharedStyles.js'
import {GrampsjsAppStateMixin} from '../mixins/GrampsjsAppStateMixin.js'
import {fireEvent} from '../util.js'
import {
  addPasskey,
  appStatePost,
  defaultPasskeyName,
  passkeysSupported,
} from '../passkeys.js'
import './GrampsjsIcon.js'

export class GrampsjsPasskeys extends GrampsjsAppStateMixin(LitElement) {
  static get styles() {
    return [
      sharedStyles,
      css`
        ul {
          list-style: none;
          padding: 0;
          margin: 0 0 var(--grampsjs-space-3) 0;
        }

        li {
          display: flex;
          align-items: center;
          gap: var(--grampsjs-space-2);
          padding: var(--grampsjs-space-1) 0;
        }

        .name {
          flex: 1;
        }

        .meta {
          display: block;
          color: var(--grampsjs-text-secondary-color);
          font-size: var(--grampsjs-font-size-sm);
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
      _passkeys: {type: Array},
      _busy: {type: Boolean},
    }
  }

  constructor() {
    super()
    this._passkeys = []
    this._busy = false
  }

  firstUpdated() {
    this.refresh()
  }

  async refresh() {
    const res = await this.appState.apiGet('/api/juurijoki/passkeys/')
    if (Array.isArray(res?.data)) this._passkeys = res.data
  }

  _date(seconds) {
    if (!seconds) return ''
    return new Date(seconds * 1000).toLocaleDateString(
      this.appState?.i18n?.lang || undefined
    )
  }

  render() {
    return html`
      <p class="hint">
        ${this._(
          'A passkey signs you in with your fingerprint, face or device PIN, without a password. Add one on each device you use.'
        )}
      </p>
      ${this._passkeys.length
        ? html`<ul>
            ${this._passkeys.map(
              key => html`<li>
                <span class="name"
                  >${key.name || this._('Passkey')}
                  <span class="meta"
                    >${this._(
                      'Added %s',
                      this._date(key.created)
                    )}${key.last_used
                      ? ` · ${this._(
                          'last used %s',
                          this._date(key.last_used)
                        )}`
                      : ''}</span
                  ></span
                >
                <md-icon-button
                  aria-label="${this._('Remove passkey')}"
                  @click="${() => this._remove(key)}"
                >
                  <grampsjs-icon
                    path="${mdiDeleteForever}"
                    color="var(--grampsjs-alert-error-font-color)"
                  ></grampsjs-icon>
                </md-icon-button>
              </li>`
            )}
          </ul>`
        : html`<p>${this._('No passkeys yet.')}</p>`}
      ${passkeysSupported()
        ? html`<md-outlined-button
            ?disabled="${this._busy}"
            @click="${this._add}"
          >
            <grampsjs-icon
              slot="icon"
              path="${mdiKeyPlus}"
              color="currentColor"
            ></grampsjs-icon>
            ${this._('Add a passkey on this device')}
          </md-outlined-button>`
        : html`<p class="hint">
            ${this._('This browser does not support passkeys.')}
          </p>`}
    `
  }

  async _add() {
    this._busy = true
    const res = await addPasskey(
      appStatePost(this.appState),
      defaultPasskeyName()
    )
    this._busy = false
    if (res.ok) {
      this.refresh()
      fireEvent(this, 'grampsjs:notification', {
        message: this._('Passkey added'),
      })
    } else if (res.status !== 'cancelled') {
      fireEvent(this, 'grampsjs:error', {
        message: this._(res.message || 'The passkey could not be added.'),
      })
    }
  }

  async _remove(key) {
    // eslint-disable-next-line no-alert
    if (!window.confirm(this._('Remove the passkey "%s"?', key.name || ''))) {
      return
    }
    const res = await this.appState.apiDelete(
      `/api/juurijoki/passkeys/${encodeURIComponent(key.id)}/`
    )
    if ('error' in res) {
      fireEvent(this, 'grampsjs:error', {message: res.error})
      return
    }
    this.refresh()
  }
}

window.customElements.define('grampsjs-passkeys', GrampsjsPasskeys)
