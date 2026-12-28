import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The bar at the object gives its buttons a fixed width. The arrows and the list button of a number field sit in the same bar and keep the
// field's own sizes: with the width of a bar button they were cut off at the right in berg:work PDF, whose sheet repeats the rule.
const root = new URL('../../../../../', import.meta.url);
for (const sheet of ['packages/pdf-editor/src/pdf-tools-theme.css', 'apps/bergwork-pdf/web/src/bergwork-pdf.css']) {
  test(`${sheet}: a bar button's size is not a number field's arrow's`, () => {
    const css = readFileSync(new URL(sheet, root), 'utf8');
    const sized = [...css.matchAll(/^([^{}\n]*\.oo-pdf-mini-toolbar button[^{}\n]*)\{([^}]*)\}/gmu)]
      .filter(([, , body]) => /(^|[\s;])width:/u.test(body))
      .map(([, selector]) => selector.trim())
      // Rules for one named button or its picture leave the arrows alone.
      .filter(selector => !/ svg$|button[.[]/u.test(selector));
    assert.ok(sized.length > 0, 'the rule for bar buttons is found');
    for (const selector of sized) {
      assert.match(selector, /\.oo-ui-stepper-button/u, selector);
      assert.match(selector, /\.oo-ui-preset-button/u, selector);
    }
  });
}
