import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { relative } from 'node:path';
import { normalizeCase } from './security.mjs';

const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_STATUS_ENTRIES = 10000;

const STATUS_PRIORITY = {
  '!': 6,
  D: 5,
  A: 4,
  M: 3,
  R: 2,
  U: 1,
};

function execGit(args, cwd) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', '-C', cwd, ...args],
      {
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: stdout || '',
          stderr: stderr || '',
        });
      }
    );
  });
}

function emptyGitStatus() {
  return {
    isGitRepo: false,
    branch: '',
    dirtyCount: 0,
    fileStatuses: {},
    dirStatuses: {},
    truncated: false,
  };
}

function parseBranchHeader(headerLine) {
  const raw = String(headerLine || '').replace(/^##\s*/, '').trim();
  if (!raw) return '';
  if (raw === 'HEAD (no branch)') return 'HEAD';
  const initMatch = /^(?:No commits yet|Initial commit) on\s+(.+)$/i.exec(raw);
  if (initMatch) return initMatch[1].trim();
  const dotsIdx = raw.indexOf('...');
  if (dotsIdx !== -1) return raw.slice(0, dotsIdx).trim();
  const bracketIdx = raw.indexOf(' [');
  if (bracketIdx !== -1) return raw.slice(0, bracketIdx).trim();
  return raw;
}

function mapPorcelainXY(xy) {
  if (!xy || xy.length < 2) return '';
  const x = xy[0];
  const y = xy[1];
  if (xy === '??') return 'U';
  if (xy === '!!') return '';
  if (
    xy === 'UU' || xy === 'AA' || xy === 'DD' ||
    xy === 'AU' || xy === 'UA' || xy === 'DU' || xy === 'UD'
  ) {
    return '!';
  }
  if (x === 'R' || x === 'C') return 'R';
  if (x === 'D' || y === 'D') return 'D';
  if (x === 'A') return 'A';
  if (x === 'M' || y === 'M' || x === 'T' || y === 'T') return 'M';
  return 'M';
}

function pickHigherStatus(prev, next) {
  if (!prev) return next;
  return (STATUS_PRIORITY[next] || 0) > (STATUS_PRIORITY[prev] || 0) ? next : prev;
}

function stripSubPrefix(normPath, subPrefixNorm) {
  if (!subPrefixNorm) return normPath;
  const prefix = `${subPrefixNorm}/`;
  const isWin = process.platform === 'win32';
  const match = isWin
    ? normPath.toLowerCase().startsWith(prefix.toLowerCase())
    : normPath.startsWith(prefix);
  return match ? normPath.slice(prefix.length) : '';
}

export function parseGitStatusPorcelainZ(stdout, { subPrefix = '', maxEntries = MAX_STATUS_ENTRIES } = {}) {
  const tokens = String(stdout || '').split('\0');
  let i = 0;
  let branch = '';

  if (tokens.length > 0 && tokens[0].startsWith('## ')) {
    branch = parseBranchHeader(tokens[0]);
    i = 1;
  }

  const subPrefixNorm = String(subPrefix || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

  const fileStatuses = Object.create(null);
  const dirStatuses = Object.create(null);
  let dirtyCount = 0;
  let truncated = false;

  for (; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;
    if (rec.length < 4 || rec[2] !== ' ') continue;

    const xy = rec.slice(0, 2);
    const rawPath = rec.slice(3);
    const x = xy[0];
    if (x === 'R' || x === 'C') {
      // Porcelain v1 `-z` appends the original path as the next NUL token.
      i += 1;
    }

    const code = mapPorcelainXY(xy);
    if (!code) continue;

    const hadTrailingSlash = rawPath.endsWith('/') || rawPath.endsWith('\\');
    const cleanRepoPath = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const relPath = stripSubPrefix(cleanRepoPath, subPrefixNorm);
    if (!relPath) continue;

    if (dirtyCount >= maxEntries) {
      truncated = true;
      break;
    }
    dirtyCount += 1;

    if (hadTrailingSlash) {
      dirStatuses[relPath] = pickHigherStatus(dirStatuses[relPath], code);
    } else {
      fileStatuses[relPath] = pickHigherStatus(fileStatuses[relPath], code);
    }

    const parts = relPath.split('/');
    for (let depth = 1; depth < parts.length; depth++) {
      const parentRel = parts.slice(0, depth).join('/');
      dirStatuses[parentRel] = pickHigherStatus(dirStatuses[parentRel], code);
    }
  }

  return {
    isGitRepo: true,
    branch,
    dirtyCount,
    fileStatuses,
    dirStatuses,
    truncated,
  };
}

export async function getWorkspaceGitStatus(rootPath) {
  if (!rootPath || typeof rootPath !== 'string' || !existsSync(rootPath)) {
    return emptyGitStatus();
  }
  try {
    if (!statSync(rootPath).isDirectory()) return emptyGitStatus();
  } catch {
    return emptyGitStatus();
  }

  const topRes = await execGit(['rev-parse', '--show-toplevel'], rootPath);
  if (!topRes.ok) {
    return emptyGitStatus();
  }

  const toplevelRaw = topRes.stdout.trim();
  let subPrefix = '';
  if (toplevelRaw) {
    try {
      const topReal = realpathSync(toplevelRaw);
      const rootReal = realpathSync(rootPath);
      if (normalizeCase(topReal) !== normalizeCase(rootReal)) {
        const rel = relative(topReal, rootReal);
        if (rel && !rel.startsWith('..')) {
          subPrefix = rel.replace(/\\/g, '/');
        }
      }
    } catch {}
  }

  const statusRes = await execGit(['status', '--porcelain=v1', '-z', '-b', '--', '.'], rootPath);
  if (!statusRes.ok) {
    return emptyGitStatus();
  }

  return parseGitStatusPorcelainZ(statusRes.stdout, { subPrefix });
}
