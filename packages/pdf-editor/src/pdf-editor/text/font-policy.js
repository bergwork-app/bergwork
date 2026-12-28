// @ts-check

export const TextScriptClass = Object.freeze({
  LATIN: 'latin',
  RTL: 'rtl',
  COMPLEX: 'complex',
  CJK: 'cjk',
  MIXED: 'mixed',
  NEUTRAL: 'neutral',
});

const RTL_RE = /[\u0590-\u08ff\u200f\ufb1d-\ufefc]/u;
const COMPLEX_RE = /[\u0600-\u08ff\u0900-\u0dff\u0f00-\u109f\u1780-\u17ff\ufb1d-\ufefc]/u;
const CJK_RE = /[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff]/u;
const LATIN_RE = /[A-Za-z\u00c0-\u024f]/u;

export function classifyTextScript(text) {
  const value = String(text || '');
  const classes = new Set();
  if (LATIN_RE.test(value)) classes.add(TextScriptClass.LATIN);
  if (CJK_RE.test(value)) classes.add(TextScriptClass.CJK);
  if (COMPLEX_RE.test(value)) classes.add(TextScriptClass.COMPLEX);
  else if (RTL_RE.test(value)) classes.add(TextScriptClass.RTL);
  if (!classes.size) return TextScriptClass.NEUTRAL;
  if (classes.size > 1) return TextScriptClass.MIXED;
  return [...classes][0];
}

export function resolveTextCommitPolicy({
  text,
  sourceFontAvailable = false,
  exactFontAvailable = false,
  shapingAvailable = false,
  strictFontFidelity = false,
} = {}) {
  const script = classifyTextScript(text);
  const requiresShaping = [
    TextScriptClass.RTL,
    TextScriptClass.COMPLEX,
    TextScriptClass.CJK,
    TextScriptClass.MIXED,
  ].includes(script);
  if (requiresShaping && !shapingAvailable) {
    return Object.freeze({
      allowed: false,
      script,
      requiresShaping,
      fontPolicy: 'blocked-missing-shaper',
      warning: 'This script requires deterministic shaping and Bidi support before PDF commit.',
    });
  }
  if (sourceFontAvailable) {
    return Object.freeze({
      allowed: true,
      script,
      requiresShaping,
      fontPolicy: 'source-font-reuse',
      warning: '',
    });
  }
  if (exactFontAvailable) {
    return Object.freeze({
      allowed: true,
      script,
      requiresShaping,
      fontPolicy: 'exact-font-embed',
      warning: '',
    });
  }
  if (strictFontFidelity) {
    return Object.freeze({
      allowed: false,
      script,
      requiresShaping,
      fontPolicy: 'blocked-font-substitution',
      warning: 'No exact embeddable font is available; silent substitution is disabled.',
    });
  }
  return Object.freeze({
    allowed: true,
    script,
    requiresShaping,
    fontPolicy: 'metric-fallback-warning',
    warning: 'An exact font is unavailable. The exported PDF may use a metric fallback.',
  });
}
