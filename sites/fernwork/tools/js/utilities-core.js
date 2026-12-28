/** Pure helpers shared by the Utilities UI and its unit tests. */

// ClearURLs-style rules: parameters that are tracking on every site, plus per-site rules.
// Names are compared case-insensitively. A trailing * matches any suffix.
const GLOBAL_TRACKING_PARAMETERS = [
  'utm_*',
  // Click identifiers of ad networks and social sites
  'fbclid', 'gclid', 'dclid', 'msclkid', 'twclid', 'yclid', 'ttclid', 'li_fat_id', 'igshid',
  'gbraid', 'wbraid', 'gad_source', 'gad_campaignid', 'srsltid',
  // Google Analytics cross-domain linker, Marketo, Mailchimp
  '_ga', '_gl', 'mkt_tok', 'mc_cid', 'mc_eid',
  // HubSpot
  '_hsenc', '_hsmi', '__hs*', 'hsctatracking',
];

const SITE_RULES = [
  {
    // amazon.de, amazon.co.uk, smile.amazon.com, …
    host: /(^|\.)amazon\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/i,
    params: [
      'crid', 'dib', 'dib_tag', 'qid', 'sprefix', 'sr', 'pd_rd_*', 'pf_rd_*', 'psc', 'content-id',
      'ref', 'ref_', 'social_share', 'starsleft', 'skiptwisterog', '__mk_*', '_encoding', 'linkcode',
      'linkid', 'ascsubtag', 'creativeasin', 'smid', 'spia', 'th', 'keywords', 'sbo', 'cv_ct_*',
      'aaxitk', 'hsa_cr_id', 'sb-ci-*', 'rnid', 'dchild', 'camp', 'creative',
    ],
    amazon: true,
  },
  {
    host: /(^|\.)google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/i,
    params: [
      'ved', 'ei', 'sca_esv', 'sca_upv', 'sxsrf', 'gs_lp', 'gs_lcp', 'gs_lcrp', 'gs_ssp', 'gs_l', 'uact',
      'sclient', 'oq', 'aqs', 'sourceid', 'rlz', 'iflsig', 'biw', 'bih', 'dpr', 'usg', 'opi',
    ],
  },
  { host: /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i, params: ['si', 'pp', 'feature'] },
  { host: /(^|\.)spotify\.(com|link)$/i, params: ['si', 'nd', 'dl_branch'] },
  { host: /(^|\.)instagram\.com$/i, params: ['igsh', 'igshid'] },
  {
    host: /(^|\.)tiktok\.com$/i,
    params: [
      '_t', '_r', 'is_from_webapp', 'sender_device', 'is_copy_url', 'web_id', 'share_app_id',
      'share_link_id', 'share_item_id', 'u_code', 'preview_pb', 'tt_from', 'sec_user_id', 'user_id',
      'social_share_type', 'sender_web_id', 'checksum', 'timestamp', 'refer', 'enter_from',
    ],
  },
  { host: /(^|\.)(x|twitter)\.com$/i, params: ['s', 't', 'ref_src', 'ref_url'] },
  { host: /(^|\.)linkedin\.com$/i, params: ['trk', 'trkinfo', 'rcm', 'lipi', 'trackingid', 'refid', 'midtoken', 'midsig'] },
  { host: /(^|\.)facebook\.com$/i, params: ['mibextid', 'rdid', '__tn__', '__cft__*', '__xts__*', 'hc_ref', 'fref', 'ref'] },
];

// Redirect wrappers whose target is part of the link itself, so they can be unwrapped offline.
const REDIRECTORS = [
  { host: /(^|\.)google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/i, path: /^\/url$/, params: ['url', 'q'] },
  { host: /^(l|lm|m|www)\.facebook\.com$/i, path: /^\/l\.php$/, params: ['u'] },
  { host: /^l\.instagram\.com$/i, path: /^\/$/, params: ['u'] },
  { host: /^out\.reddit\.com$/i, path: /.*/, params: ['url'] },
  { host: /^(www\.)?youtube\.com$/i, path: /^\/redirect$/, params: ['q'] },
];

function matchesRule(name, rule) {
  return rule.endsWith('*') ? name.startsWith(rule.slice(0, -1)) : name === rule;
}

function siteRulesFor(host) {
  return SITE_RULES.filter((rule) => rule.host.test(host || ''));
}

/** True when the parameter is tracking, globally or (with a host) on that site. */
export function isTrackingParameter(name, host = '') {
  const normalized = String(name || '').toLowerCase();
  if (GLOBAL_TRACKING_PARAMETERS.some((rule) => matchesRule(normalized, rule))) return true;
  return siteRulesFor(host).some((site) => site.params.some((rule) => matchesRule(normalized, rule)));
}

function parseWebUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Enter a complete, valid URL including https:// or http://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  return url;
}

function redirectTarget(url) {
  const redirector = REDIRECTORS.find((item) => item.host.test(url.hostname) && item.path.test(url.pathname));
  if (!redirector) return null;
  for (const name of redirector.params) {
    const target = url.searchParams.get(name);
    if (target && /^https?:\/\//i.test(target)) {
      try {
        return new URL(target);
      } catch { /* not a usable URL: keep the wrapper */ }
    }
  }
  return null;
}

function cleanOneUrl(input, { removeFragment }) {
  let url = parseWebUrl(input);
  const removed = [];

  for (let depth = 0; depth < 5; depth++) {
    const target = redirectTarget(url);
    if (!target) break;
    removed.push({ name: `redirect via ${url.hostname}`, value: url.href });
    url = target;
  }

  const sites = siteRulesFor(url.hostname);
  if (sites.some((site) => site.amazon)) {
    // Path segment /ref=sr_1_3 (and ref=… at the end of the path)
    url.pathname = url.pathname.replace(/\/ref=([^/]*)/gi, (segment, value) => {
      removed.push({ name: 'ref (path)', value });
      return '';
    }) || '/';
    // Canonical product link: /Some-Title/dp/ASIN or /gp/product/ASIN -> /dp/ASIN
    const product = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?]|$)/i.exec(url.pathname);
    if (product) url.pathname = `/dp/${product[1].toUpperCase()}`;
  }

  // Filter the raw name=value pairs: URLSearchParams would re-encode every kept one (%20 → +, ~ → %7E).
  const decodePart = (part) => { try { return decodeURIComponent(part.replace(/\+/g, ' ')); } catch { return part; } };
  if (url.search.length > 1) {
    const kept = url.search.slice(1).split('&').filter((pair) => {
      if (!pair) return false;
      const [rawName, ...rawValue] = pair.split('=');
      const name = decodePart(rawName);
      if (!isTrackingParameter(name, url.hostname)) return true;
      removed.push({ name, value: decodePart(rawValue.join('=')) });
      return false;
    });
    url.search = kept.length ? `?${kept.join('&')}` : '';
  }
  if (removeFragment && url.hash) {
    removed.push({ name: '#fragment', value: url.hash.slice(1) });
    url.hash = '';
  }
  return { url, removed };
}

function urlParts(url) {
  return {
    protocol: url.protocol,
    host: url.host,
    pathname: url.pathname,
    query: url.search || '(none)',
    fragment: url.hash || '(none)',
  };
}

// http(s) links inside free text; trailing sentence punctuation is not part of the link.
const LINK_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;

function trimLinkPunctuation(link) {
  let end = link.length;
  while (end > 0 && /[.,;:!?'")\]}>]/.test(link[end - 1])) {
    const char = link[end - 1];
    const opener = { ')': '(', ']': '[', '}': '{' }[char];
    if (opener && link.slice(0, end).split(opener).length > link.slice(0, end).split(char).length - 1) break;
    end--;
  }
  return link.slice(0, end);
}

/**
 * Remove tracking from one URL, or from every http(s) link in a text with several links,
 * leaving the rest of the text untouched.
 */
export function cleanTrackingUrl(value, { removeFragment = false } = {}) {
  const input = String(value || '').trim();
  if (!input) throw new Error('Enter a URL first.');

  // A text with several links (or prose around a link) is cleaned link by link; a single
  // pasted URL is parsed as a whole, as browsers do.
  const linkCount = (input.match(/https?:\/\//gi) || []).length;
  const isText = linkCount > 1 || (/\s/.test(input) && !/^https?:\/\//i.test(input));
  if (!isText) {
    const { url, removed } = cleanOneUrl(input, { removeFragment });
    return { cleaned: url.href, removed, parts: urlParts(url) };
  }

  const removed = [];
  let links = 0;
  let lastUrl = null;
  const cleaned = input.replace(LINK_PATTERN, (match) => {
    const link = trimLinkPunctuation(match);
    try {
      const result = cleanOneUrl(link, { removeFragment });
      links++;
      lastUrl = result.url;
      removed.push(...result.removed);
      return result.url.href + match.slice(link.length);
    } catch {
      return match;
    }
  });
  if (!links) throw new Error('Enter a complete, valid URL including https:// or http://.');
  return {
    cleaned,
    removed,
    parts: links === 1 ? urlParts(lastUrl) : { links: String(links) },
  };
}

function hexRgb(value) {
  const match = /^#?([\da-f]{6})$/i.exec(String(value || ''));
  if (!match) throw new Error('Expected a six-digit hex color.');
  return [0, 2, 4].map((offset) => Number.parseInt(match[1].slice(offset, offset + 2), 16));
}

export function colorContrastRatio(first, second) {
  const luminance = (hex) => {
    const linear = hexRgb(hex).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function isoWeekFromParts(year, month, day) {
  const date = new Date(Date.UTC(0, month - 1, day));
  date.setUTCFullYear(year);
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const weekYear = date.getUTCFullYear();
  const yearStart = new Date(Date.UTC(0, 0, 1));
  yearStart.setUTCFullYear(weekYear);
  const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${weekYear}-W${String(week).padStart(2, '0')}`;
}

export function dayOfYearFromParts(year, month, day) {
  const current = new Date(Date.UTC(0, month - 1, day));
  current.setUTCFullYear(year);
  const start = new Date(0);
  start.setUTCFullYear(year, 0, 1);
  start.setUTCHours(0, 0, 0, 0);
  return Math.round((current - start) / 86400000) + 1;
}

const zonedFormatters = new Map();
function zonedFormatter(timeZone) {
  if (!zonedFormatters.has(timeZone)) {
    zonedFormatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }));
  }
  return zonedFormatters.get(timeZone);
}

export function zonedDateParts(date, timeZone) {
  const parts = Object.fromEntries(
    zonedFormatter(timeZone).formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year, month: parts.month, day: parts.day,
    hour: parts.hour, minute: parts.minute, second: parts.second,
  };
}

export function formatZonedDateTime(date, timeZone) {
  const p = zonedDateParts(date, timeZone);
  const pad = (value) => String(value).padStart(2, '0');
  return `${String(p.year).padStart(4, '0')}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

function utcFromParts(parts) {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, 0);
  return date.getTime();
}

function parseLocalDateTime(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || ''));
  if (!match) throw new Error('Enter a complete local date and time.');
  const parts = {
    year: +match[1], month: +match[2], day: +match[3],
    hour: +match[4], minute: +match[5], second: +(match[6] || 0),
  };
  const timestamp = utcFromParts(parts);
  const check = new Date(timestamp);
  if (check.getUTCFullYear() !== parts.year || check.getUTCMonth() + 1 !== parts.month ||
      check.getUTCDate() !== parts.day || check.getUTCHours() !== parts.hour ||
      check.getUTCMinutes() !== parts.minute || check.getUTCSeconds() !== parts.second) {
    throw new Error('Enter a valid calendar date and time.');
  }
  return { parts, timestamp };
}

function timeZoneOffsetMs(timestamp, timeZone) {
  const rounded = Math.floor(timestamp / 1000) * 1000;
  return utcFromParts(zonedDateParts(new Date(rounded), timeZone)) - rounded;
}

export function zonedDateTimeCandidates(value, timeZone) {
  const { parts, timestamp: wallClock } = parseLocalDateTime(value);
  const offsets = new Set();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    offsets.add(timeZoneOffsetMs(wallClock + hours * 3600000, timeZone));
  }
  const expected = JSON.stringify(parts);
  return [...offsets]
    .map((offset) => new Date(wallClock - offset))
    .filter((candidate) => JSON.stringify(zonedDateParts(candidate, timeZone)) === expected)
    .sort((a, b) => a - b);
}

function escapeDelimited(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
}

function required(value, label) {
  const normalized = String(value || '').trim();
  if (!normalized) throw new Error(`${label} is required.`);
  return normalized;
}

function compactLocalDateTime(value, label) {
  const normalized = required(value, label);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(normalized);
  if (!match) throw new Error(`${label} must include a valid date and time.`);
  return `${match[1]}${match[2]}${match[3]}T${match[4]}${match[5]}${match[6] || '00'}`;
}

export function buildQrPayload(type, values = {}) {
  if (type === 'raw') return String(values.text || '');
  if (type === 'url') {
    const raw = required(values.url, 'URL');
    let url;
    try { url = new URL(raw); } catch { throw new Error('Enter a complete, valid URL.'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('URL must use http:// or https://.');
    return url.href;
  }
  if (type === 'wifi') {
    const security = ['WPA', 'WEP', 'nopass'].includes(values.security) ? values.security : 'WPA';
    const escapeWifi = (value) => String(value || '').replace(/([\\;,":])/g, '\\$1');
    const password = security === 'nopass' ? '' : required(values.password, 'Wi-Fi password');
    return `WIFI:T:${security};S:${escapeWifi(required(values.ssid, 'Network name'))};P:${escapeWifi(password)};H:${values.hidden ? 'true' : 'false'};;`;
  }
  if (type === 'vcard') {
    const given = String(values.given || '').trim();
    const family = String(values.family || '').trim();
    const fullName = required([given, family].filter(Boolean).join(' '), 'Name');
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${escapeDelimited(family)};${escapeDelimited(given)};;;`, `FN:${escapeDelimited(fullName)}`];
    if (values.organization) lines.push(`ORG:${escapeDelimited(values.organization)}`);
    if (values.phone) lines.push(`TEL;TYPE=CELL:${escapeDelimited(values.phone)}`);
    if (values.email) lines.push(`EMAIL:${escapeDelimited(values.email)}`);
    if (values.url) lines.push(`URL:${escapeDelimited(values.url)}`);
    lines.push('END:VCARD');
    return lines.join('\r\n');
  }
  if (type === 'email') {
    const address = required(values.email, 'Email address');
    const params = new URLSearchParams();
    if (values.subject) params.set('subject', values.subject);
    if (values.body) params.set('body', values.body);
    return `mailto:${address}${params.size ? `?${params}` : ''}`;
  }
  if (type === 'sms') {
    const phone = required(values.phone, 'Phone number');
    const params = new URLSearchParams();
    if (values.message) params.set('body', values.message);
    return `sms:${phone}${params.size ? `?${params}` : ''}`;
  }
  if (type === 'event') {
    const start = compactLocalDateTime(values.start, 'Start');
    const end = compactLocalDateTime(values.end, 'End');
    if (end <= start) throw new Error('End must be after start.');
    const lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT',
      `DTSTART:${start}`, `DTEND:${end}`,
      `SUMMARY:${escapeDelimited(required(values.title, 'Event title'))}`,
    ];
    if (values.location) lines.push(`LOCATION:${escapeDelimited(values.location)}`);
    if (values.description) lines.push(`DESCRIPTION:${escapeDelimited(values.description)}`);
    lines.push('END:VEVENT', 'END:VCALENDAR');
    return lines.join('\r\n');
  }
  throw new Error('Unsupported QR content type.');
}

export function parseHexColor(value) {
  const match = /^#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(String(value || '').trim());
  if (!match) return null;
  let hex = match[1];
  if (hex.length <= 4) hex = [...hex].map((digit) => digit + digit).join('');
  if (hex.length === 6) hex += 'ff';
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
    a: Number.parseInt(hex.slice(6, 8), 16) / 255,
  };
}

export function formatHexColor({ r, g, b, a = 1 }) {
  const byte = (value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  const alpha = Math.max(0, Math.min(1, Number(a)));
  return `#${byte(r)}${byte(g)}${byte(b)}${alpha < 1 ? byte(alpha * 255) : ''}`;
}
