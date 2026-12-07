import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
}

async function testGitStatusModule() {
  const { getWorkspaceGitStatus, parseGitStatusPorcelainZ } = await import('../lib/git-status.mjs');

  // 1. Pure parser tests (including branch, modified, added, untracked, renamed, CJK, conflicts)
  {
    const sample =
      '## main...origin/main [ahead 1]\0' +
      ' M src/app.js\0' +
      'A  docs/新增指南.md\0' +
      '?? assets/主题.webp\0' +
      'R  new-name.txt\0old-name.txt\0' +
      'UU conflict.txt\0';
    const parsed = parseGitStatusPorcelainZ(sample);
    assert.equal(parsed.isGitRepo, true);
    assert.equal(parsed.branch, 'main');
    assert.equal(parsed.fileStatuses['src/app.js'], 'M');
    assert.equal(parsed.fileStatuses['docs/新增指南.md'], 'A');
    assert.equal(parsed.fileStatuses['assets/主题.webp'], 'U');
    assert.equal(parsed.fileStatuses['new-name.txt'], 'R');
    assert.equal(parsed.fileStatuses['old-name.txt'], undefined);
    assert.equal(parsed.fileStatuses['conflict.txt'], '!');
    assert.equal(parsed.dirStatuses['src'], 'M');
    assert.equal(parsed.dirStatuses['docs'], 'A');
    assert.equal(parsed.dirStatuses['assets'], 'U');
    assert.equal(parsed.dirtyCount, 5);
  }

  // 2. Real Git repo + non-Git dir + nested subworkspace
  const tmpRoot = mkdtempSync(join(tmpdir(), 'ws-fork-git-'));
  const nonGitDir = join(tmpRoot, 'plain');
  const repoDir = join(tmpRoot, 'repo');
  mkdirSync(nonGitDir, { recursive: true });
  mkdirSync(join(repoDir, 'docs'), { recursive: true });

  try {
    const nonGit = await getWorkspaceGitStatus(nonGitDir);
    assert.equal(nonGit.isGitRepo, false);
    assert.equal(nonGit.branch, '');
    assert.equal(nonGit.dirtyCount, 0);
    assert.deepEqual(nonGit.fileStatuses, {});

    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'user.name', 'Test User']);
    writeFileSync(join(repoDir, 'README.md'), '# init\n', 'utf8');
    writeFileSync(join(repoDir, 'docs', 'guide.md'), '# guide\n', 'utf8');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'init']);

    const clean = await getWorkspaceGitStatus(repoDir);
    assert.equal(clean.isGitRepo, true);
    assert.equal(clean.branch, 'main');
    assert.equal(clean.dirtyCount, 0);

    writeFileSync(join(repoDir, 'README.md'), '# edited\n', 'utf8');
    writeFileSync(join(repoDir, 'docs', '新文件.md'), '# new\n', 'utf8');
    const dirty = await getWorkspaceGitStatus(repoDir);
    assert.equal(dirty.isGitRepo, true);
    assert.equal(dirty.branch, 'main');
    assert.equal(dirty.fileStatuses['README.md'], 'M');
    assert.equal(dirty.fileStatuses['docs/新文件.md'], 'U');
    assert.equal(dirty.dirStatuses['docs'], 'U');
    assert.equal(dirty.dirtyCount, 2);

    // Nested subdirectory workspace
    const subDirty = await getWorkspaceGitStatus(join(repoDir, 'docs'));
    assert.equal(subDirty.isGitRepo, true);
    assert.equal(subDirty.branch, 'main');
    assert.equal(subDirty.fileStatuses['新文件.md'], 'U');
    assert.equal(subDirty.fileStatuses['README.md'], undefined);

    // 3. HTTP route /api/workspace/git-status
    const { createStudioServer, loadSdk } = await import('../server.mjs');
    const { SidecarApp, Response: ResponseClass } = await loadSdk();
    const token = 'test-fork-git-token';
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
        body: JSON.stringify({ workspaceUris: [pathToFileURL(repoDir).href, pathToFileURL(nonGitDir).href] }),
      });
      assert.equal(rReg.status, 200);

      const rRepo = await fetch(`${base}/api/workspace/git-status?root=${encodeURIComponent(repoDir)}`);
      assert.equal(rRepo.status, 200);
      const repoJson = await rRepo.json();
      assert.equal(repoJson.success, true);
      assert.equal(repoJson.isGitRepo, true);
      assert.equal(repoJson.branch, 'main');
      assert.equal(repoJson.fileStatuses['README.md'], 'M');
      assert.equal(repoJson.fileStatuses['docs/新文件.md'], 'U');

      const rPlain = await fetch(`${base}/api/workspace/git-status?root=${encodeURIComponent(nonGitDir)}`);
      assert.equal(rPlain.status, 200);
      const plainJson = await rPlain.json();
      assert.equal(plainJson.success, true);
      assert.equal(plainJson.isGitRepo, false);
    } finally {
      await studio.close();
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
  const indexHtml = readFileSync(join(TEST_DIR, '..', 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="treeRootMetaText"'), 'index.html must include #treeRootMetaText');
  assert.ok(indexHtml.includes('id="treeGitBranchBadge"'), 'index.html must include #treeGitBranchBadge');
  const stylesCss = readFileSync(join(TEST_DIR, '..', 'public', 'styles.css'), 'utf8');
  assert.ok(stylesCss.includes('.ws-tree-git'), 'styles.css must style .ws-tree-git badges');
  assert.ok(stylesCss.includes('.ws-tree-branch'), 'styles.css must style .ws-tree-branch badge');
}

await testGitStatusModule();
console.log('[test-fork-git-status] ALL PASSED');
