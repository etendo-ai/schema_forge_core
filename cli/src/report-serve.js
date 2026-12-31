#!/usr/bin/env node

/**
 * report-serve.js — Docker management tool for jsreport.
 *
 * Manages the jsreport Docker container used for PDF/report generation.
 *
 * Usage:
 *   node cli/src/report-serve.js                    # Start in foreground
 *   node cli/src/report-serve.js --detach           # Start in background
 *   node cli/src/report-serve.js --port 5500        # Custom port
 *   node cli/src/report-serve.js --stop             # Stop the container
 *   node cli/src/report-serve.js --verbose          # Verbose output
 */

import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isMainModule } from './utils.js';
import { resolveRepoRoot } from './lib/repo-root.js';

const ROOT = resolveRepoRoot();

const COMPOSE_DIR = join(ROOT, '..', 'modules', 'com.etendoerp.go', 'compose');
const DEFAULT_PORT = 5488;

// ---------------------------------------------------------------------------
// Pure helpers (exported for testing)
// ---------------------------------------------------------------------------

/**
 * Parse CLI arguments into an options object.
 * @param {string[]} argv - argument list (e.g. process.argv.slice(2))
 * @returns {{ port: number, verbose: boolean, detach: boolean, stop: boolean }}
 */
export function parseServeArgs(argv) {
  const opts = {
    port: DEFAULT_PORT,
    verbose: false,
    detach: false,
    stop: false,
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      opts.port = parseInt(argv[i + 1], 10);
      i += 2;
    } else if (arg === '--verbose') {
      opts.verbose = true;
      i += 1;
    } else if (arg === '--detach') {
      opts.detach = true;
      i += 1;
    } else if (arg === '--stop') {
      opts.stop = true;
      i += 1;
    } else {
      i += 1;
    }
  }

  return opts;
}

/**
 * Build the docker compose argument array for starting jsreport.
 * @param {{ port: number, detach: boolean, verbose: boolean }} opts
 * @returns {string[]}
 */
export function buildComposeArgs(opts) {
  const args = ['compose', '-f', 'com.etendoerp.go.yml', '-f', 'jsreport-local.yaml'];

  if (opts.stop) return [...args, 'stop', 'jsreport'];
  args.push('up');
  if (opts.detach) {
    args.push('-d');
  }

  return [...args, 'jsreport'];
}

/**
 * Build the jsreport health check URL.
 * @param {number} port
 * @returns {string}
 */
export function buildHealthCheckUrl(port) {
  return `http://127.0.0.1:${port}/api/ping`;
}

// ---------------------------------------------------------------------------
// Runtime logic
// ---------------------------------------------------------------------------

function executableFile(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Never search the inherited PATH for the program receiving service credentials. */
export function resolveDockerExecutable(configured, platform = process.platform, executable = executableFile) {
  const defaults = {
    darwin: [
      '/usr/local/bin/docker', '/opt/homebrew/bin/docker',
      '/Applications/OrbStack.app/Contents/MacOS/xbin/docker',
      '/Applications/Docker.app/Contents/Resources/bin/docker',
    ],
    win32: ['C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'],
  };
  const candidates = configured ? [configured] : defaults[platform] ?? ['/usr/bin/docker', '/usr/local/bin/docker', '/snap/bin/docker'];
  const absolute = path => platform === 'win32' ? /^[a-z]:[\\/]/i.test(path) : posix.isAbsolute(path);
  const binary = candidates.find(path => absolute(path) && executable(path));
  if (!binary) throw new Error('Set JSREPORT_DOCKER_BIN to the absolute path of the Docker executable');
  return binary;
}

/**
 * Start or stop the jsreport Docker container.
 * @param {{ port: number, verbose: boolean, detach: boolean, stop: boolean }} opts
 */
export async function serve(opts) {
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    throw new Error('Invalid local report port');
  }
  const env = { ...process.env, SCHEMA_FORGE_DIR: ROOT, JSREPORT_PORT: String(opts.port) };
  if (!opts.stop && (!env.JSREPORT_USERNAME?.trim() || !env.JSREPORT_PASSWORD?.trim())) {
    throw new Error('Set JSREPORT_USERNAME and JSREPORT_PASSWORD before starting jsreport');
  }

  const docker = resolveDockerExecutable(env.JSREPORT_DOCKER_BIN);
  const child = spawn(docker, buildComposeArgs(opts), { cwd: COMPOSE_DIR, env, stdio: 'inherit' });
  await new Promise((resolve, reject) => {
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker compose exited with code ${code}`));
    });
    child.on('error', reject);
  });
  if (opts.detach && !opts.stop) {
    console.log(`[report-serve] Set JSREPORT_URL=http://127.0.0.1:${opts.port} for local rendering`);
    if (opts.verbose) console.log(`[report-serve] Health check: ${buildHealthCheckUrl(opts.port)}`);
  }
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

const isMain = isMainModule(import.meta.url);

if (isMain) {
  const opts = parseServeArgs(process.argv.slice(2));
  serve(opts).catch((err) => {
    console.error('[report-serve] Error:', err.message);
    process.exit(1);
  });
}
