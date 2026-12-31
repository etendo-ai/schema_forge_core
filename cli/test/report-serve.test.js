import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  buildComposeArgs,
  buildHealthCheckUrl,
  parseServeArgs,
  resolveDockerExecutable,
} from '../src/report-serve.js';

describe('resolveDockerExecutable', () => {
  for (const [platform, installed] of [
    ['darwin', '/Applications/OrbStack.app/Contents/MacOS/xbin/docker'],
    ['darwin', '/Applications/Docker.app/Contents/Resources/bin/docker'],
    ['darwin', '/opt/homebrew/bin/docker'],
    ['darwin', '/usr/local/bin/docker'],
    ['linux', '/usr/bin/docker'],
    ['linux', '/snap/bin/docker'],
    ['win32', 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'],
  ]) {
    it('finds ' + installed + ' without relying on the host PATH', () => {
      assert.equal(resolveDockerExecutable(undefined, platform, path => path === installed), installed);
    });
  }

  it('allows an explicit local absolute executable and never falls back when it is invalid', () => {
    const custom = '/custom/docker';
    assert.equal(resolveDockerExecutable(custom, 'linux', path => path === custom), custom);
    assert.equal(resolveDockerExecutable('D:\\Tools\\docker.exe', 'win32', () => true), 'D:\\Tools\\docker.exe');
    assert.throws(() => resolveDockerExecutable(custom, 'linux', path => path !== custom), /JSREPORT_DOCKER_BIN/);
    assert.throws(() => resolveDockerExecutable(undefined, 'linux', () => false), /JSREPORT_DOCKER_BIN/);
    for (const path of ['docker', './docker', '../bin/docker']) {
      assert.throws(() => resolveDockerExecutable(path, 'linux', () => true), /JSREPORT_DOCKER_BIN/);
    }
    assert.throws(() => resolveDockerExecutable('C:docker.exe', 'win32', () => true), /JSREPORT_DOCKER_BIN/);
  });
});

describe('parseServeArgs', () => {
  it('defaults port to 5488', () => {
    const opts = parseServeArgs([]);
    assert.equal(opts.port, 5488);
  });

  it('parses --port flag', () => {
    const opts = parseServeArgs(['--port', '5500']);
    assert.equal(opts.port, 5500);
  });

  it('parses --verbose flag', () => {
    const opts = parseServeArgs(['--verbose']);
    assert.equal(opts.verbose, true);
  });

  it('parses --detach flag', () => {
    const opts = parseServeArgs(['--detach']);
    assert.equal(opts.detach, true);
  });
});

describe('buildComposeArgs', () => {
  it('builds docker compose up command', () => {
    const args = buildComposeArgs({ port: 5488, detach: false, verbose: false });
    assert.ok(args.includes('up'));
    assert.deepEqual(args, [
      'compose', '-f', 'com.etendoerp.go.yml', '-f', 'jsreport-local.yaml', 'up', 'jsreport',
    ]);
  });

  it('adds -d flag when detached', () => {
    const args = buildComposeArgs({ port: 5488, detach: true, verbose: false });
    assert.ok(args.includes('-d'));
  });

  it('does not add -d when not detached', () => {
    const args = buildComposeArgs({ port: 5488, detach: false, verbose: false });
    assert.ok(!args.includes('-d'));
  });
});

describe('buildHealthCheckUrl', () => {
  it('builds correct URL with default port', () => {
    assert.equal(buildHealthCheckUrl(5488), 'http://127.0.0.1:5488/api/ping');
  });

  it('builds correct URL with custom port', () => {
    assert.equal(buildHealthCheckUrl(5500), 'http://127.0.0.1:5500/api/ping');
  });
});
