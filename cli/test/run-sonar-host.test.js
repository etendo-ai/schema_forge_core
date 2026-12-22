// @covers run-sonar.sh
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The missing base ref stops the script right after the host check, before any test or scan runs.
function run(host) {
  const r = spawnSync('bash', ['run-sonar.sh', '--base-ref', 'no-such-ref-etp-6877'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SONAR_HOST_URL: host, SONAR_TOKEN: 'unused' },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('run-sonar.sh Sonar host', () => {
  for (const host of ['https://sonar.etendo.cloud', 'https://sonar.etendo.cloud/', 'http://sonar.etendo.cloud']) {
    it(`stops when SONAR_HOST_URL is the old server (${host})`, () => {
      const { status, out } = run(host);
      assert.equal(status, 1);
      assert.match(out, /points to the old Sonar server/);
      assert.match(out, /SONAR_HOST_URL=https:\/\/sonar1\.etendo\.cloud/);
      assert.doesNotMatch(out, /Base commit\/ref not found/);
    });
  }

  for (const host of ['https://sonar1.etendo.cloud', 'https://sonar.example.com']) {
    it(`goes on with any other server (${host})`, () => {
      const { status, out } = run(host);
      assert.equal(status, 1);
      assert.doesNotMatch(out, /old Sonar server/);
      assert.match(out, /Base commit\/ref not found: no-such-ref-etp-6877/);
    });
  }
});
