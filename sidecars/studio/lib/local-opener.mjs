import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { makeHttpError } from './security.mjs';

const MAX_STDIO_BYTES = 8192;

const WIN_REVEAL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '$target = $env:SIDECAR_OPEN_TARGET',
  'if (-not $target) {',
  "  [Console]::Error.WriteLine('Missing target path')",
  '  exit 1',
  '}',
  "$target = $target.Replace('/', '\\')",
  'if (-not (Test-Path -LiteralPath $target)) {',
  "  [Console]::Error.WriteLine('Target file does not exist')",
  '  exit 1',
  '}',
  "$sysRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\\Windows' }",
  "$explorer = Join-Path $sysRoot 'explorer.exe'",
  '$psi = New-Object System.Diagnostics.ProcessStartInfo',
  '$psi.FileName = $explorer',
  '$psi.Arguments = \'/select,"\' + $target.Replace(\'"\', \'\') + \'"\'',
  '$psi.UseShellExecute = $true',
  '$psi.ErrorDialog = $false',
  'try {',
  '  $proc = [System.Diagnostics.Process]::Start($psi)',
  '  if ($proc) { $proc.Dispose() }',
  '} catch {',
  '  $msg = $_.Exception.Message',
  '  [Console]::Error.WriteLine($msg)',
  '  exit 1',
  '}',
].join('\n');

const WIN_REVEAL_ENCODED = Buffer.from(WIN_REVEAL_SCRIPT, 'utf16le').toString('base64');

/**
 * Validate that the target path is an absolute local path safe to reveal in the file manager.
 */
export function assertSafeLocalOpenTarget(targetPath, { platform = process.platform } = {}) {
  if (
    typeof targetPath !== 'string' ||
    !targetPath.trim() ||
    targetPath.includes('\0')
  ) {
    throw makeHttpError(400, 'Invalid local file path');
  }
  const isAbs = platform === 'win32' ? win32.isAbsolute(targetPath) : posix.isAbsolute(targetPath);
  if (!isAbs) {
    throw makeHttpError(400, 'Invalid local file path');
  }
  return targetPath;
}

/**
 * Build the OS-specific command and environment to reveal a file in the system file manager.
 */
export function buildLocalOpenCommand(targetPath, { platform = process.platform, env = process.env } = {}) {
  assertSafeLocalOpenTarget(targetPath, { platform });

  if (platform === 'win32') {
    const sysPs = win32.join(
      env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    const command =
      platform === process.platform && !existsSync(sysPs) ? 'powershell.exe' : sysPs;
    return {
      command,
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_REVEAL_ENCODED],
      env: {
        ...env,
        SIDECAR_OPEN_TARGET: targetPath,
        SIDECAR_OPEN_WORKDIR: win32.dirname(targetPath),
      },
      detached: false,
      waitMode: 'exit',
    };
  }

  if (platform === 'darwin') {
    const command = platform === process.platform && !existsSync('/usr/bin/open') ? 'open' : '/usr/bin/open';
    return {
      command,
      args: ['-R', targetPath],
      env: { ...env },
      detached: false,
      waitMode: 'exit',
    };
  }

  return {
    command: 'xdg-open',
    args: [posix.dirname(targetPath)],
    env: { ...env },
    detached: true,
    waitMode: 'grace',
  };
}

export function appendBounded(current, chunk, maxBytes = MAX_STDIO_BYTES) {
  const curBytes = Buffer.byteLength(current, 'utf8');
  if (curBytes >= maxBytes) return current;
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  const next = current + text;
  const buf = Buffer.from(next, 'utf8');
  if (buf.length <= maxBytes) return next;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  if (end > 0) {
    const lead = buf[end];
    const seqLen = lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : 4;
    if (end + seqLen > maxBytes) {
      // Incomplete trailing multi-byte sequence if we included buf[end]
    }
  }
  // Safe: slice up to end; if buf[end - 1] was part of an incomplete char starting at `end`,
  // wait: backing off while (buf[end] & 0xc0) === 0x80 leaves `end` pointing to the lead byte
  // of the char that straddled maxBytes, so buf.subarray(0, end) excludes that incomplete char cleanly!
  // Also handle ASCII / complete char right at maxBytes: if buf[maxBytes] is not a continuation byte,
  // end === maxBytes, so buf.subarray(0, maxBytes) is exact!
  return buf.subarray(0, end).toString('utf8');
}

/**
 * Reveal a validated file path in the local OS file manager without shell interpolation.
 */
export function revealFileInFolder(
  targetPath,
  {
    platform = process.platform,
    env = process.env,
    timeoutMs = 10000,
    graceMs = 800,
    spawnFn = spawn,
  } = {}
) {
  const plan = buildLocalOpenCommand(targetPath, { platform, env });

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timeoutTimer = null;
    let graceTimer = null;
    let drainTimer = null;
    let stdout = '';
    let stderr = '';
    let child = null;

    const cleanup = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (drainTimer) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      try {
        if (child?.stdout && !child.stdout.destroyed) child.stdout.destroy();
      } catch {}
      try {
        if (child?.stderr && !child.stderr.destroyed) child.stderr.destroy();
      } catch {}
    };

    const resolveOnce = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(value);
    };

    const rejectOnce = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    };

    try {
      child = spawnFn(plan.command, plan.args, {
        env: plan.env,
        windowsHide: true,
        detached: plan.detached,
        stdio: plan.waitMode === 'grace' ? ['ignore', 'ignore', 'pipe'] : ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      rejectOnce(
        err?.code === 'ENOENT'
          ? new Error(`未找到系统打开程序 (${plan.command})`)
          : err
      );
      return;
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout = appendBounded(stdout, chunk);
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderr = appendBounded(stderr, chunk);
      });
    }

    timeoutTimer = setTimeout(() => {
      try {
        child?.kill?.();
      } catch {}
      rejectOnce(new Error('打开所在目录超时'));
    }, timeoutMs);

    child.on('error', (err) => {
      rejectOnce(
        err?.code === 'ENOENT'
          ? new Error(`未找到系统打开程序 (${plan.command})`)
          : err
      );
    });

    if (plan.waitMode === 'grace') {
      graceTimer = setTimeout(() => {
        try {
          child?.unref?.();
        } catch {}
        resolveOnce({ launched: true, mode: 'reveal' });
      }, graceMs);
    }

    child.on('exit', (code, signal) => {
      const finishOnExit = () => {
        if (code === 0) {
          resolveOnce({
            launched: true,
            mode: 'reveal',
          });
        } else {
          const msg = stderr.trim();
          rejectOnce(new Error(msg || `资源管理器打开失败 (code=${code ?? signal})`));
        }
      };

      const stdoutOpen = Boolean(child.stdout && !child.stdout.readableEnded && !child.stdout.destroyed);
      const stderrOpen = Boolean(child.stderr && !child.stderr.readableEnded && !child.stderr.destroyed);
      if (!stdoutOpen && !stderrOpen) {
        finishOnExit();
        return;
      }
      // Briefly drain buffered pipe data after process exit, then destroy any inherited FDs.
      drainTimer = setTimeout(finishOnExit, 30);
    });
  });
}
