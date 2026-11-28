/*
Sign-in without a password: passkeys (WebAuthn) and one-time login links.
The server side is railway/juurijoki/passwordless.py.

The WebAuthn options and credentials travel as JSON with base64url-encoded
binary fields; the browser API takes and gives ArrayBuffers.
*/

import {__APIHOST__, storeAuthToken, storeRefreshToken} from './api.js'

const ACCESS_TOKEN_EXPIRY_MS = 15 * 60 * 1000

export function base64urlToBuffer(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export function bufferToBase64url(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function passkeysSupported() {
  return (
    typeof window !== 'undefined' &&
    !!window.PublicKeyCredential &&
    !!navigator.credentials?.create
  )
}

// navigator.credentials.create() options from the server's JSON
export function creationOptions(json) {
  return {
    ...json,
    challenge: base64urlToBuffer(json.challenge),
    user: {...json.user, id: base64urlToBuffer(json.user.id)},
    excludeCredentials: (json.excludeCredentials || []).map(cred => ({
      ...cred,
      id: base64urlToBuffer(cred.id),
    })),
  }
}

// navigator.credentials.get() options from the server's JSON
export function requestOptions(json) {
  return {
    ...json,
    challenge: base64urlToBuffer(json.challenge),
    allowCredentials: (json.allowCredentials || []).map(cred => ({
      ...cred,
      id: base64urlToBuffer(cred.id),
    })),
  }
}

// A new or used credential as JSON for the server
export function credentialToJson(credential) {
  const {response} = credential
  const json = {
    id: credential.id,
    rawId: bufferToBase64url(credential.rawId),
    type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults?.() || {},
    response: {
      clientDataJSON: bufferToBase64url(response.clientDataJSON),
    },
  }
  if (credential.authenticatorAttachment) {
    json.authenticatorAttachment = credential.authenticatorAttachment
  }
  if (response.attestationObject) {
    json.response.attestationObject = bufferToBase64url(
      response.attestationObject
    )
    json.response.transports = response.getTransports?.() || []
  } else {
    json.response.authenticatorData = bufferToBase64url(
      response.authenticatorData
    )
    json.response.signature = bufferToBase64url(response.signature)
    if (response.userHandle) {
      json.response.userHandle = bufferToBase64url(response.userHandle)
    }
  }
  return json
}

// POST to the API, signed in with `accessToken` if given. Returns
// {status, data, message}.
export async function postJson(path, body = {}, accessToken = '') {
  try {
    const resp = await fetch(`${__APIHOST__}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? {Authorization: `Bearer ${accessToken}`} : {}),
      },
      body: JSON.stringify(body),
    })
    let data = null
    try {
      data = await resp.json()
    } catch (e) {
      data = null
    }
    return {
      ok: resp.ok,
      status: resp.status,
      data,
      message: data?.error?.message || data?.message || '',
    }
  } catch (error) {
    return {ok: false, status: 0, data: null, message: error.message}
  }
}

export function storeTokens(data) {
  storeAuthToken(data.access_token, Date.now() + ACCESS_TOKEN_EXPIRY_MS)
  storeRefreshToken(data.refresh_token)
}

export async function apiAuthConfig() {
  try {
    const resp = await fetch(`${__APIHOST__}/api/juurijoki/auth-config/`)
    if (!resp.ok) return null
    return await resp.json()
  } catch (e) {
    return null
  }
}

// Signs in with a passkey; stores the tokens. Returns {status, message}
// (status 200 on success; 'cancelled' when the person closed the prompt).
export async function signInWithPasskey() {
  const options = await postJson('/api/juurijoki/passkeys/login/options/')
  if (!options.ok) return options
  let credential
  try {
    credential = await navigator.credentials.get({
      publicKey: requestOptions(options.data.options),
    })
  } catch (e) {
    return {status: 'cancelled', message: e.message}
  }
  const verified = await postJson('/api/juurijoki/passkeys/login/verify/', {
    challenge_id: options.data.challenge_id,
    credential: credentialToJson(credential),
  })
  if (verified.status === 200) storeTokens(verified.data)
  return verified
}

// Adds a passkey to the signed-in user's account. `post(path, body)` sends
// a signed-in request and answers like postJson. Returns {ok, status,
// message}; status 'cancelled' when the person closed the prompt.
export async function addPasskey(post, name = '') {
  const options = await post('/api/juurijoki/passkeys/register/options/', {})
  if (!options.ok) return options
  let credential
  try {
    credential = await navigator.credentials.create({
      publicKey: creationOptions(options.data.options),
    })
  } catch (e) {
    return {ok: false, status: 'cancelled', message: e.message}
  }
  return post('/api/juurijoki/passkeys/register/verify/', {
    challenge_id: options.data.challenge_id,
    credential: credentialToJson(credential),
    name,
  })
}

// `post` for addPasskey through the app state's API helper, which keeps the
// access token fresh
export function appStatePost(appState) {
  return async (path, body) => {
    const res = await appState.apiPost(path, body, {
      dbChanged: false,
      saving: false,
    })
    if ('error' in res) {
      return {
        ok: false,
        status: res.errorDetail?.status ?? 0,
        message: res.error,
      }
    }
    return {ok: true, status: 200, data: res.data, message: ''}
  }
}

// A name for a new passkey: the browser and system it was made on
export function defaultPasskeyName(userAgent = navigator.userAgent) {
  const system =
    [
      ['iPhone', /iPhone/],
      ['iPad', /iPad/],
      ['Android', /Android/],
      ['Mac', /Macintosh/],
      ['Windows', /Windows/],
      ['Linux', /Linux/],
    ].find(([, re]) => re.test(userAgent))?.[0] || ''
  const browser =
    [
      ['Edge', /Edg\//],
      ['Chrome', /Chrome\//],
      ['Firefox', /Firefox\//],
      ['Safari', /Safari\//],
    ].find(([, re]) => re.test(userAgent))?.[0] || ''
  return [browser, system].filter(Boolean).join(', ')
}
