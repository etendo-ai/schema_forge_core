/**
 * How much the OAuth consent screen can vouch for the place an authorization is sent back to
 * (ETP-6583). Dynamic client registration is public, so the client id alone says nothing about
 * who asked; the redirect host is what the user is really trusting. The MCP authorization spec
 * asks the consent screen to show that host and to warn when it is a loopback address, which any
 * local process can claim.
 */

/** Hosts of the assistants Etendo is published for: their OAuth callbacks are known. */
export const VERIFIED_REDIRECT_HOSTS = Object.freeze(['claude.ai', 'chatgpt.com']);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * @param {string|null|undefined} redirectUri the redirect_uri of the authorization request
 * @returns {{kind: 'verified'|'local'|'unverified'|'invalid', host: string|null}}
 *   `verified`: https to a known assistant; `local`: http loopback (a desktop or CLI app on this
 *   computer); `unverified`: any other https host; `invalid`: anything else.
 */
export function classifyRedirect(redirectUri) {
  let url;
  try {
    url = new URL(redirectUri);
  } catch {
    return { kind: 'invalid', host: null };
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(host)) {
    return { kind: 'local', host };
  }
  if (url.protocol !== 'https:' || !host) {
    return { kind: 'invalid', host: null };
  }
  return { kind: VERIFIED_REDIRECT_HOSTS.includes(host) ? 'verified' : 'unverified', host };
}
