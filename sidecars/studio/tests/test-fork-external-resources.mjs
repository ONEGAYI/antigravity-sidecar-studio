import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');
const PUBLIC_DIR = join(STUDIO_DIR, 'public');
const NM_DIR = join(STUDIO_DIR, 'node_modules');

async function testCspAllowsExternalMediaAndBlocksScripts() {
  const indexHtml = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');
  const m = /<meta\b[^>]*http-equiv=(["'])Content-Security-Policy\1[^>]*content=(["'])([^\2]+?)\2/i.exec(
    indexHtml
  );
  assert.ok(m, 'index.html must define Content-Security-Policy');
  const csp = m[3];

  assert.match(csp, /img-src[^;]*https:/i, 'img-src must allow https:');
  assert.match(csp, /img-src[^;]*http:/i, 'img-src must allow http:');
  assert.match(csp, /media-src[^;]*https:/i, 'media-src must allow https:');
  assert.match(csp, /style-src[^;]*https:/i, 'style-src must allow https:');
  assert.match(csp, /font-src[^;]*https:/i, 'font-src must allow https:');

  // Keep local script baseline intact (no unsafe-eval or remote script CDNs) while opening frame/connect/resource policies
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("script-src 'self' 'unsafe-inline' blob:"));
  assert.ok(csp.includes('connect-src'));
  assert.ok(csp.includes('frame-src'));
  assert.doesNotMatch(csp, /unsafe-eval/i);
}

async function testMarkdownExternalAndLocalImages() {
  const dom = new JSDOM('<!doctype html><div id="toolbar"></div><main id="stage"></main>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  try {
    const ctx = dom.getInternalVMContext();
    const loadFile = (absPath) =>
      runInContext(readFileSync(absPath, 'utf8'), ctx, { filename: absPath, timeout: 5000 });

    loadFile(join(NM_DIR, 'marked', 'lib', 'marked.umd.js'));
    loadFile(join(NM_DIR, 'dompurify', 'dist', 'purify.min.js'));
    loadFile(join(NM_DIR, 'katex', 'dist', 'katex.min.js'));
    loadFile(join(PUBLIC_DIR, 'shared.js'));
    loadFile(join(PUBLIC_DIR, 'i18n.js'));
    loadFile(join(PUBLIC_DIR, 'i18n', 'zh-CN.js'));
    loadFile(join(PUBLIC_DIR, 'i18n', 'zh-CN-previewers.js'));
    loadFile(join(PUBLIC_DIR, 'previewers', 'markdown-math.js'));
    loadFile(join(PUBLIC_DIR, 'previewers', 'text-viewer.js'));

    const { window } = dom;
    const { document } = window;
    window.WSCompactChrome = { mountFontControls: () => () => {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};

    const mdSource = [
      '# Demo',
      '![badge](https://img.shields.io/badge/OS-Windows-blue)',
      '<img src="assets/pics/主题切换动效.webp" alt="theme-switch" width="760">',
      '![diagram](./docs/arch.svg)',
      '<picture><source media="(prefers-color-scheme: dark)" srcset="assets/dark.png 1x, https://cdn.example.com/dark-2x.png 2x"><img src="assets/light.png" alt="picture-fallback"></picture>',
      '<style>.custom-note { color: red; }</style><div class="custom-note">styled</div>',
      '<iframe src="https://example.com/embed"></iframe>',
      '<iframe src="data:text/html,<h1>inline-frame</h1>"></iframe>',
      '<a href="data:text/plain,hello">data-link</a>',
      '<a href="file:///C:/tmp/sample.md#sec">file-link</a>',
      '<a href="README.en.md">English</a>',
      '<script>window.__xss=1</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">bad</a><a href="vbscript:msgbox(1)">bad-vbs</a>',
    ].join('\n\n');

    const openedRelative = [];
    window.fetch = async () => new Response(mdSource);
    window.TextDecoder = TextDecoder;

    const stage = document.querySelector('#stage');
    const toolbar = document.querySelector('#toolbar');
    const ctrl = await window.WSModules.renderTextOrImagePreview({
      stageEl: stage,
      toolbarEl: toolbar,
      conversationId: 'conv-1',
      getWorkspaceGen: () => 3,
      workspaceRoot: 'D:\\CODE\\Project\\QuotaTray',
      file: {
        path: 'D:\\CODE\\Project\\QuotaTray\\README.md',
        ext: '.md',
        category: 'markdown',
        mtimeMs: 123456,
      },
      prevState: { mdMode: 'rendered', autoSave: false },
      onSaveFile: async () => ({ success: true }),
      onOpenFile: (targetPath) => openedRelative.push(targetPath),
    });

    const imgs = Array.from(stage.querySelectorAll('img'));
    const srcs = imgs.map((el) => el.getAttribute('src'));

    // 1. External image preserved (not blocked placeholder)
    assert.ok(
      srcs.includes('https://img.shields.io/badge/OS-Windows-blue'),
      `External https image must remain intact, got: ${JSON.stringify(srcs)}`
    );
    assert.equal(stage.textContent.includes('已屏蔽外部图片'), false, 'Must not replace images with blocked placeholder');

    // 2. Local relative Windows images resolved to /api/file/raw
    const localWebp = srcs.find((s) => s && s.includes(encodeURIComponent('主题切换动效.webp')));
    assert.ok(localWebp, `Local webp image must resolve to /api/file/raw, got: ${JSON.stringify(srcs)}`);
    const localWebpUrl = new URL(localWebp, 'http://127.0.0.1');
    assert.equal(localWebpUrl.pathname, '/api/file/raw');
    assert.equal(
      localWebpUrl.searchParams.get('path'),
      'D:/CODE/Project/QuotaTray/assets/pics/主题切换动效.webp'
    );
    assert.equal(localWebpUrl.searchParams.get('conversationId'), 'conv-1');
    assert.equal(localWebpUrl.searchParams.get('workspaceGen'), '3');

    // 3. Local .svg resolves with renderImg=1
    const localSvg = srcs.find((s) => s && s.includes('arch.svg'));
    assert.ok(localSvg, `Local svg image must resolve to /api/file/raw, got: ${JSON.stringify(srcs)}`);
    const localSvgUrl = new URL(localSvg, 'http://127.0.0.1');
    assert.equal(localSvgUrl.searchParams.get('path'), 'D:/CODE/Project/QuotaTray/docs/arch.svg');
    assert.equal(localSvgUrl.searchParams.get('renderImg'), '1');

    // 4. <picture> and <source srcset> preserved and local part rewritten
    const sourceEl = stage.querySelector('picture > source');
    assert.ok(sourceEl, '<picture><source> must not be stripped');
    const srcsetVal = sourceEl.getAttribute('srcset') || '';
    assert.ok(srcsetVal.includes('/api/file/raw?'), `Local srcset URL must rewrite: ${srcsetVal}`);
    assert.ok(srcsetVal.includes('https://cdn.example.com/dark-2x.png'), `External srcset URL must stay: ${srcsetVal}`);

    // 5. Inline <style>/<iframe> + data:/file: links preserved while <script>/onerror/javascript:/vbscript: baseline XSS stay stripped
    assert.ok(stage.querySelector('iframe[src="https://example.com/embed"]'), 'iframe tag must be allowed');
    assert.ok(stage.querySelector('iframe[src^="data:text/html"]'), 'data: URI iframe must remain intact');
    const dataLink = Array.from(stage.querySelectorAll('a')).find((a) => a.textContent === 'data-link');
    assert.ok(dataLink?.getAttribute('href')?.startsWith('data:text/plain'), 'data: link href must remain intact');
    const fileLink = Array.from(stage.querySelectorAll('a')).find((a) => a.textContent === 'file-link');
    assert.equal(fileLink?.getAttribute('href'), 'file:///C:/tmp/sample.md#sec', 'file: link href must remain intact');
    assert.ok(stage.querySelector('style'), 'style tag must be preserved');
    assert.equal(stage.querySelector('script'), null, 'script tag baseline XSS must be stripped');
    const xImg = imgs.find((el) => el.getAttribute('alt') === null && el.getAttribute('src')?.endsWith('/x'));
    if (xImg) {
      assert.equal(xImg.getAttribute('onerror'), null);
    }
    const badLink = Array.from(stage.querySelectorAll('a')).find((a) => a.textContent === 'bad');
    assert.equal(badLink?.getAttribute('href'), null);
    const badVbsLink = Array.from(stage.querySelectorAll('a')).find((a) => a.textContent === 'bad-vbs');
    assert.equal(badVbsLink?.getAttribute('href'), null);

    // 7. file:// URI hash fragments, UNC hosts, and pathToFileUri shared helper
    const hashRes = window.WSShared.resolveMarkdownAssetUrl('file:///C:/docs/pic%201.png#zoom=2', {
      workspaceRoot: 'C:\\docs',
    });
    assert.equal(hashRes.filePath, 'C:/docs/pic 1.png');
    assert.equal(hashRes.hash, '#zoom=2');
    assert.ok(hashRes.url.endsWith('#zoom=2'));
    const uncRes = window.WSShared.resolveMarkdownAssetUrl('file://fileserver/share/a%20b/chart.png#top', {
      workspaceRoot: 'C:\\docs',
    });
    assert.equal(uncRes.filePath, '//fileserver/share/a b/chart.png');
    assert.ok(uncRes.url.endsWith('#top'));
    assert.equal(window.WSShared.pathToFileUri('\\\\fileserver\\share\\doc #1.md'), 'file://fileserver/share/doc%20%231.md');

    // 6. Relative link opens via onOpenFile
    const relLink = Array.from(stage.querySelectorAll('a')).find((a) => a.textContent === 'English');
    assert.ok(relLink, 'Relative markdown link must exist');
    relLink.click();
    assert.deepEqual(openedRelative, ['D:/CODE/Project/QuotaTray/README.en.md']);

    ctrl?.destroy?.();
  } finally {
    dom.window.close();
  }
}

async function testDocxAllowsExternalImages() {
  const docxSrc = readFileSync(join(PUBLIC_DIR, 'previewers', 'docx-viewer.js'), 'utf8');
  assert.doesNotMatch(
    docxSrc,
    /!src\.startsWith\('blob:'\)\s*&&\s*!src\.startsWith\('data:image\/'\)/,
    'docx-viewer.js must allow https:/http: external images too'
  );
}

async function testServerRawSvgRenderImg() {
  const { createStudioServer, loadSdk } = await import('../server.mjs');
  const { SidecarApp, Response: ResponseClass } = await loadSdk();
  const tmpRoot = mkdtempSync(join(tmpdir(), 'ws-fork-ext-'));
  const wsDir = join(tmpRoot, 'ws');
  mkdirSync(wsDir, { recursive: true });
  const svgFile = join(wsDir, 'badge.svg');
  writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', 'utf8');

  const token = 'test-fork-ext-token';
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:59999';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

  const studio = createStudioServer({
    SidecarApp,
    Response: ResponseClass,
    appDataDir: join(tmpRoot, 'appdata'),
    cacheDir: join(tmpRoot, 'cache'),
  });
  const srv = await studio.app.run();
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const rReg = await fetch(`${base}/api/workspace/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ workspaceUris: [pathToFileURL(wsDir).href] }),
    });
    assert.equal(rReg.status, 200);

    const rDefault = await fetch(`${base}/api/file/raw?path=${encodeURIComponent(svgFile)}`);
    assert.equal(rDefault.status, 200);
    assert.equal(rDefault.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
    assert.equal(rDefault.headers.get('content-disposition'), null);
    assert.equal(rDefault.headers.get('content-security-policy'), null);

    const rImg = await fetch(`${base}/api/file/raw?path=${encodeURIComponent(svgFile)}&renderImg=1`);
    assert.equal(rImg.status, 200);
    assert.equal(rImg.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  } finally {
    await studio.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await testCspAllowsExternalMediaAndBlocksScripts();
await testMarkdownExternalAndLocalImages();
await testDocxAllowsExternalImages();
await testServerRawSvgRenderImg();
console.log('[test-fork-external-resources] ALL PASSED');
