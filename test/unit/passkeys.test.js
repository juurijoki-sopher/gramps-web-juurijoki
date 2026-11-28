import {describe, it, expect} from 'vitest'
import {
  base64urlToBuffer,
  bufferToBase64url,
  creationOptions,
  credentialToJson,
  defaultPasskeyName,
} from '../../src/passkeys.js'
import {loginLinkError} from '../../src/components/GrampsjsLoginLink.js'
import {passwordOffBlocker} from '../../src/components/GrampsjsSignInSettings.js'

const bytes = buffer => [...new Uint8Array(buffer)]

describe('base64url', () => {
  it('round-trips binary data without padding', () => {
    const data = new Uint8Array([0, 251, 255, 62, 63, 1]).buffer
    const text = bufferToBase64url(data)
    expect(text).not.toMatch(/[+/=]/)
    expect(bytes(base64urlToBuffer(text))).toEqual(bytes(data))
  })
})

describe('creationOptions', () => {
  it('turns the binary fields into buffers', () => {
    const options = creationOptions({
      challenge: 'AAEC',
      user: {id: 'AwQ', name: 'anna'},
      excludeCredentials: [{id: 'BQY', type: 'public-key'}],
    })
    expect(bytes(options.challenge)).toEqual([0, 1, 2])
    expect(bytes(options.user.id)).toEqual([3, 4])
    expect(options.user.name).toBe('anna')
    expect(bytes(options.excludeCredentials[0].id)).toEqual([5, 6])
  })
})

describe('credentialToJson', () => {
  const buf = values => new Uint8Array(values).buffer

  it('encodes a sign-in credential', () => {
    const json = credentialToJson({
      id: 'abc',
      rawId: buf([1, 2]),
      type: 'public-key',
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: buf([3]),
        authenticatorData: buf([4]),
        signature: buf([5]),
        userHandle: buf([6]),
      },
    })
    expect(json.rawId).toBe('AQI')
    expect(json.response).toEqual({
      clientDataJSON: 'Aw',
      authenticatorData: 'BA',
      signature: 'BQ',
      userHandle: 'Bg',
    })
  })

  it('encodes a new credential with its transports', () => {
    const json = credentialToJson({
      id: 'abc',
      rawId: buf([1]),
      type: 'public-key',
      response: {
        clientDataJSON: buf([3]),
        attestationObject: buf([7]),
        getTransports: () => ['internal'],
      },
    })
    expect(json.response.attestationObject).toBe('Bw')
    expect(json.response.transports).toEqual(['internal'])
  })
})

describe('defaultPasskeyName', () => {
  it('names the browser and the system', () => {
    expect(
      defaultPasskeyName(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
      )
    ).toBe('Safari, iPhone')
    expect(
      defaultPasskeyName(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0'
      )
    ).toBe('Edge, Windows')
  })
})

describe('loginLinkError', () => {
  it('tells used, expired and unknown links apart', () => {
    expect(loginLinkError(409)).toBe('This link has already been used.')
    expect(loginLinkError(401)).toBe(
      'This link has expired. Ask for a new link.'
    )
    expect(loginLinkError(422)).toBe(
      'This link is not valid. Ask for a new link.'
    )
    expect(loginLinkError(0)).toBe('No connection to the server. Try again.')
  })
})

describe('passwordOffBlocker', () => {
  it('needs e-mail and an own passkey before password sign-in goes', () => {
    expect(passwordOffBlocker({login_link_email: false}, 1)).toMatch(/SMTP/)
    expect(passwordOffBlocker({login_link_email: true}, 0)).toMatch(/passkey/)
    expect(passwordOffBlocker({login_link_email: true}, 1)).toBe('')
  })
})
