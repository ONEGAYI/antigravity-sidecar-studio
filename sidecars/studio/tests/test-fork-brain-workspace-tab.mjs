import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const publicDir = new URL('../public/', import.meta.url);
const readPublic = (name) => readFileSync(new URL(name, publicDir), 'utf8');

async function testBackendBrainRoutes() {
  const { createStudioServer, loadSdk } = await import('../server.mjs');
  const { SidecarApp, Response: ResponseClass } = await loadSdk();

  const tmpRoot = mkdtempSync(join(tmpdir(), 'ws-fork-brain-tab-'));
  const appDataDir = join(tmpRoot, 'appdata');
  const wsDir = join(tmpRoot, 'workspace');
  const outsideDir = join(tmpRoot, 'outside');
  const convA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const convB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const brainA = join(appDataDir, 'brain', convA);
  const brainB = join(appDataDir, 'brain', convB);

  mkdirSync(join(brainA, 'scratch'), { recursive: true });
  mkdirSync(join(brainA, '.system_generated', 'logs'), { recursive: true });
  mkdirSync(join(brainB, 'scratch'), { recursive: true });
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  writeFileSync(join(brainA, 'artifact.md'), '# Brain Artifact\n', 'utf8');
  writeFileSync(join(brainA, 'scratch', 'draft.md'), '# Scratch Note\n', 'utf8');
  writeFileSync(join(brainA, '.system_generated', 'logs', 'transcript.jsonl'), '{"type":"USER_INPUT","content":"secret"}\n', 'utf8');
  writeFileSync(join(brainB, 'secret-b.md'), '# Conv B Secret\n', 'utf8');
  writeFileSync(join(wsDir, 'README.md'), '# Workspace\n', 'utf8');
  writeFileSync(join(outsideDir, 'outside.md'), '# Outside\n', 'utf8');

  const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const prevPort = process.env.ANTIGRAVITY_SIDECAR_WEB_PORT;
  const prevTok = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  const prevConv = process.env.ANTIGRAVITY_CONVERSATION_ID;

  const token = 'brain-test-token';
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'brain-test-csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;
  process.env.ANTIGRAVITY_CONVERSATION_ID = convA;

  const studio = createStudioServer({
    SidecarApp,
    Response: ResponseClass,
    appDataDir,
    cacheDir: join(tmpRoot, 'cache'),
    dataDir: join(tmpRoot, 'data'),
  });
  const httpServer = await studio.app.run();
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  const postJson = (path, body) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify(body),
    });

  try {
    await postJson('/api/workspace/register', { workspaceUris: [pathToFileURL(wsDir).href] });

    // 1. Resolve brain root locked to host convA
    const rootRes = await fetch(`${base}/api/workspace/brain-root?conversationId=${convB}`);
    assert.equal(rootRes.status, 200);
    const rootJson = await rootRes.json();
    assert.equal(rootJson.success, true);
    assert.equal(rootJson.exists, true);
    assert.equal(rootJson.conversationId, convA, 'brain-root must stay locked to host convId');
    assert.equal(rootJson.readOnly, false, 'brain-root should expose writable access');
    assert.equal(realpathSync(rootJson.path), realpathSync(brainA));

    // 2. List brain tree (with showIgnored=1) includes .system_generated cleanly
    const treeRes = await fetch(
      `${base}/api/workspace/tree?root=${encodeURIComponent(rootJson.path)}&scope=brain&showIgnored=1`
    );
    assert.equal(treeRes.status, 200);
    const treeJson = await treeRes.json();
    const names = treeJson.items.map((i) => i.name);
    assert.ok(names.includes('artifact.md'), 'brain tree must list artifact.md');
    assert.ok(names.includes('scratch'), 'brain tree must list scratch dir');
    assert.ok(names.includes('.system_generated'), 'brain tree exposes .system_generated without artificial blocking');

    // Subdirectory inside brain works
    const subRes = await fetch(
      `${base}/api/workspace/tree?root=${encodeURIComponent(rootJson.path)}&dir=${encodeURIComponent(join(brainA, 'scratch'))}&scope=brain`
    );
    assert.equal(subRes.status, 200);
    assert.ok((await subRes.json()).items.some((i) => i.name === 'draft.md'));

    // .system_generated direct browse is allowed (200)
    const sysRes = await fetch(
      `${base}/api/workspace/tree?root=${encodeURIComponent(rootJson.path)}&dir=${encodeURIComponent(join(brainA, '.system_generated'))}&scope=brain`
    );
    assert.equal(sysRes.status, 200, 'direct browse of .system_generated must succeed');

    // Other conversation brain or outside dir works via tree endpoints as well
    for (const dirRoot of [brainB, outsideDir]) {
      const okRes = await fetch(
        `${base}/api/workspace/tree?root=${encodeURIComponent(dirRoot)}&scope=brain&conversationId=${convB}`
      );
      assert.equal(okRes.status, 200, `scope=brain allows browsing valid directory: ${dirRoot}`);
    }

    // Standard workspace tree works on brainA directly too
    const plainBrainTree = await fetch(`${base}/api/workspace/tree?root=${encodeURIComponent(rootJson.path)}`);
    assert.equal(plainBrainTree.status, 200, 'workspace tree allows browsing any existing root directory');

    // 3. Search inside brain finds both draft.md and transcript.jsonl
    const searchOk = await fetch(
      `${base}/api/workspace/search?root=${encodeURIComponent(rootJson.path)}&q=draft&scope=brain&showIgnored=1`
    );
    assert.equal(searchOk.status, 200);
    assert.ok((await searchOk.json()).items.some((i) => i.name === 'draft.md'));

    const searchSys = await fetch(
      `${base}/api/workspace/search?root=${encodeURIComponent(rootJson.path)}&q=transcript&scope=brain&showIgnored=1`
    );
    assert.equal(searchSys.status, 200);
    assert.ok((await searchSys.json()).items.some((i) => i.name === 'transcript.jsonl'), 'brain search includes .system_generated');

    // 4. git-status and watch-state succeed for scope=brain
    const gsRes = await fetch(`${base}/api/workspace/git-status?root=${encodeURIComponent(rootJson.path)}&scope=brain`);
    assert.equal(gsRes.status, 200);
    assert.equal((await gsRes.json()).isGitRepo, false);

    const wsRes = await fetch(`${base}/api/workspace/watch-state?root=${encodeURIComponent(rootJson.path)}&scope=brain`);
    assert.equal(wsRes.status, 200);
    assert.equal((await wsRes.json()).success, true);

    // Grep with scope=brain (and legacy treeScope=brain alias) finds both Scratch Note and .system_generated content
    const grepRes = await fetch(
      `${base}/api/workspace/grep?root=${encodeURIComponent(rootJson.path)}&q=Scratch&scope=brain&showIgnored=1`
    );
    assert.equal(grepRes.status, 200);
    const grepJson = await grepRes.json();
    assert.ok(grepJson.matches.some((m) => m.name === 'draft.md'));

    const grepAliasRes = await fetch(
      `${base}/api/workspace/grep?root=${encodeURIComponent(rootJson.path)}&q=Scratch&scope=workspace&treeScope=brain&showIgnored=1`
    );
    assert.equal(grepAliasRes.status, 200);
    assert.ok((await grepAliasRes.json()).matches.some((m) => m.name === 'draft.md'));

    const grepSys = await fetch(
      `${base}/api/workspace/grep?root=${encodeURIComponent(rootJson.path)}&q=secret&scope=brain&showIgnored=1`
    );
    assert.equal(grepSys.status, 200);
    assert.ok((await grepSys.json()).matches.some((m) => m.name === 'transcript.jsonl'));

    // 5. Brain files are editable and save cleanly on /api/file/save
    const brainArtifactPath = join(brainA, 'artifact.md');
    const brainStat = await (await fetch(`${base}/api/file/stat?path=${encodeURIComponent(brainArtifactPath)}`)).json();
    const saveRes = await postJson('/api/file/save', {
      path: brainArtifactPath,
      content: '# Brain Artifact Updated\n',
      encoding: 'utf8',
      baseVersion: brainStat.version,
      baseMtimeMs: brainStat.mtimeMs,
    });
    assert.equal(saveRes.status, 200);
    assert.equal(readFileSync(brainArtifactPath, 'utf8'), '# Brain Artifact Updated\n');
  } finally {
    await studio.close();
    rmSync(tmpRoot, { recursive: true, force: true });
    if (prevLs === undefined) delete process.env.ANTIGRAVITY_LS_ADDRESS; else process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
    if (prevCsrf === undefined) delete process.env.ANTIGRAVITY_CSRF_TOKEN; else process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    if (prevPort === undefined) delete process.env.ANTIGRAVITY_SIDECAR_WEB_PORT; else process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = prevPort;
    if (prevTok === undefined) delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN; else process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = prevTok;
    if (prevConv === undefined) delete process.env.ANTIGRAVITY_CONVERSATION_ID; else process.env.ANTIGRAVITY_CONVERSATION_ID = prevConv;
  }
}

async function testFrontendBrainTab() {
  const dom = new JSDOM(readPublic('index.html'), {
    url: 'http://127.0.0.1/?conversationId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    const context = dom.getInternalVMContext();
    const evaluate = (source, filename) => runInContext(source, context, { filename, timeout: 5000 });
    const reply = (body) => ({ ok: true, json: async () => body });
    const requestedUrls = [];
    const previewContexts = [];
    let brainExists = true;
    let failWs2Git = false;

    window.localStorage.setItem('ws-studio-language', 'zh-CN');
    window.innerWidth = 960;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.ResizeObserver = class { observe() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};

    window.fetch = async (url) => {
      const parsed = new URL(url, 'http://127.0.0.1');
      requestedUrls.push(parsed.pathname + parsed.search);
      if (parsed.pathname === '/api/health') return reply({ vendorReady: false, converters: {}, generation: 1 });
      if (parsed.pathname === '/api/update/status') return reply({ success: true, autoCheck: false });
      if (parsed.pathname === '/api/ui/prefs') return reply({ success: true, prefs: {} });
      if (parsed.pathname === '/api/doc/produced') return reply({ success: true, docs: [] });
      if (parsed.pathname === '/api/transcript/steps') return reply({ success: true, steps: [], totalSteps: 0, sig: '' });
      if (parsed.pathname === '/api/workspace/register') {
        return reply({
          roots: [
            { path: '/ws1', name: 'ws1' },
            { path: '/ws2', name: 'ws2' },
          ],
          generation: 1,
        });
      }
      if (parsed.pathname === '/api/workspace/brain-root') {
        return reply(
          brainExists
            ? {
                success: true,
                exists: true,
                conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                path: '/appdata/brain/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                uri: 'file:///appdata/brain/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                name: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                readOnly: true,
              }
            : {
                success: true,
                exists: false,
                conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                path: '',
                uri: '',
                name: '',
                readOnly: true,
              }
        );
      }
      if (parsed.pathname === '/api/file/stat') {
        const p = parsed.searchParams.get('path') || '';
        const inBrain = p.includes('/appdata/brain/');
        return reply({
          success: true,
          path: p,
          exists: true,
          isFile: true,
          size: 42,
          mtimeMs: 1000,
          version: 'v1',
          accessScope: inBrain ? 'brain' : 'workspace',
          canSave: true,
          canSaveAs: true,
          canOpenLocal: true,
          readOnly: false,
        });
      }
      if (parsed.pathname === '/api/workspace/tree') {
        const isBrain = parsed.searchParams.get('scope') === 'brain';
        const rootParam = parsed.searchParams.get('root') || '';
        return reply({
          success: true,
          items: isBrain
            ? [
                {
                  name: 'artifact.md',
                  relPath: 'artifact.md',
                  path: '/appdata/brain/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/artifact.md',
                  uri: 'file:///appdata/brain/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/artifact.md',
                  isDir: false,
                  category: 'markdown',
                },
              ]
            : rootParam === '/ws2'
              ? [
                  {
                    name: 'WS2.md',
                    relPath: 'WS2.md',
                    path: '/ws2/WS2.md',
                    uri: 'file:///ws2/WS2.md',
                    isDir: false,
                    category: 'markdown',
                  },
                ]
            : [
                {
                  name: 'README.md',
                  relPath: 'README.md',
                  path: '/ws1/README.md',
                  uri: 'file:///ws1/README.md',
                  isDir: false,
                  category: 'markdown',
                },
              ],
        });
      }
      if (parsed.pathname === '/api/workspace/git-status') {
        const rootParam = parsed.searchParams.get('root') || '';
        if (rootParam === '/ws2' && failWs2Git) {
          return { ok: false, status: 500, text: async () => 'git failed', json: async () => ({ error: 'git failed' }) };
        }
        if (rootParam === '/ws1') {
          return reply({
            success: true,
            isGitRepo: true,
            branch: 'feat/ws1',
            dirtyCount: 1,
            fileStatuses: { 'README.md': 'M' },
            dirStatuses: {},
          });
        }
        return reply({ success: true, isGitRepo: false, branch: '', dirtyCount: 0, fileStatuses: {}, dirStatuses: {} });
      }
      return reply({ success: true });
    };

    window.WSModules = {
      createTrajectoryController: () => ({ setVisible() {}, destroy() {}, refresh: async () => {} }),
      renderTextOrImagePreview: async (ctx) => {
        previewContexts.push(ctx);
        return null;
      },
    };
    window.sidecar = {
      getWorkspaceUris: async () => ['file:///ws1', 'file:///ws2'],
      onWorkspaceChange() { return () => {}; },
    };

    for (const name of ['i18n.js', 'i18n/zh-CN.js', 'shared.js', 'icons.js', 'compact-chrome.js', 'app.js']) {
      evaluate(readPublic(name), name);
    }
    await setImmediate();
    await delay(30);

    const get = (id) => window.document.getElementById(id);
    const tabWorkbench = get('tabWorkbench');
    const tabBrain = get('tabBrain');
    const tabTrajectory = get('tabTrajectory');
    assert.ok(tabBrain, 'index.html must include #tabBrain inside topbar tabs');
    assert.equal(tabWorkbench.classList.contains('is-active'), true);
    assert.equal(tabBrain.classList.contains('is-active'), false);
    assert.equal(get('rootSelector').classList.contains('is-hidden'), false);
    assert.ok(get('treeContainer').textContent.includes('README.md'));

    // Click Brain tab -> switches tree to brain folder, keeps workbenchPane visible, hides rootSelector
    tabBrain.click();
    await setImmediate();
    await delay(30);

    assert.equal(tabBrain.classList.contains('is-active'), true);
    assert.equal(tabWorkbench.classList.contains('is-active'), false);
    assert.equal(tabTrajectory.classList.contains('is-active'), false);
    assert.equal(get('workbenchPane').classList.contains('is-hidden'), false);
    assert.equal(get('rootSelector').classList.contains('is-hidden'), true);
    assert.ok(get('treeRootMetaText').textContent.includes('会话输出'));
    assert.ok(get('treeContainer').textContent.includes('artifact.md'));
    assert.equal(get('treeContainer').textContent.includes('README.md'), false);
    assert.ok(requestedUrls.some((u) => u.startsWith('/api/workspace/tree?') && u.includes('scope=brain')));

    // Switch to trajectory and back to Brain preserves Brain view
    tabTrajectory.click();
    await setImmediate();
    assert.equal(tabTrajectory.classList.contains('is-active'), true);
    assert.equal(tabBrain.classList.contains('is-active'), false);

    tabBrain.click();
    await setImmediate();
    await delay(20);
    assert.equal(tabBrain.classList.contains('is-active'), true);
    assert.ok(get('treeContainer').textContent.includes('artifact.md'));

    // Switch back to Workbench restores host workspace roots
    tabWorkbench.click();
    await setImmediate();
    await delay(20);
    assert.equal(tabWorkbench.classList.contains('is-active'), true);
    assert.equal(tabBrain.classList.contains('is-active'), false);
    assert.equal(get('rootSelector').classList.contains('is-hidden'), false);
    assert.ok(get('treeContainer').textContent.includes('README.md'));

    // Enter Brain, open Brain doc (asset root -> Brain root), then reveal workspace file across scopes
    tabBrain.click();
    await setImmediate();
    await delay(30);
    await window.WSStudioBridge.openFile({
      name: 'artifact.md',
      relPath: 'sub/artifact.md',
      path: '/appdata/brain/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/sub/artifact.md',
      ext: '.md',
      category: 'markdown',
    });
    assert.equal(
      previewContexts.at(-1)?.workspaceRoot,
      '/appdata/brain/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'Brain doc preview must receive brainRoot as workspaceRoot'
    );

    assert.equal(get('treeGitBranchBadge').classList.contains('is-hidden'), true);
    const locateBtn = get('previewLocateTreeBtn');
    await window.WSStudioBridge.openFile({
      name: 'README.md',
      relPath: 'README.md',
      path: '/ws1/README.md',
      ext: '.md',
      category: 'markdown',
    });
    locateBtn.click();
    await setImmediate();
    await delay(30);
    assert.equal(window.WSStudioBridge.getTreeSource(), 'workspace');
    assert.equal(get('treeGitBranchBadge').classList.contains('is-hidden'), false);
    assert.ok(get('treeGitBranchBadge').textContent.includes('feat/ws1'));
    assert.ok(get('treeContainer').querySelector('.ws-tree-git'));

    // Switching to another root whose /api/workspace/git-status fails must clear stale Git badge
    failWs2Git = true;
    const sel = get('rootSelector');
    sel.value = '/ws2';
    sel.dispatchEvent(new window.Event('change'));
    await setImmediate();
    await delay(30);
    assert.equal(get('treeGitBranchBadge').classList.contains('is-hidden'), true);
    assert.equal(get('treeContainer').querySelector('.ws-tree-git'), null);

    // Non-existent brain dir renders clear empty message
    brainExists = false;
    tabBrain.click();
    await setImmediate();
    await delay(20);
    assert.equal(get('treeRootMetaText').textContent, '当前会话暂无输出目录');
    assert.ok(get('treeContainer').querySelector('.ws-tree-empty'));
  } finally {
    try {
      window.dispatchEvent(new window.Event('pagehide'));
    } catch {}
    window.close();
  }
}

await testBackendBrainRoutes();
await testFrontendBrainTab();
console.log('[test-fork-brain-workspace-tab] ALL PASSED');
