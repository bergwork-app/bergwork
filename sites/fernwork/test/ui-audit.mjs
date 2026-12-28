import './support/not-a-test.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const baseURL = process.env.UI_AUDIT_BASE_URL || 'http://127.0.0.1:8765';
const outputPath = new URL('../test-results/ui-audit.json', import.meta.url);

const tools = {
  converters: ['image', 'video', 'audio', 'data', 'documents'],
  'pdf-tools': ['organize', 'pages', 'edit', 'redact', 'forms', 'sign', 'security', 'optimize', 'ocr', 'compare', 'batch', 'metadata'],
  viewers: ['markdown', 'svg', 'table', 'dxf', 'shape', 'ifc', 'stl', 'database'],
  canvas: ['draw', 'mindmap', 'mermaid'],
  crypto: ['hash', 'encode', 'password', 'uuid', 'jwt'],
  'unit-converter': ['length', 'area', 'volume', 'weight', 'temperature', 'speed', 'time', 'pressure', 'energy', 'power', 'data', 'angle', 'slope', 'frequency', 'fuel'],
  calculator: ['calculate', 'graph'],
  'text-tools': ['json', 'diff', 'regex', 'wordcount', 'case', 'ascii-banner', 'image-ascii'],
  utilities: ['qr-generate', 'qr-scan', 'url-shortener', 'timestamp', 'color'],
};

const routes = [
  '/',
  '/legal/imprint',
  '/legal/privacy',
  '/legal/tos',
  '/de/legal/imprint',
  '/de/legal/privacy',
  '/de/legal/tos',
  '/tools/image-tools',
  ...Object.entries(tools).flatMap(([page, tabs]) => (
    tabs.map((tab) => `/tools/${page}#${tab}`)
  )),
];

const viewports = [
  { name: 'desktop', width: 1440, height: 900, hasTouch: false, isMobile: false },
  { name: 'tablet-touch', width: 820, height: 1180, hasTouch: true, isMobile: true },
  { name: 'mobile', width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: 'compact-mobile', width: 320, height: 568, hasTouch: true, isMobile: true },
];

async function ensureServer() {
  try {
    const response = await fetch(baseURL);
    if (response.ok) return null;
  } catch {
    // Start a local static server below.
  }

  const url = new URL(baseURL);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.protocol !== 'http:') {
    throw new Error(`UI audit server is unreachable: ${baseURL}`);
  }

  const server = spawn('python3', ['serve.py', url.port || '80'], {
    cwd: new URL('../', import.meta.url),
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      const response = await fetch(baseURL);
      if (response.ok) return server;
    } catch {
      // Keep waiting for the child server.
    }
  }
  server.kill();
  throw new Error(`Could not start UI audit server at ${baseURL}`);
}

function shortError(error) {
  return String(error?.message || error).replace(/\s+/g, ' ').slice(0, 240);
}

async function scanPage(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (element.closest('.oo-pdf-drawer:not(.is-open), .oo-pdf-inspector:not(.is-open), .oo-img-drawer:not(.open), .oo-img-layer-drawer:not(.open), .oo-mobile-menu:not(.open)')) {
        return false;
      }
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity) !== 0
        && rect.width > 0
        && rect.height > 0;
    };
    const clippedByScrollableAncestor = (element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent.matches('.header-tabs, .tab-bar, .oo-ribbon-tabs, .oo-ribbon-panels, .oo-toolbar, .table-wrapper, .oo-sheet-wrap')) {
          return true;
        }
        const style = getComputedStyle(parent);
        const scrollsX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
        if (scrollsX && parent.scrollWidth > parent.clientWidth + 1) return true;
      }
      return false;
    };
    const identify = (element) => {
      const id = element.id ? `#${element.id}` : '';
      const cls = typeof element.className === 'string'
        ? element.className.trim().split(/\s+/).slice(0, 3).map((part) => `.${part}`).join('')
        : '';
      return `${element.tagName.toLowerCase()}${id}${cls}`;
    };
    const text = (element) => (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);

    const root = document.documentElement;
    const controls = [...document.querySelectorAll(
      'button, a, input, select, textarea, [role="tab"], [contenteditable="true"]',
    )].filter(visible);
    const escapingControls = controls
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        const escapes = rect.left < -2 || rect.right > innerWidth + 2;
        return escapes && !clippedByScrollableAncestor(element);
      })
      .slice(0, 20)
      .map((element) => ({ selector: identify(element), text: text(element) }));

    const textNodes = [...document.querySelectorAll(
      'button, a, label, h1, h2, h3, h4, p, legend, th, td, .badge, .sidebar-item, .tab-button',
    )].filter(visible);
    const textOverflows = textNodes
      .filter((element) => {
        if (!text(element) || element.closest('.sr-only, .visually-hidden') || element.matches('.oo-rb-color')) return false;
        const style = getComputedStyle(element);
        const scrolls = /(auto|scroll)/.test(`${style.overflowX} ${style.overflowY}`);
        const clipsDeliberately = style.textOverflow === 'ellipsis';
        return !scrolls
          && !clipsDeliberately
          && (element.scrollWidth > element.clientWidth + 2 || element.scrollHeight > element.clientHeight + 2);
      })
      .slice(0, 20)
      .map((element) => ({
        selector: identify(element),
        text: text(element),
        client: [element.clientWidth, element.clientHeight],
        scroll: [element.scrollWidth, element.scrollHeight],
      }));

    const smallTouchTargets = controls
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width < 32 || rect.height < 32;
      })
      .slice(0, 30)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          selector: identify(element),
          text: text(element),
          size: [Math.round(rect.width), Math.round(rect.height)],
        };
      });

    return {
      rootHorizontalOverflow: Math.max(0, root.scrollWidth - root.clientWidth),
      activePanelVisible: (() => {
        if (!location.pathname.startsWith('/tools/')) return true;
        if (location.pathname.endsWith('/pdf-tools')) return Boolean(document.querySelector('.oo-pdf-shell'));
        if (location.pathname.endsWith('/image-tools')) return Boolean(document.querySelector('.oo-img-workbench'));
        return Boolean(document.querySelector('.tab-content.active'));
      })(),
      escapingControls,
      textOverflows,
      smallTouchTargets,
    };
  });
}

async function dismissConsent(page) {
  const consent = page.locator('#oo-consent-ok');
  if (await consent.count()) await consent.click({ force: true });
}

async function auditViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
  });
  const page = await context.newPage();
  const results = [];

  for (const route of routes) {
    const pageErrors = [];
    const onPageError = (error) => pageErrors.push(shortError(error));
    page.on('pageerror', onPageError);
    let navigationError = null;
    try {
      await page.goto(`${baseURL}${route}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForTimeout(180);
      if (route === '/tools/canvas#draw') {
        await page.locator('#draw-host .excalidraw').waitFor({ state: 'visible', timeout: 15_000 });
      }
    } catch (error) {
      navigationError = shortError(error);
    }
    const metrics = navigationError ? null : await scanPage(page);
    results.push({ route, navigationError, pageErrors, metrics });
    page.off('pageerror', onPageError);
  }

  await context.close();
  return { viewport, results };
}

async function dispatchTouch(client, type, points) {
  await client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point, index) => ({
      id: index + 1,
      x: Math.round(point.x),
      y: Math.round(point.y),
      radiusX: 5,
      radiusY: 5,
      force: 1,
    })),
  });
}

async function dragTouch(client, start, end, steps = 6) {
  await dispatchTouch(client, 'touchStart', [start]);
  for (let step = 1; step <= steps; step += 1) {
    await dispatchTouch(client, 'touchMove', [{
      x: start.x + ((end.x - start.x) * step) / steps,
      y: start.y + ((end.y - start.y) * step) / steps,
    }]);
  }
  await dispatchTouch(client, 'touchEnd', []);
}

async function pinchTouch(client, center) {
  await dispatchTouch(client, 'touchStart', [
    { x: center.x - 30, y: center.y },
    { x: center.x + 30, y: center.y },
  ]);
  for (let step = 1; step <= 6; step += 1) {
    await dispatchTouch(client, 'touchMove', [
      { x: center.x - 30 - step * 12, y: center.y },
      { x: center.x + 30 + step * 12, y: center.y },
    ]);
  }
  await dispatchTouch(client, 'touchEnd', []);
}

async function auditTouchInteractions(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  const probes = [];

  await page.goto(`${baseURL}/tools/viewers#table`);
  await dismissConsent(page);
  const burger = page.locator('#oo-mobile-burger');
  const burgerBox = await burger.boundingBox();
  await page.touchscreen.tap(burgerBox.x + burgerBox.width / 2, burgerBox.y + burgerBox.height / 2);
  const mobileMenuOpened = await page.locator('#oo-mobile-menu.open').count() === 1;
  probes.push({
    name: 'mobile navigation opens by touch',
    passed: mobileMenuOpened,
  });
  if (mobileMenuOpened) await page.locator('#oo-mobile-close').click({ force: true });

  await page.goto(`${baseURL}/tools/viewers#table`);
  const sheetScroll = await page.locator('#sheet-wrap').evaluate((wrap) => {
    const style = getComputedStyle(wrap);
    wrap.scrollLeft = 240;
    return {
      overflowX: style.overflowX,
      touchAction: style.touchAction,
      canScroll: wrap.scrollWidth > wrap.clientWidth && wrap.scrollLeft > 0,
    };
  });
  probes.push({
    name: 'spreadsheet preserves a horizontal touch scroll surface',
    passed: sheetScroll.canScroll && sheetScroll.overflowX === 'auto' && sheetScroll.touchAction !== 'none',
    details: sheetScroll,
  });

  await page.goto(`${baseURL}/tools/canvas#draw`);
  await dismissConsent(page);
  await page.locator('#draw-host .excalidraw').waitFor({ state: 'visible', timeout: 15_000 });
  await page.locator('#draw-host [data-testid="toolbar-rectangle"]').check({ force: true });
  const canvas = page.locator('#draw-host canvas').last();
  const box = await canvas.boundingBox();
  const start = { x: box.x + box.width * 0.32, y: box.y + box.height * 0.34 };
  const end = { x: box.x + box.width * 0.72, y: box.y + box.height * 0.62 };
  await dragTouch(client, start, end);
  await page.waitForTimeout(250);
  probes.push({
    name: 'whiteboard creates a shape from a touch drag',
    passed: /1 object/.test(await page.locator('#draw-status').innerText()),
  });

  await pinchTouch(client, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.waitForTimeout(150);
  const canvasMetrics = await scanPage(page);
  probes.push({
    name: 'whiteboard survives a two-finger pinch without page overflow',
    passed: await canvas.isVisible() && canvasMetrics.rootHorizontalOverflow === 0,
  });

  await page.goto(`${baseURL}/tools/calculator#graph`);
  await page.locator('#graph-board svg').waitFor({ state: 'visible', timeout: 15_000 });
  const graph = page.locator('#graph-board');
  const graphBox = await graph.boundingBox();
  await dragTouch(client, {
    x: graphBox.x + graphBox.width * 0.35,
    y: graphBox.y + graphBox.height * 0.45,
  }, {
    x: graphBox.x + graphBox.width * 0.62,
    y: graphBox.y + graphBox.height * 0.58,
  });
  await pinchTouch(client, {
    x: graphBox.x + graphBox.width / 2,
    y: graphBox.y + graphBox.height / 2,
  });
  const graphMetrics = await scanPage(page);
  probes.push({
    name: 'function grapher survives touch pan and pinch without page overflow',
    passed: await graph.isVisible() && graphMetrics.rootHorizontalOverflow === 0,
  });

  await context.close();
  return probes;
}

function collectBlockers(audits, touchProbes) {
  const blockers = [];
  for (const audit of audits) {
    for (const result of audit.results) {
      if (result.navigationError) blockers.push(`${audit.viewport.name} ${result.route}: ${result.navigationError}`);
      if (result.pageErrors.length) blockers.push(`${audit.viewport.name} ${result.route}: ${result.pageErrors.join('; ')}`);
      if (!result.metrics) continue;
      if (!result.metrics.activePanelVisible) blockers.push(`${audit.viewport.name} ${result.route}: no active tab panel`);
      if (result.metrics.rootHorizontalOverflow > 1) {
        blockers.push(`${audit.viewport.name} ${result.route}: root overflow ${result.metrics.rootHorizontalOverflow}px`);
      }
      if (result.metrics.escapingControls.length) {
        blockers.push(`${audit.viewport.name} ${result.route}: controls outside viewport`);
      }
      if (result.metrics.textOverflows.length) {
        blockers.push(`${audit.viewport.name} ${result.route}: text overflow`);
      }
    }
  }
  for (const probe of touchProbes) {
    if (!probe.passed) blockers.push(`touch: ${probe.name}`);
  }
  return blockers;
}

const server = await ensureServer();
const browser = await chromium.launch({ headless: true });
try {
  const audits = [];
  for (const viewport of viewports) {
    console.log(`[ui-audit] scanning ${viewport.name} (${viewport.width}x${viewport.height})`);
    audits.push(await auditViewport(browser, viewport));
  }
  console.log('[ui-audit] running touch interaction probes');
  const touchProbes = await auditTouchInteractions(browser);
  const blockers = collectBlockers(audits, touchProbes);
  const report = {
    generatedAt: new Date().toISOString(),
    baseURL,
    routes: routes.length,
    viewports,
    audits,
    touchProbes,
    blockers,
  };
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`[ui-audit] wrote ${outputPath.pathname}`);
  console.log(`[ui-audit] ${routes.length} routes x ${viewports.length} viewports; ${touchProbes.length} touch probes`);
  if (blockers.length) {
    console.error(`[ui-audit] ${blockers.length} blocker(s):`);
    blockers.slice(0, 80).forEach((blocker) => console.error(`  - ${blocker}`));
    process.exitCode = 1;
  } else {
    console.log('[ui-audit] no blockers');
  }
} finally {
  await browser.close();
  server?.kill();
}
