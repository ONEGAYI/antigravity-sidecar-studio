(function (global) {
  'use strict';

  const { escapeHtml, readEditableDomText } = global.WSShared;
  const engines = new WeakMap();
  const mathRawMap = new WeakMap();
  const closingDelimiters = new Map([
    ['$', '$'],
    ['$$', '$$'],
    ['\\(', '\\)'],
    ['\\[', '\\]'],
  ]);
  const mathSelector = '[data-ws-math]';

  function isEscaped(src, index) {
    let start = index;
    while (start > 0 && src[start - 1] === '\\') start -= 1;
    return (index - start) % 2 === 1;
  }

  function findClosingDelimiter(src, opening, start) {
    const closing = closingDelimiters.get(opening);
    let index = src.indexOf(closing, start);
    while (index !== -1 && isEscaped(src, index)) {
      index = src.indexOf(closing, index + 1);
    }
    return index;
  }

  function mathBlock(src) {
    const match = /^ {0,3}(\$\$(?!\$)|\\\[)/.exec(src);
    if (!match) return;
    const [prefix, delimiter] = match;
    const close = findClosingDelimiter(src, delimiter, prefix.length);
    if (close === -1 || !src.slice(prefix.length, close).trim()) return;
    const end = close + delimiter.length;
    const trailing = /^[ \t]*(?:\n|$)/.exec(src.slice(end));
    if (!trailing) return;
    return {
      type: 'mathBlock',
      raw: src.slice(0, end + trailing[0].length),
      text: src.slice(prefix.length - delimiter.length, end),
      delimiter,
    };
  }

  function mathInline(src, tokens) {
    const delimiter = /^(\\\(|\$\$(?!\$)|\$(?!\$|\s))/.exec(src)?.[0];
    if (!delimiter) return;
    if (delimiter[0] === '$') {
      const previous = tokens.at(-1)?.raw;
      if (previous?.endsWith('$') && !isEscaped(previous, previous.length - 1)) return;
    }
    const close = findClosingDelimiter(src, delimiter, delimiter.length);
    if (close === -1) return;
    const body = src.slice(delimiter.length, close);
    const end = close + delimiter.length;
    if (!body.trim() || (delimiter[0] === '$' && src[end] === '$')) return;
    if (delimiter === '$') {
      if (/\n|\s$/.test(body) || /[0-9]/.test(src[end] || '')) return;
    } else if (/\n[ \t]*\n/.test(body)) {
      return;
    }
    // Leave Markdown code spans to Marked when they start before the closing delimiter.
    for (const match of body.matchAll(/`+/g)) {
      const offset = delimiter.length + match.index;
      if (!isEscaped(src, offset) && this.lexer.tokenizer.codespan(src.slice(offset))) return;
    }
    const raw = src.slice(0, end);
    return { type: 'mathInline', raw, text: raw, delimiter };
  }

  function renderPlaceholder({ text, delimiter }, kind) {
    const tag = kind === 'block' ? 'div' : 'span';
    return '<' + tag + ' class="ws-md-math ws-md-math-' + kind + '" data-ws-math="' + kind
      + '" data-ws-math-delim="' + delimiter + '">' + escapeHtml(text) + '</' + tag + '>';
  }

  function getMarkdownEngine(markedLib = global.marked) {
    if (typeof markedLib?.Marked !== 'function') return markedLib;
    if (engines.has(markedLib)) return engines.get(markedLib);
    const engine = new markedLib.Marked();
    engine.use({
      extensions: [
        {
          name: 'mathBlock',
          level: 'block',
          start(src) {
            // Marked omits the first character. Only look for paragraph interruptions
            // before the next blank line; a candidate's math body can extend past it.
            const paragraphEnd = /\n[ \t]*\n/.exec(src)?.index ?? src.length;
            for (const match of src.slice(0, paragraphEnd).matchAll(/\n(?= {0,3}(?:\$\$(?!\$)|\\\[))/g)) {
              const start = match.index + 1;
              if (mathBlock(src.slice(start))) return start;
            }
          },
          tokenizer: mathBlock,
          renderer: (token) => renderPlaceholder(token, 'block') + '\n',
        },
        {
          name: 'mathInline',
          level: 'inline',
          start: (src) => src.search(/\$|\\\(/),
          tokenizer: mathInline,
          renderer: (token) => renderPlaceholder(token, 'inline'),
        },
      ],
    });
    engines.set(markedLib, engine);
    return engine;
  }

  function renderMathInFragment(root, katexLib = global.katex) {
    for (const el of root.querySelectorAll(mathSelector)) {
      const raw = el.textContent;
      const opening = el.dataset.wsMathDelim;
      const closing = closingDelimiters.get(opening);
      if (!closing || !raw.startsWith(opening) || !raw.endsWith(closing)) continue;
      const tex = raw.slice(opening.length, -closing.length);
      mathRawMap.set(el, raw);
      el.dataset.wsMathRaw = raw;
      if (typeof katexLib?.render === 'function') {
        try {
          katexLib.render(tex, el, {
            displayMode: el.dataset.wsMath === 'block',
            throwOnError: false,
            trust: false,
            strict: 'ignore',
            maxSize: 10,
            maxExpand: 1000,
            errorColor: 'var(--ws-danger, #ef4444)',
          });
          continue;
        } catch {
          el.textContent = raw;
        }
      }
      el.classList.add('is-math-fallback');
    }
  }

  function extractSelectionText(selection, rootEl) {
    const plainText = () => selection.toString().trim();
    if (selection.isCollapsed || !selection.rangeCount) return plainText();

    function containingMath(node) {
      if (!rootEl.contains(node)) return null;
      for (let el = node.nodeType === 1 ? node : node.parentElement; el; el = el.parentElement) {
        if (mathRawMap.has(el)) return el;
        if (el === rootEl) break;
      }
      return null;
    }

    const range = selection.getRangeAt(0);
    const math = containingMath(range.commonAncestorContainer);
    if (math) return mathRawMap.get(math);
    const selectedMath = Array.from(rootEl.querySelectorAll(mathSelector))
      .filter((el) => mathRawMap.has(el) && range.intersectsNode(el));
    if (!selectedMath.length) return plainText();

    const expanded = range.cloneRange();
    const startMath = containingMath(expanded.startContainer);
    const endMath = containingMath(expanded.endContainer);
    if (startMath) expanded.setStartBefore(startMath);
    if (endMath) expanded.setEndAfter(endMath);

    // Use a marker absent from the copied subtree to link clones to tracked originals.
    let marker = 'data-ws-math-quote';
    const ancestor = expanded.commonAncestorContainer;
    while (ancestor.querySelector('[' + marker + ']')) marker += '-';
    let fragment;
    try {
      selectedMath.forEach((el, index) => el.setAttribute(marker, index));
      fragment = expanded.cloneContents();
    } finally {
      selectedMath.forEach((el) => el.removeAttribute(marker));
    }
    const doc = fragment.ownerDocument;
    for (const el of fragment.querySelectorAll('[' + marker + ']')) {
      const original = selectedMath[Number(el.getAttribute(marker))];
      el.replaceWith(doc.createTextNode(mathRawMap.get(original)));
    }
    const container = doc.createElement('div');
    container.appendChild(fragment);
    return readEditableDomText(container).trim();
  }

  global.WSMarkdownMath = { getMarkdownEngine, renderMathInFragment, extractSelectionText };
})(window);
