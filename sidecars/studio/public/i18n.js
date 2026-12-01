(function (global) {
  'use strict';

  const STORAGE_KEY = 'ws-studio-language';
  const VALID_PREFS = Object.freeze(['auto', 'zh-CN', 'en']);
  const dictionaries = Object.create(null);
  const domAttributes = {
    'data-i18n': null,
    'data-i18n-title': 'title',
    'data-i18n-placeholder': 'placeholder',
    'data-i18n-aria-label': 'aria-label',
  };
  const selector = Object.keys(domAttributes).map((attr) => `[${attr}]`).join(',');

  function getPreference() {
    try {
      const pref = global.localStorage.getItem(STORAGE_KEY);
      if (VALID_PREFS.includes(pref)) return pref;
    } catch {}
    return 'auto';
  }

  function resolveLocale(pref) {
    if (pref === 'zh-CN' || pref === 'en') return pref;
    const { language, languages } = global.navigator || {};
    const systemLocale = language || (Array.isArray(languages) && languages[0]) || '';
    return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  }

  const activeLocale = resolveLocale(getPreference());

  function getLocale() {
    return activeLocale;
  }

  function setPreference(pref) {
    if (!VALID_PREFS.includes(pref)) return { ok: false, changed: false };
    if (pref === getPreference()) return { ok: true, changed: false };
    try {
      global.localStorage.setItem(STORAGE_KEY, pref);
      return { ok: true, changed: true };
    } catch {
      return { ok: false, changed: false };
    }
  }

  function register(locale, dict) {
    dictionaries[locale] ||= Object.create(null);
    Object.assign(dictionaries[locale], dict);
  }

  function t(key, params = {}) {
    const message = dictionaries[getLocale()]?.[key]
      ?? dictionaries['zh-CN']?.[key]
      ?? dictionaries.en?.[key]
      ?? key;
    return message.replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? ''));
  }

  function applyDom(root = global.document) {
    const translate = (el) => {
      for (const [marker, attr] of Object.entries(domAttributes)) {
        const key = el.getAttribute(marker);
        if (key === null) continue;
        if (attr) el.setAttribute(attr, t(key));
        else el.textContent = t(key);
      }
    };
    if (root.matches?.(selector)) translate(root);
    root.querySelectorAll(selector).forEach(translate);
  }

  global.WSI18n = { STORAGE_KEY, VALID_PREFS, getPreference, resolveLocale, getLocale, setPreference, register, t, applyDom };
  global.t = t;
})(window);
