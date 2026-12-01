import { execFileSync } from 'node:child_process';
import { basename, extname } from 'node:path';

const MAX_TOKENS = 5000;
const MAX_BYTES = MAX_TOKENS * 4;

const SKIP_LOCKFILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'Cargo.lock',
  'go.sum',
]);

const SKIP_DIR_RE = /(?:^|\/)(?:node_modules|dist|build|cache|\.cache|tmp)\//;

const SKIP_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svg',
  '.mp4', '.mov', '.webm', '.mp3', '.wav',
  '.pdf', '.docx', '.xlsx', '.xls', '.pptx',
  '.zip', '.tar', '.gz', '.7z',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.wasm', '.bcmap', '.pfb', '.bin',
]);

function shouldSkip(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (SKIP_DIR_RE.test(norm)) return true;
  if (SKIP_LOCKFILES.has(basename(norm))) return true;
  if (SKIP_EXTS.has(extname(norm).toLowerCase())) return true;
  return false;
}

function main() {
  const raw = execFileSync(
    'git',
    ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACM', '-z'],
    { encoding: 'utf8' }
  );
  const files = raw.split('\0').filter(Boolean);
  const violations = [];

  for (const relPath of files) {
    if (shouldSkip(relPath)) continue;
    const sizeOut = execFileSync('git', ['cat-file', '-s', `:${relPath}`], { encoding: 'utf8' }).trim();
    const bytes = Number(sizeOut);
    if (!Number.isFinite(bytes)) continue;
    if (bytes > MAX_BYTES) {
      violations.push({
        relPath,
        bytes,
        kb: (bytes / 1024).toFixed(1),
        tokens: Math.ceil(bytes / 4),
      });
    }
  }

  if (violations.length > 0) {
    console.error(
      `\n[pre-commit] 提交被拦截：以下文件超过 ${MAX_TOKENS} token（约 ${(MAX_BYTES / 1024).toFixed(1)} KB / ${MAX_BYTES} 字节）上限：`
    );
    for (const v of violations) {
      console.error(`  - ${v.relPath}：${v.bytes} bytes (${v.kb} KB，约 ${v.tokens} tokens)`);
    }
    console.error('\n请按功能将超大文件拆分为多个职责清晰的模块后再提交。\n');
    process.exit(1);
  }
}

main();
