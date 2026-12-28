// Turning the phone sometimes kept the old zoom (phone-turn-sometimes-keeps-old-zoom): the order of the turn, a change of
// the document and the resize decides, so the orders are played here one by one.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createWidthFit } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/width-fit.js';

const PAGE = 600;
const now = (zoom, width) => ({ zoom, fit: width / PAGE, width });
function upright() {
  const fit = createWidthFit();
  fit.laidOut(400);
  fit.judge(now(400 / PAGE, 400));
  assert.equal(fit.fitted, true);
  return fit;
}

test('a change of the document between the turn and its resize does not forget that the page was fitted', () => {
  const fit = upright();
  fit.judge(now(400 / PAGE, 860)); // the page was read; the window has turned, the view has not been told
  assert.equal(fit.fitted, true);
  fit.laidOut(860);
  fit.refit(860 / PAGE);
  fit.judge(now(860 / PAGE, 860));
  assert.equal(fit.fitted, true);
});

test('turned back before the refit has landed: the page still counts as fitted', () => {
  const fit = upright();
  fit.laidOut(860);
  fit.refit(860 / PAGE);
  fit.laidOut(400);
  fit.judge(now(860 / PAGE, 400));
  assert.equal(fit.fitted, true);
  fit.refit(400 / PAGE);
  fit.judge(now(400 / PAGE, 400));
  assert.equal(fit.fitted, true);
});

test('a page the user zoomed is not fitted, also after a turn', () => {
  const fit = upright();
  fit.judge(now(1.5, 400));
  assert.equal(fit.fitted, false);
  fit.judge(now(1.5, 860));
  assert.equal(fit.fitted, false);
  fit.laidOut(860);
  fit.judge(now(1.5, 860));
  assert.equal(fit.fitted, false);
});

test('a zoom of the user after a refit ends it', () => {
  const fit = upright();
  fit.laidOut(860);
  fit.refit(860 / PAGE);
  fit.judge(now(860 / PAGE, 860));
  fit.judge(now(2, 860));
  assert.equal(fit.fitted, false);
  // The old aim means nothing any more: the same zoom at another width is not a fit.
  fit.laidOut(400);
  fit.judge(now(860 / PAGE, 400));
  assert.equal(fit.fitted, false);
});
