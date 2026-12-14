// @covers packages/app-shell-core/src/lib/oauthRedirectTrust.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRedirect } from '../oauthRedirectTrust.js';

describe('classifyRedirect', () => {
  it('vouches only for the known assistant callbacks over https', () => {
    assert.deepEqual(classifyRedirect('https://claude.ai/api/mcp/auth_callback'),
      { kind: 'verified', host: 'claude.ai' });
    assert.deepEqual(classifyRedirect('https://ChatGPT.com/connector_platform_oauth_redirect'),
      { kind: 'verified', host: 'chatgpt.com' });
  });

  it('does not vouch for look-alike hosts or plain http', () => {
    assert.equal(classifyRedirect('https://claude.ai.evil.example/cb').kind, 'unverified');
    assert.equal(classifyRedirect('https://evil.example/claude.ai').kind, 'unverified');
    assert.equal(classifyRedirect('http://claude.ai/api/mcp/auth_callback').kind, 'invalid');
  });

  it('marks loopback redirects as a local app on any port', () => {
    assert.deepEqual(classifyRedirect('http://localhost:3118/callback'),
      { kind: 'local', host: 'localhost' });
    assert.deepEqual(classifyRedirect('http://127.0.0.1:54321/callback'),
      { kind: 'local', host: '127.0.0.1' });
  });

  it('treats unparsable or unsafe schemes as invalid', () => {
    for (const bad of [null, undefined, '', 'not a url', 'javascript:alert(1)', 'http://evil.example/cb']) {
      assert.equal(classifyRedirect(bad).kind, 'invalid', String(bad));
    }
  });
});
