import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(TEST_DIR, '..');
const REPO_ROOT = resolve(STUDIO_DIR, '..', '..');

function runLinkedServerCheck(linkedStudioDir) {
  const execDataDir = mkdtempSync(join(tmpdir(), 'ws-fork-exec-'));
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ['--max-old-space-size=384', 'server.mjs'], {
      cwd: linkedStudioDir,
      env: {
        ...process.env,
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
        ANTIGRAVITY_CSRF_TOKEN: 'fork-test-csrf',
        ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
        ANTIGRAVITY_SIDECAR_UI_TOKEN: 'fork-test-token',
        ANTIGRAVITY_EXECUTABLE_DATA_DIR: execDataDir,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const cleanup = () => {
      try {
        if (!child.killed) child.kill();
      } catch {}
      try {
        rmSync(execDataDir, { recursive: true, force: true });
      } catch {}
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(new Error(`Timed out waiting for sidecar server startup.\nstdout=${stdout}\nstderr=${stderr}`));
    }, 10000);

    const failEarly = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      rejectPromise(new Error(msg));
    };

    child.stdout.on('data', async (chunk) => {
      stdout += chunk.toString('utf8');
      const match = /\[sidecar\]\s+listening on\s+127\.0\.0\.1:(\d+)/i.exec(stdout);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      const port = Number(match[1]);
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`);
        const html = await res.text();
        assert.equal(res.status, 200);
        assert.match(html, /Sidecar Studio/);
        cleanup();
        resolvePromise({ port });
      } catch (err) {
        cleanup();
        rejectPromise(err);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('exit', (code, signal) => {
      if (!settled) {
        failEarly(`Sidecar exited prematurely (code=${code}, signal=${signal}). stdout=${stdout} stderr=${stderr}`);
      }
    });

    child.on('error', (err) => {
      failEarly(`Failed to spawn sidecar: ${err.message}`);
    });
  });
}

async function main() {
  const security = await import('../lib/security.mjs');
  assert.equal(
    typeof security.isEntryModule,
    'function',
    'security.mjs must export isEntryModule(argv1, moduleFilename)'
  );
  const { isEntryModule } = security;

  const tmpRoot = mkdtempSync(join(tmpdir(), 'ws-fork-junction-'));
  const linkRoot = join(tmpRoot, 'linked-repo');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  try {
    symlinkSync(REPO_ROOT, linkRoot, linkType);
    const realServer = join(STUDIO_DIR, 'server.mjs');
    const linkedServer = join(linkRoot, 'sidecars', 'studio', 'server.mjs');
    assert.ok(existsSync(linkedServer), 'Linked server.mjs must resolve through junction/symlink');

    assert.equal(isEntryModule(undefined, realServer), false);
    assert.equal(isEntryModule('', realServer), false);
    assert.equal(isEntryModule(realServer, realServer), true);
    assert.equal(isEntryModule(linkedServer, realServer), true);
    assert.equal(isEntryModule(join(STUDIO_DIR, 'lib', 'security.mjs'), realServer), false);
    assert.equal(isEntryModule(join(tmpRoot, 'nonexistent.mjs'), realServer), false);
    if (process.platform === 'win32') {
      assert.equal(isEntryModule(realServer.toUpperCase(), realServer), true);
      assert.equal(isEntryModule(linkedServer.toUpperCase(), realServer), true);
    }

    const linkedStudioDir = join(linkRoot, 'sidecars', 'studio');
    const updHelp = spawnSync(process.execPath, [join('scripts', 'update.mjs'), '--help'], {
      cwd: linkedStudioDir,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(updHelp.status, 0, `update.mjs --help failed: ${updHelp.stderr}`);
    assert.match(updHelp.stdout, /--apply/, 'update.mjs launched via junction must execute CLI entrypoint');

    const privacyRes = spawnSync(process.execPath, [join('scripts', 'check-privacy.mjs')], {
      cwd: linkRoot,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(privacyRes.status, 0, `check-privacy.mjs failed: ${privacyRes.stderr}`);
    assert.match(
      privacyRes.stdout,
      /check-privacy/,
      'check-privacy.mjs launched via junction must execute CLI entrypoint'
    );

    const { loadSdk } = await import('../server.mjs');
    let hasSdk = false;
    try {
      await loadSdk();
      hasSdk = true;
    } catch {
      hasSdk = false;
    }
    if (hasSdk) {
      await runLinkedServerCheck(linkedStudioDir);
    }
  } finally {
    try {
      unlinkSync(linkRoot);
    } catch {
      try {
        rmdirSync(linkRoot);
      } catch {}
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('[test-fork-junction-entry] ALL PASSED');
}

await main();
