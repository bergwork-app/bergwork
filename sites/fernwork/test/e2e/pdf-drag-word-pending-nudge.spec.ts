import { MISSING_PRIVATE_PDF } from './util';
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openRealPdf } from './real-pdf-util';

// Opt-in private Word 2016 PDF: dispatch a real Playwright key as soon as the
// worker sees the native preparation request. No delay or product hook.
test.skip(process.env.FERNWORK_DRAG_COMPOSITION_PERF !== '1',
  'Set FERNWORK_DRAG_COMPOSITION_PERF=1 for the private Word nudge audit.');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const word = process.env.FERNWORK_WORD_PDF || '';
const label = (process.env.FERNWORK_DRAG_PERF_LABEL || 'unlabelled').replace(/[^a-z0-9_-]/gi, '_');
const out = path.resolve('test/artifacts/drag-composition-performance', label);

test('Word actual keydown records native preparation and transaction ordering', async ({ page }) => {
  test.setTimeout(180_000);
  test.skip(!word || !existsSync(word), MISSING_PRIVATE_PDF);
  await page.exposeBinding('__wordPendingNudge', async () => {
    await page.keyboard.press('ArrowRight');
  });
  await page.addInitScript(() => {
    const state = { armed: false, triggered: false, triggerRequestId: '',
      posts: [] as Array<{ requestId: string; type: string; at: number; jobId?: string }>,
      replies: [] as Array<{ requestId: string; type: string; at: number; ok: boolean; reason: string }>,
      keydowns: [] as Array<{ at: number; key: string; sourceId: string }>, bindingError: '' };
    (window as any).__wordPendingNudgeState = state;
    document.addEventListener('keydown', event => {
      state.keydowns.push({ at: performance.now(), key: event.key,
        sourceId: (event.target as HTMLElement)?.dataset?.sourceId || '' });
    }, true);
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (!(this as any).__wordNudgeObserved) {
        (this as any).__wordNudgeObserved = true;
        this.addEventListener('message', event => {
          const data = event.data;
          if (typeof data?.requestId !== 'string') return;
          const request = state.posts.find(entry => entry.requestId === data.requestId);
          state.replies.push({ requestId: data.requestId, type: request?.type || '',
            at: performance.now(), ok: data.ok !== false,
            reason: data.error?.message || data.result?.reason || '' });
        });
      }
      if (typeof message?.requestId === 'string') {
        state.posts.push({ requestId: message.requestId, type: String(message.type || ''),
          at: performance.now(), jobId: message.payload?.jobId });
      }
      const sent = (original as any).call(this, message, ...rest);
      if (state.armed && !state.triggered && message?.type === 'renderDragComposition') {
        state.triggered = true;
        state.triggerRequestId = message.requestId;
        queueMicrotask(() => {
          void (window as any).__wordPendingNudge().catch((error: unknown) => {
            state.bindingError = String(error);
          });
        });
      }
      return sent;
    } as typeof Worker.prototype.postMessage;
  });
  await openRealPdf(page, word);
  const items = page.locator('.oo-pdf-page-surface').nth(1)
    .locator('.oo-pdf-textbox[data-source-id]:not(.is-invisible-text)');
  await expect.poll(() => items.count(), { timeout: 30_000 }).toBeGreaterThan(39);
  const target = items.nth(39);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  const sourceId = await target.getAttribute('data-source-id');
  const revisionBefore = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.evaluate(() => { (window as any).__wordPendingNudgeState.armed = true; });
  await target.evaluate(element => { (element as HTMLElement).focus(); });
  await target.click();
  await expect.poll(async () => {
    const state = await page.evaluate(() => (window as any).__wordPendingNudgeState);
    if (!state.keydowns.some((item: any) => item.key === 'ArrowRight')) {
      console.log(`WORD_PENDING_NUDGE_TRIGGER_STATE=${JSON.stringify({
        armed: state.armed, triggered: state.triggered,
        triggerRequestId: state.triggerRequestId, bindingError: state.bindingError,
        compositionPosts: state.posts.filter((item: any) =>
          item.type === 'renderDragComposition'), keydowns: state.keydowns,
      })}`);
    }
    return state.keydowns.filter((item: any) => item.key === 'ArrowRight').length;
  }, { timeout: 15_000, intervals: [500, 1000, 2000] }).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() =>
    (window as any).__wordPendingNudgeState.posts.filter((item: any) =>
      item.type === 'applyTransaction').length), { timeout: 15_000 }).toBeGreaterThan(0);
  const report = await page.evaluate(async ({ sourceId, revisionBefore }) => {
    const state = (window as any).__wordPendingNudgeState;
    const prep = state.posts.find((item: any) => item.requestId === state.triggerRequestId);
    const key = state.keydowns.find((item: any) => item.key === 'ArrowRight');
    const cancel = state.posts.find((item: any) => item.type === 'cancelRender' &&
      item.jobId === prep?.jobId);
    const apply = state.posts.find((item: any) => item.type === 'applyTransaction' &&
      item.at >= key?.at);
    const waitStart = performance.now();
    while (apply && !state.replies.some((item: any) => item.requestId === apply.requestId) &&
      performance.now() - waitStart < 15_000) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    const revisionWaitStart = performance.now();
    while (Number((window as any).__fernworkPdfSession?.revision || 0) <= revisionBefore &&
      performance.now() - revisionWaitStart < 20_000) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    const prepReply = state.replies.find((item: any) => item.requestId === prep?.requestId);
    const cancelReply = state.replies.find((item: any) => item.requestId === cancel?.requestId);
    const applyReply = state.replies.find((item: any) => item.requestId === apply?.requestId);
    return { sourceId, revisionBefore,
      revisionAfter: Number((window as any).__fernworkPdfSession?.revision || 0),
      triggered: state.triggered, bindingError: state.bindingError,
      actualKeySourceId: key?.sourceId || '',
      prepPendingAtActualKey: Boolean(prep && key && !state.replies.some((item: any) =>
        item.requestId === prep.requestId && item.at <= key.at)),
      prepPendingAtApply: Boolean(prep && apply &&
        (!prepReply || prepReply.at > apply.at)),
      preemptionStatus: !prep || !key || !apply ? 'incomplete-observation'
        : prepReply && prepReply.at <= key.at ? 'preparation-finished-before-key'
          : prepReply && prepReply.at <= apply.at ? 'preparation-finished-before-apply'
            : 'pending-through-apply-dispatch',
      keyToCancelSendMs: cancel && key ? cancel.at - key.at : null,
      cancelRoundtripMs: cancel && cancelReply ? cancelReply.at - cancel.at : null,
      keyToApplySendMs: apply && key ? apply.at - key.at : null,
      keyToApplyReplyMs: applyReply && key ? applyReply.at - key.at : null,
      prepReplyAfterKeyMs: prepReply && key ? prepReply.at - key.at : null,
      applyOk: applyReply?.ok ?? null,
      eventOrder: { prepPost: prep?.at ?? null, keydown: key?.at ?? null,
        cancelPost: cancel?.at ?? null, cancelReply: cancelReply?.at ?? null,
        applyPost: apply?.at ?? null, applyReply: applyReply?.at ?? null },
      posts: state.posts.filter((item: any) =>
        ['renderDragComposition', 'cancelRender', 'applyTransaction'].includes(item.type)),
      replies: state.replies.filter((item: any) =>
        ['renderDragComposition', 'cancelRender', 'applyTransaction'].includes(item.type)),
    };
  }, { sourceId, revisionBefore });
  const hashes: Record<string, string> = {};
  for (const [name, url] of [
    ['ui', '/tools/vendor/pdf-tools/oo-pdf-tools.js'],
    ['worker', '/tools/vendor/pdf-tools/pdfium-worker.js'],
  ]) {
    const response = await page.request.get(url);
    hashes[name] = createHash('sha256').update(await response.body()).digest('hex');
    await response.dispose();
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'word-actual-pending-nudge.json'),
    `${JSON.stringify({ build: { sha256: hashes }, ...report }, null, 2)}\n`);
  console.log(`WORD_PENDING_NUDGE_JSON=${JSON.stringify({ build: hashes,
    sourceId, revisionBefore, revisionAfter: report.revisionAfter,
    actualKeySourceId: report.actualKeySourceId,
    prepPendingAtActualKey: report.prepPendingAtActualKey,
    prepPendingAtApply: report.prepPendingAtApply,
    preemptionStatus: report.preemptionStatus,
    keyToCancelSendMs: report.keyToCancelSendMs,
    cancelRoundtripMs: report.cancelRoundtripMs,
    keyToApplySendMs: report.keyToApplySendMs,
    keyToApplyReplyMs: report.keyToApplyReplyMs,
    applyOk: report.applyOk, eventOrder: report.eventOrder })}`);
  expect(report.bindingError).toBe('');
  expect(report.triggered, 'The binding must fire from the first native preparation post').toBe(true);
  expect(report.actualKeySourceId, 'The real keydown must reach the selected Word textbox')
    .toBe(sourceId);
  expect(report.applyOk).toBe(true);
  expect(report.revisionAfter).toBeGreaterThan(revisionBefore);
  if (report.prepPendingAtApply) {
    expect(report.prepPendingAtActualKey).toBe(true);
    expect(report.keyToCancelSendMs,
      'Preparation still pending at APPLY must be cancelled before dispatch')
      .not.toBeNull();
    expect(report.eventOrder.cancelPost).toBeLessThan(report.eventOrder.applyPost);
  }
});
