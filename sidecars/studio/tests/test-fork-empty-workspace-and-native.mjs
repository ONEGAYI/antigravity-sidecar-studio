import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const studioDir = new URL('../', import.meta.url);
const publicDir = new URL('../public/', import.meta.url);
const readPublic = (name) => readFileSync(new URL(name, publicDir), 'utf8');

async function bootStudio({ sidecarImpl, onRegister, responses = {} }, runCheck) {
  const dom = new JSDOM(readPublic('index.html'), {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    const context = dom.getInternalVMContext();
    const evaluate = (source, filename) => runInContext(source, context, { filename, timeout: 5000 });
    const reply = (body) => ({ ok: true, json: async () => body });
    const registerCalls = [];

    window.localStorage.setItem('ws-studio-language', 'zh-CN');
    window.innerWidth = 960;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.ResizeObserver = class { observe() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};

    window.fetch = async (url, options = {}) => {
      const path = String(url).split('?')[0];
      if (path === '/api/workspace/register') {
        const payload = JSON.parse(options.body || '{}');
        registerCalls.push(payload);
        if (onRegister) return reply(onRegister(payload));
        return reply({ roots: [], generation: registerCalls.length });
      }
      if (path === '/api/health') {
        return reply({
          vendorReady: false,
          converters: {},
          generation: 1,
          ...(Object.hasOwn(responses, '/api/health') ? responses['/api/health'] : {}),
        });
      }
      if (path === '/api/update/status') return reply({ success: true, autoCheck: false });
      if (path === '/api/ui/prefs') return reply({ success: true, prefs: {} });
      if (path === '/api/doc/produced') return reply({ success: true, docs: [] });
      if (path === '/api/workspace/git-status') {
        return reply({ success: true, isGitRepo: false, branch: '', dirtyCount: 0, fileStatuses: {}, dirStatuses: {} });
      }
      if (Object.hasOwn(responses, path)) return reply(responses[path]);
      return reply({ success: true });
    };

    if (sidecarImpl) {
      window.sidecar = sidecarImpl;
    }
    window.WSModules = {
      createTrajectoryController: () => ({ setVisible() {}, destroy() {} }),
      renderTextOrImagePreview: async () => null,
    };

    for (const name of ['i18n.js', 'i18n/zh-CN.js', 'shared.js', 'icons.js', 'compact-chrome.js', 'app.js']) {
      evaluate(readPublic(name), name);
    }
    await setImmediate();
    await delay(20);

    await runCheck({
      window,
      document: window.document,
      registerCalls,
      get: (id) => window.document.getElementById(id),
    });
  } finally {
    try {
      window.dispatchEvent(new window.Event('pagehide'));
    } catch {}
    window.close();
  }
}

async function main() {
  // 1. sidecar.json must NOT register file_extensions that hijack native fileView opens
  const sidecarCfg = JSON.parse(readFileSync(new URL('sidecar.json', studioDir), 'utf8'));
  const views = sidecarCfg?.ui_config?.views || [];
  assert.ok(views.length > 0, 'sidecar.json must declare at least one view');
  for (const view of views) {
    assert.equal(
      view.file_extensions,
      undefined,
      'sidecar.json aux-pane view must not set file_extensions (which hijacks native fileView tabs)'
    );
    assert.equal(
      view.fileExtensions,
      undefined,
      'sidecar.json aux-pane view must not set fileExtensions'
    );
  }

  // 2. Empty workspace array [] immediately transitions tree off "正在等待工作区同步..."
  await bootStudio(
    {
      sidecarImpl: {
        getWorkspaceUris: async () => [],
        onWorkspaceChange() {
          return () => {};
        },
      },
    },
    async ({ get, registerCalls }) => {
      assert.ok(registerCalls.length >= 1, 'empty initialUris should still sync /api/workspace/register');
      assert.equal(get('treeRootMetaText').textContent, '未检测到打开的工作区');
      assert.ok(get('treeContainer').querySelector('.ws-tree-empty'), 'no-workspace help should render');
    }
  );

  // 2b. Standalone mode (no window.sidecar) renders no-workspace state immediately
  await bootStudio(
    { sidecarImpl: null },
    async ({ get, registerCalls }) => {
      assert.ok(registerCalls.length >= 1, 'standalone mode should initialize empty workspace state');
      assert.equal(get('treeRootMetaText').textContent, '未检测到打开的工作区');
    }
  );

  // 3. Hanging getWorkspaceUris() falls back after startup timeout, then accepts late workspace change + native button
  let pushWorkspaceChange = null;
  const toggleCalls = [];
  await bootStudio(
    {
      sidecarImpl: {
        getWorkspaceUris: () => new Promise(() => {}),
        onWorkspaceChange(cb) {
          pushWorkspaceChange = cb;
          return () => {};
        },
        ui: {
          toggleAuxPane(req) {
            toggleCalls.push(req);
          },
        },
      },
      onRegister(payload) {
        if (Array.isArray(payload.workspaceUris) && payload.workspaceUris.length > 0) {
          return { roots: [{ path: '/workspace', name: 'workspace' }], generation: 2 };
        }
        return { roots: [], generation: 1 };
      },
      responses: {
        '/api/workspace/tree': {
          items: [
            {
              name: 'README.md',
              relPath: 'README.md',
              path: '/workspace/README.md',
              uri: 'file:///workspace/README.md',
              isDir: false,
              category: 'markdown',
            },
          ],
        },
      },
    },
    async ({ get }) => {
      await delay(1150);
      assert.equal(
        get('treeRootMetaText').textContent,
        '未检测到打开的工作区',
        'hanging getWorkspaceUris() must fall back instead of staying stuck on waiting'
      );
      assert.equal(typeof pushWorkspaceChange, 'function');

      pushWorkspaceChange(['file:///workspace']);
      await delay(60);
      assert.equal(get('treeRootMetaText').textContent, '根目录: workspace');

      const nativeBtn = get('treeContainer').querySelector('.ws-tree-row .ws-tree-mini-btn');
      assert.ok(nativeBtn, 'tree row should include native open button');
      nativeBtn.click();
      assert.equal(toggleCalls.length, 1);
      assert.equal(toggleCalls[0]?.tabType, 'fileView');
      assert.equal(toggleCalls[0]?.uri, 'file:///workspace/README.md');

      // Switching back to empty workspace clears tree cleanly
      pushWorkspaceChange([]);
      await delay(60);
      assert.equal(get('treeRootMetaText').textContent, '未检测到打开的工作区');
    }
  );

  // 4. Standalone & timeout fallback preserve env-seeded health.roots instead of wiping them with []
  for (const mode of ['standalone', 'timeout']) {
    await bootStudio(
      {
        sidecarImpl:
          mode === 'timeout'
            ? {
                getWorkspaceUris: () => new Promise(() => {}),
                onWorkspaceChange() {
                  return () => {};
                },
              }
            : null,
        responses: {
          '/api/health': {
            roots: [{ path: '/seeded', uri: 'file:///seeded', name: 'seeded' }],
          },
          '/api/workspace/tree': { items: [] },
        },
        onRegister(payload) {
          const uris = Array.isArray(payload.workspaceUris) ? payload.workspaceUris : [];
          return uris.includes('file:///seeded')
            ? { roots: [{ path: '/seeded', name: 'seeded', uri: 'file:///seeded' }], generation: 2 }
            : { roots: [], generation: 2 };
        },
      },
      async ({ get, registerCalls }) => {
        if (mode === 'timeout') await delay(1150);
        assert.deepEqual(registerCalls[0]?.workspaceUris, ['file:///seeded'], `${mode} must preserve seeded roots`);
        assert.equal(get('treeRootMetaText').textContent, '根目录: seeded');
      }
    );
  }

  console.log('[test-fork-empty-workspace-and-native] ALL PASSED');
}

await main();
