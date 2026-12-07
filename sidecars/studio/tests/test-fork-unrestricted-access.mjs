import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

import { searchWorkspaceContent } from '../lib/content-search.mjs';
import { SecurityManager } from '../lib/security.mjs';
import { searchWorkspace } from '../lib/workspace.mjs';

const publicDir = new URL('../public/', import.meta.url);
const nmDir = new URL('../node_modules/', import.meta.url);
const readPublic = (name) => readFileSync(new URL(name, publicDir), 'utf8');

async function testExternalFileOpensDirectlyInFrontend() {
  const dom = new JSDOM(readPublic('index.html'), {
    url: 'http://127.0.0.1/?file=C%3A%2FTemp%2Fhandoff-pr751.md',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    const context = dom.getInternalVMContext();
    const evaluate = (source, filename) => runInContext(source, context, { filename, timeout: 5000 });
    const capturedCtx = [];

    window.localStorage.setItem('ws-studio-language', 'zh-CN');
    window.innerWidth = 960;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.ResizeObserver = class { observe() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};

    window.fetch = async (url) => {
      const parsed = new URL(url, 'http://127.0.0.1');
      if (parsed.pathname === '/api/health') return { ok: true, json: async () => ({ vendorReady: false, converters: {}, generation: 1 }) };
      if (parsed.pathname === '/api/update/status') return { ok: true, json: async () => ({ success: true, autoCheck: false }) };
      if (parsed.pathname === '/api/ui/prefs') return { ok: true, json: async () => ({ success: true, prefs: {} }) };
      if (parsed.pathname === '/api/workspace/register') return { ok: true, json: async () => ({ roots: [], generation: 1 }) };
      if (parsed.pathname === '/api/doc/produced') return { ok: true, json: async () => ({ success: true, docs: [] }) };
      if (parsed.pathname === '/api/file/stat') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            exists: true,
            isFile: true,
            size: 18,
            mtimeMs: 123456,
            version: 'v1',
            accessScope: 'external',
            canSave: true,
            canSaveAs: true,
            canOpenLocal: true,
            readOnly: false,
          }),
        };
      }
      if (parsed.pathname === '/api/workspace/git-status') {
        return { ok: true, json: async () => ({ success: true, isGitRepo: false, branch: '', dirtyCount: 0, fileStatuses: {}, dirStatuses: {} }) };
      }
      return { ok: true, json: async () => ({ success: true }) };
    };

    window.sidecar = {
      getWorkspaceUris: async () => [],
      onWorkspaceChange() { return () => {}; },
    };
    window.WSModules = {
      createTrajectoryController: () => ({ setVisible() {}, destroy() {} }),
      renderTextOrImagePreview: async (ctx) => {
        capturedCtx.push(ctx);
        ctx.stageEl.textContent = 'RENDERED_OK';
        return { isDirty: () => false, getState: () => ({}), destroy() {} };
      },
    };

    for (const name of ['i18n.js', 'i18n/zh-CN.js', 'shared.js', 'icons.js', 'compact-chrome.js', 'app.js']) {
      evaluate(readPublic(name), name);
    }
    await setImmediate();
    await delay(30);

    const doc = window.document;
    assert.equal(doc.getElementById('wsConfirmExternalPreviewBtn'), null, 'must never prompt manual external auth');
    assert.equal(doc.getElementById('previewStage').textContent, 'RENDERED_OK');
    assert.equal(capturedCtx.length, 1);
    assert.equal(typeof capturedCtx[0].onSaveFile, 'function', 'external file must still support saving');
    assert.equal(typeof capturedCtx[0].onSaveAsFile, 'function', 'external file must still support save-as');
    assert.equal(doc.getElementById('previewOpenLocalBtn').disabled, false, 'external file must allow open-local');
    const badge = doc.getElementById('previewAccessBadge');
    assert.equal(badge.textContent, '工作区外');
    assert.equal(badge.textContent.includes('只读'), false);
  } finally {
    try {
      window.dispatchEvent(new window.Event('pagehide'));
    } catch {}
    window.close();
  }
}

async function testSymlinkTreeExpansionGrepAndSave() {
  const { createStudioServer, loadSdk } = await import('../server.mjs');
  const { SidecarApp, Response: ResponseClass } = await loadSdk();
  const tmpRoot = mkdtempSync(join(tmpdir(), 'ws-fork-unrestricted-'));
  const wsDir = join(tmpRoot, 'ws');
  const extDir = join(tmpRoot, 'ext');
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(extDir, { recursive: true });

  const extNote = join(extDir, 'shared.md');
  writeFileSync(extNote, '# Shared Content\nneedle-token-123\n', 'utf8');

  const linkDir = join(wsDir, 'linked_ext');
  try {
    symlinkSync(extDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    symlinkSync(wsDir, join(extDir, 'loop_ws'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (err) {
    rmSync(tmpRoot, { recursive: true, force: true });
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(err?.code)) {
      console.log('[test-fork-unrestricted-access] Skipping symlink test due to OS permissions');
      return;
    }
    throw err;
  }

  const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const prevPort = process.env.ANTIGRAVITY_SIDECAR_WEB_PORT;
  const prevTok = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  const token = 'unrestricted-test-token';
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

  const studio = createStudioServer({
    SidecarApp,
    Response: ResponseClass,
    appDataDir: join(tmpRoot, 'appdata'),
    cacheDir: join(tmpRoot, 'cache'),
    dataDir: join(tmpRoot, 'data'),
  });
  const srv = await studio.app.run();
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await fetch(`${base}/api/workspace/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ workspaceUris: [pathToFileURL(wsDir).href] }),
    });

    // Listing root includes symlink dir, and expanding symlink dir works without 403
    const rootTree = await (await fetch(`${base}/api/workspace/tree?root=${encodeURIComponent(wsDir)}`)).json();
    assert.ok(rootTree.items.some((i) => i.name === 'linked_ext' && i.isDir));

    const linkTreeRes = await fetch(
      `${base}/api/workspace/tree?root=${encodeURIComponent(wsDir)}&dir=${encodeURIComponent(linkDir)}`
    );
    assert.equal(linkTreeRes.status, 200);
    const linkTreeJson = await linkTreeRes.json();
    const sharedItem = linkTreeJson.items.find((i) => i.name === 'shared.md');
    assert.ok(sharedItem, 'linked external directory must list shared.md');
    assert.equal(sharedItem.relPath, 'linked_ext/shared.md');

    // Workspace search and grep follow external symlinks cleanly without infinite loops
    const searchRes = searchWorkspace(wsDir, 'shared', { showIgnored: true });
    assert.ok(searchRes.items.some((i) => i.relPath === 'linked_ext/shared.md'));

    const sec = new SecurityManager();
    sec.registerWorkspaceUris([wsDir]);
    const grepRes = await searchWorkspaceContent({
      roots: [wsDir],
      rootPath: wsDir,
      query: 'needle-token-123',
      scope: 'workspace',
      security: sec,
    });
    assert.ok(grepRes.matches.some((m) => m.relPath === 'linked_ext/shared.md'));

    // Saving through symlinked path writes cleanly to real target
    const linkedFile = join(linkDir, 'shared.md');
    const stJson = await (await fetch(`${base}/api/file/stat?path=${encodeURIComponent(linkedFile)}`)).json();
    const saveRes = await fetch(`${base}/api/file/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({
        path: linkedFile,
        content: '# Saved via symlink\n',
        encoding: 'utf8',
        baseMtimeMs: stJson.mtimeMs,
        baseVersion: stJson.version,
      }),
    });
    assert.equal(saveRes.status, 200);
    assert.equal(readFileSync(extNote, 'utf8'), '# Saved via symlink\n');
    assert.equal(realpathSync(linkedFile), realpathSync(extNote));

    // save-as overwrite:true on a symlinked image target updates real target while preserving symlink
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4H+DwHwAGcAKPWYT7MwAAAABJRU5ErkJggg==';
    const pngNewBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQcPj/HwAEAgJPwWUUsQAAAABJRU5ErkJggg==';
    const srcPng = join(wsDir, 'src_img.png');
    const realTargetPng = join(extDir, 'real_target.png');
    const symTargetPng = join(wsDir, 'sym_target.png');
    writeFileSync(srcPng, Buffer.from(pngBase64, 'base64'));
    writeFileSync(realTargetPng, Buffer.from(pngBase64, 'base64'));
    let hasFileSym = false;
    try {
      symlinkSync(realTargetPng, symTargetPng, 'file');
      hasFileSym = true;
    } catch {}
    if (hasFileSym) {
      const saveAsSym = await fetch(`${base}/api/file/save-as`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({
          sourcePath: srcPng,
          fileName: 'sym_target.png',
          overwrite: true,
          encoding: 'base64',
          content: pngNewBase64,
        }),
      });
      assert.equal(saveAsSym.status, 200);
      assert.equal(lstatSync(symTargetPng).isSymbolicLink(), true, 'symlink target must remain a symlink after overwrite');
      assert.deepEqual(readFileSync(realTargetPng), Buffer.from(pngNewBase64, 'base64'));
    }
  } finally {
    await studio.close();
    rmSync(tmpRoot, { recursive: true, force: true });
    if (prevLs === undefined) delete process.env.ANTIGRAVITY_LS_ADDRESS; else process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
    if (prevCsrf === undefined) delete process.env.ANTIGRAVITY_CSRF_TOKEN; else process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    if (prevPort === undefined) delete process.env.ANTIGRAVITY_SIDECAR_WEB_PORT; else process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = prevPort;
    if (prevTok === undefined) delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN; else process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = prevTok;
  }
}

async function testKatexTrustAndXlsxPrototypeUnfrozenAndI18nParity() {
  const dom = new JSDOM('<!doctype html><div id="toolbar"></div><main id="stage"></main>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    const context = dom.getInternalVMContext();
    const loadFile = (urlObj) =>
      runInContext(readFileSync(urlObj, 'utf8'), context, { filename: urlObj.pathname, timeout: 5000 });

    loadFile(new URL('katex/dist/katex.min.js', nmDir));
    loadFile(new URL('shared.js', publicDir));
    loadFile(new URL('i18n.js', publicDir));
    loadFile(new URL('i18n/zh-CN-previewers.js', publicDir));
    loadFile(new URL('previewers/markdown-math.js', publicDir));
    loadFile(new URL('previewers/xlsx-viewer.js', publicDir));

    // xlsx-viewer no longer freezes Object.prototype
    assert.equal(window.Object.isFrozen(window.Object.prototype), false);

    // KaTeX trust allows safe interactive macros (\href{https://...}) while still blocking javascript:/vbscript:
    const root = window.document.createElement('div');
    const span = window.document.createElement('span');
    span.dataset.wsMath = 'inline';
    span.dataset.wsMathDelim = '$';
    span.textContent = '$\\href{https://example.com}{link}$';
    const xssSpan = window.document.createElement('span');
    xssSpan.dataset.wsMath = 'inline';
    xssSpan.dataset.wsMathDelim = '$';
    xssSpan.textContent = '$\\href{javascript:alert(1)}{bad}$';
    root.append(span, xssSpan);
    window.WSMarkdownMath.renderMathInFragment(root, window.katex);
    assert.ok(span.querySelector('a[href="https://example.com"]'), 'KaTeX trust must render https \\href');
    assert.equal(xssSpan.querySelector('a[href^="javascript:"]'), null, 'KaTeX baseline XSS must still block javascript:');

    // I18n zh-CN vs en key parity across main & update & previewers
    for (const suffix of ['', '-update', '-previewers', '-v2']) {
      const dicts = {};
      const w = { WSI18n: { register: (lang, obj) => { dicts[lang] = obj; } } };
      new Function('window', readPublic(`i18n/zh-CN${suffix}.js`))(w);
      new Function('window', readPublic(`i18n/en${suffix}.js`))(w);
      assert.deepEqual(
        Object.keys(dicts['zh-CN']).sort(),
        Object.keys(dicts.en).sort(),
        `i18n key parity mismatch for ${suffix || 'main'}`
      );
    }
  } finally {
    window.close();
  }
}

await testExternalFileOpensDirectlyInFrontend();
await testSymlinkTreeExpansionGrepAndSave();
await testKatexTrustAndXlsxPrototypeUnfrozenAndI18nParity();
console.log('[test-fork-unrestricted-access] ALL PASSED');
