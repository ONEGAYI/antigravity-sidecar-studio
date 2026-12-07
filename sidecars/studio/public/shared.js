(function (global) {
  'use strict';

  const EXT_CATEGORY_MAP = Object.freeze({
    '.docx': 'docx',
    '.xlsx': 'xlsx',
    '.xls': 'xlsx',
    '.csv': 'xlsx',
    '.pptx': 'pptx',
    '.pdf': 'pdf',
    '.mp4': 'video',
    '.md': 'markdown',
    '.mdx': 'markdown',
    '.markdown': 'markdown',
    '.png': 'image',
    '.jpg': 'image',
    '.jpeg': 'image',
    '.webp': 'image',
    '.svg': 'image',
    '.gif': 'image',
    '.bmp': 'image',
    '.ico': 'image',
  });

  function apiFetch(url, options) {
    const f = global.sidecar && typeof global.sidecar.fetch === 'function'
      ? global.sidecar.fetch.bind(global.sidecar)
      : global.fetch.bind(global);
    return f(url, options);
  }

  async function createHttpError(resp, prefix) {
    let detail = '';
    let payload = null;
    try {
      const raw = (await resp.text()).trim();
      if (raw.startsWith('{')) {
        payload = JSON.parse(raw);
        if (typeof payload?.error === 'string' && payload.error.trim()) {
          detail = payload.error.trim();
        }
      } else if (raw && raw.length <= 300) {
        detail = raw;
      }
    } catch {}
    const err = new Error(
      detail ? `${prefix}: HTTP ${resp.status} (${detail})` : `${prefix}: HTTP ${resp.status}`
    );
    err.status = resp.status;
    if (payload?.code) err.code = payload.code;
    if (detail) err.serverError = detail;
    return err;
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function readEditableDomText(root) {
    let out = '';
    function walk(node, isBlockStart) {
      if (!node) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      const isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
      if (isBlock && !isBlockStart && out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      for (let i = 0; i < node.childNodes.length; i++) {
        walk(node.childNodes[i], false);
      }
    }
    walk(root, true);
    return out.replace(/\r\n/g, '\n');
  }

  function classifyClientExt(ext, fallback = 'other') {
    const norm = String(ext || '').trim().toLowerCase();
    return EXT_CATEGORY_MAP[norm] || fallback;
  }

  function safeDecodeSegment(seg) {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  }

  function normalizeMixedPath(inputPath) {
    const raw = String(inputPath || '').replace(/\\/g, '/');
    const winDriveMatch = /^([A-Za-z]:)(\/.*)?$/.exec(raw);
    const uncMatch = /^(\/\/[^/]+\/[^/]+)(\/.*)?$/.exec(raw);
    let prefix = '';
    let rest = raw;
    let keepLeadingSlash = false;
    if (winDriveMatch) {
      prefix = winDriveMatch[1];
      rest = winDriveMatch[2] || '';
      keepLeadingSlash = rest.startsWith('/');
    } else if (uncMatch) {
      prefix = uncMatch[1];
      rest = uncMatch[2] || '';
      keepLeadingSlash = rest.startsWith('/');
    } else if (raw.startsWith('/')) {
      keepLeadingSlash = true;
    }

    const stack = [];
    for (const seg of rest.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0 && stack[stack.length - 1] !== '..') {
          stack.pop();
        } else if (!keepLeadingSlash && !prefix) {
          stack.push('..');
        }
      } else {
        stack.push(seg);
      }
    }

    const body = stack.join('/');
    if (prefix) {
      return keepLeadingSlash ? `${prefix}/${body}` : (body ? `${prefix}/${body}` : prefix);
    }
    return keepLeadingSlash ? `/${body}` : (body || '.');
  }

  function splitAssetSuffix(raw) {
    const hashIdx = raw.indexOf('#');
    const beforeHash = hashIdx === -1 ? raw : raw.slice(0, hashIdx);
    const hash = hashIdx === -1 ? '' : raw.slice(hashIdx);
    const qIdx = beforeHash.indexOf('?');
    const base = qIdx === -1 ? beforeHash : beforeHash.slice(0, qIdx);
    const query = qIdx === -1 ? '' : beforeHash.slice(qIdx);
    return { base, query, hash };
  }

  function resolveMarkdownAssetUrl(rawSrc, ctx = {}) {
    if (!rawSrc || typeof rawSrc !== 'string') return { kind: 'invalid', url: '' };
    const trimmed = rawSrc.trim();
    if (!trimmed) return { kind: 'invalid', url: '' };
    if (/^(?:javascript|vbscript):/i.test(trimmed)) return { kind: 'blocked', url: '' };
    if (/^data:/i.test(trimmed)) {
      return { kind: 'data', url: trimmed };
    }
    if (/^blob:/i.test(trimmed) || trimmed.startsWith('/api/file/')) {
      return { kind: 'local-api', url: trimmed };
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return { kind: 'external', url: trimmed };
    }
    if (trimmed.startsWith('//')) {
      return { kind: 'external', url: `https:${trimmed}` };
    }
    if (/^(?:mailto|tel):/i.test(trimmed)) {
      return { kind: 'external', url: trimmed };
    }
    if (trimmed.startsWith('#')) {
      return { kind: 'anchor', url: trimmed };
    }

    let targetInput = trimmed;
    if (/^file:\/\//i.test(targetInput)) {
      try {
        const parsedFile = new URL(targetInput);
        const uncHost = parsedFile.hostname && parsedFile.hostname.toLowerCase() !== 'localhost'
          ? `//${parsedFile.hostname}`
          : '';
        targetInput = `${uncHost}${parsedFile.pathname}${parsedFile.search || ''}${parsedFile.hash || ''}`;
      } catch {
        return { kind: 'invalid', url: '' };
      }
    }

    const { base, hash } = splitAssetSuffix(targetInput);
    const normBase = base.replace(/\\/g, '/').replace(/^\/([A-Za-z]:\/)/, '$1');
    const decodedBase = normBase.split('/').map((seg) => safeDecodeSegment(seg)).join('/');

    const rootNorm = ctx.workspaceRoot ? normalizeMixedPath(ctx.workspaceRoot).replace(/\/+$/, '') : '';
    const mdNorm = ctx.filePath ? normalizeMixedPath(ctx.filePath) : '';
    const lastSlash = mdNorm.lastIndexOf('/');
    const mdDir = lastSlash > 0 ? mdNorm.slice(0, lastSlash) : (lastSlash === 0 ? '/' : rootNorm);

    let resolvedPath;
    if (/^[A-Za-z]:\//.test(decodedBase) || /^\/\/[^/]+\/[^/]+/.test(decodedBase)) {
      resolvedPath = normalizeMixedPath(decodedBase);
    } else if (decodedBase.startsWith('/')) {
      const isWinRoot = /^[A-Za-z]:\//.test(rootNorm);
      const underRoot = rootNorm && (
        isWinRoot
          ? decodedBase.toLowerCase().startsWith(`${rootNorm.toLowerCase()}/`) || decodedBase.toLowerCase() === rootNorm.toLowerCase()
          : decodedBase.startsWith(`${rootNorm}/`) || decodedBase === rootNorm
      );
      resolvedPath = underRoot || !rootNorm
        ? normalizeMixedPath(decodedBase)
        : normalizeMixedPath(`${rootNorm}${decodedBase}`);
    } else {
      resolvedPath = normalizeMixedPath(mdDir ? `${mdDir}/${decodedBase}` : decodedBase);
    }

    const dotIdx = resolvedPath.lastIndexOf('.');
    const slashAfter = resolvedPath.lastIndexOf('/');
    const ext = dotIdx > slashAfter ? resolvedPath.slice(dotIdx).toLowerCase() : '';
    const route = ctx.forMedia && ext === '.mp4' ? '/api/file/stream' : '/api/file/raw';
    const query = new URLSearchParams({ path: resolvedPath });
    if (ctx.conversationId) query.set('conversationId', String(ctx.conversationId));
    if (typeof ctx.workspaceGen === 'number' || typeof ctx.workspaceGen === 'string') {
      const gen = String(ctx.workspaceGen).trim();
      if (gen) query.set('workspaceGen', gen);
    }
    if (ctx.mtimeMs != null) query.set('t', String(Math.floor(Number(ctx.mtimeMs) || Date.now())));
    if (route === '/api/file/raw' && ext === '.svg') query.set('renderImg', '1');

    return {
      kind: 'local',
      url: `${route}?${query}${hash}`,
      filePath: resolvedPath,
      hash,
      ext,
    };
  }

  function rewriteSrcsetAttribute(rawSrcset, ctx = {}) {
    if (!rawSrcset || typeof rawSrcset !== 'string') return '';
    const parts = rawSrcset.split(',').map((item) => item.trim()).filter(Boolean);
    const out = [];
    for (const part of parts) {
      const m = /^(\S+)([\s\S]*)$/.exec(part);
      if (!m) continue;
      const resolved = resolveMarkdownAssetUrl(m[1], ctx);
      if (resolved.kind === 'blocked' || resolved.kind === 'invalid') continue;
      out.push(`${resolved.url}${m[2] || ''}`);
    }
    return out.join(', ');
  }

  function sanitizeInlineStyle(rawStyle) {
    const val = String(rawStyle || '').trim();
    if (!val) return '';
    if (/(?:javascript|vbscript)\s*:|expression\s*\(/i.test(val)) {
      return '';
    }
    return val;
  }

  function pathToFileUri(filePath) {
    const raw = String(filePath || '').trim();
    if (!raw) return '';
    if (/^file:\/\//i.test(raw)) return raw;
    const slash = raw.replace(/\\/g, '/');
    const prefix = slash.startsWith('//') ? 'file:' : (slash.startsWith('/') ? 'file://' : 'file:///');
    return prefix + encodeURI(slash).replace(/#/g, '%23').replace(/\?/g, '%3F');
  }

  const RICH_HTML_SANITIZE_CONFIG = Object.freeze({
    FORCE_BODY: true,
    FORBID_TAGS: ['script'],
    ADD_TAGS: ['iframe', 'style', 'form'],
    ADD_ATTR: ['target', 'rel', 'allow', 'allowfullscreen', 'frameborder', 'scrolling'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'ping'],
    ADD_DATA_URI_TAGS: ['iframe', 'a', 'video', 'audio', 'source', 'embed', 'object'],
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|file|data):|[a-z]:[\\/]|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  });

  function sanitizeRichHtml(rawHtml, purify = global.DOMPurify) {
    const html = String(rawHtml || '');
    if (typeof purify?.sanitize === 'function') {
      return purify.sanitize(html, RICH_HTML_SANITIZE_CONFIG);
    }
    if (typeof document !== 'undefined') {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      cleanSanitizedFragment(tpl.content);
      return tpl.innerHTML;
    }
    return html;
  }

  function cleanSanitizedFragment(root) {
    if (!root) return;
    for (const bad of root.querySelectorAll('script')) {
      bad.remove();
    }
    for (const el of root.querySelectorAll('*')) {
      if (!el.attributes) continue;
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'ping') {
          el.removeAttribute(attr.name);
        } else if (name === 'style') {
          const safeStyle = sanitizeInlineStyle(attr.value);
          if (!safeStyle) el.removeAttribute(attr.name);
          else if (safeStyle !== attr.value) el.setAttribute(attr.name, safeStyle);
        }
      }
    }
  }

  function hardenRenderedLinks(root, { assetCtx = null, onOpenFile = null } = {}) {
    if (!root) return;
    for (const a of root.querySelectorAll('a')) {
      const href = (a.getAttribute('href') || '').trim();
      if (!href || /^(?:javascript|vbscript):/i.test(href)) {
        a.removeAttribute('href');
        continue;
      }
      if (typeof onOpenFile === 'function' && !/^(?:https?:|mailto:|tel:|data:|#)/i.test(href)) {
        const resolvedLink = resolveMarkdownAssetUrl(href, assetCtx || {});
        if (resolvedLink?.kind === 'local' && resolvedLink.filePath) {
          a.title = resolvedLink.filePath;
          a.addEventListener('click', (e) => {
            e.preventDefault();
            onOpenFile(resolvedLink.filePath);
          });
          continue;
        }
        a.removeAttribute('href');
        continue;
      }
      if (!href.startsWith('#')) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
    }
  }

  global.WSShared = {
    EXT_CATEGORY_MAP,
    apiFetch,
    createHttpError,
    escapeHtml,
    readEditableDomText,
    classifyClientExt,
    normalizeMixedPath,
    pathToFileUri,
    resolveMarkdownAssetUrl,
    rewriteSrcsetAttribute,
    sanitizeInlineStyle,
    RICH_HTML_SANITIZE_CONFIG,
    sanitizeRichHtml,
    cleanSanitizedFragment,
    hardenRenderedLinks,
  };
})(window);
