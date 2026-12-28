// UI lint (PDF-T8): properties every open surface of the editor must have, checked in the browser on the live DOM.
//   browser-button   a button that looks like the browser's own (grey buttonface, native appearance)
//   browser-font     serif or monospace text in a control or its placeholder
//   native-control   a checkbox, radio or select left in the browser's look (no editor style)
//   checkbox-gap     a checkbox or radio closer than 6 px to its label text
//   toolbar-row      a bar is one row of controls of one height on one centre line: every visible control (a number field counts
//                    as one control, its frame, with the arrows and the list button inside) has the same height (+-1 px) and
//                    the same centre line (+-1 px), none wraps into a second row, none overlaps another (bounding boxes, text
//                    included), and no label stands above its field (PDF-F32: the font size field tore the mini toolbar apart)
//   field-fit        every number field fits its content: its value is not clipped (scrollWidth <= clientWidth) and its arrows and list
//                    button lie inside its frame (PDF-F41: a 6 px wide width field showed "C", a down arrow sat below the field)
//   loose-text       text in a bar that is not a control, label or title (between controls, or a hint sentence)
//   covered          the centre of a visible control hits another element (elementFromPoint)
//   overlap          two roots of one surface overlap each other (e.g. a sheet and a floating bar)
//   off-window       a surface or control reaches outside the window
//   unnamed          a control has no accessible name (icon button without aria-label, field without label)
//   slider-label     a slider has no visible label, only its value (PDF-F51: opacity hung between two sections as "100 %")
//   scroll-x         on a desktop a bar or panel scrolls sideways, or a control is cut by its container, or the window scrolls sideways
//                    (on a phone `sideways-scroll` below covers the bars; option bars scroll by groups on purpose)
//   text-cut         a control's text is truncated with an ellipsis inside a bar (PDF-F42: the font name "Arial (from the P…")
//   swatch-contrast  a colour well's swatch is hardly distinguishable from what surrounds it (PDF-F18: black swatches on the
//                    dark option bar); a visible edge or a contrast of 3:1 is enough
//   text-contrast    text or a control's label has less than 3:1 against its background (disabled controls excepted)
//   toggle-role      Bold, Italic, Underline or Strikethrough is a checkbox in one place and a pressed button in another (one role: a toggle
//                    button with aria-pressed; Inbox 2026-11-06 4d)
//   duplicate-entry  two entries of one menu or popover mean the same (same name or same tooltip), or two different commands
//                    in one surface wear the very same icon (PDF-F48: Fit width twice, one pen icon for Highlight and Markup)
//   sideways-scroll  a bar on a phone (window <= 600 px) hides controls behind a horizontal scroll: no element of the bar or one of its
//                    ancestors scrolls sideways while holding controls (PDF-F33: the text's tool row cut the size field and the colour off)
//   touch-target     on a touch screen every control of a bar is at least 44x44 px, the number field's arrows and list button excepted
// The result is a list of findings, one line each, so a report says what is wrong where.
import type { Page } from '@playwright/test';
import type { SurfaceKind } from './ui-surfaces';

export interface LintFinding { rule: string; target: string; detail: string }

/** Deliberate exceptions: a rule does not apply to controls matching the selector. Each needs a reason. */
export const LINT_ALLOW: { rule: string; selector: string; reason: string }[] = [
  { rule: 'browser-font', selector: '.oo-pdf-info-button', reason: 'the info glyph is a deliberate italic serif "i" (pdf-tools-theme.css)' },
  { rule: 'browser-font', selector: '.oo-pdf-page-pill *', reason: 'the page counter uses tabular mono digits by design (.oo-pdf-page-pill)' },
  { rule: 'text-cut', selector: '.oo-pdf-doc-menu-title, .oo-pdf-doc-tab *', reason: 'a file name is shortened in its tab and menu title; the full name is in the tooltip and the menu' },
  { rule: 'text-cut', selector: '.oo-ui-stack-label, .oo-ui-stack-name', reason: 'the stack switcher names the object by its own text, which may be long' },
  { rule: 'text-cut', selector: '.oo-pdf-mini-toolbar .oo-pdf-font-field .oo-pdf-select-trigger[title] > *',
    reason: 'PDF-F42 (Rückmeldung 2026-11-30): the mini toolbar\'s font field is fixed at 150 px so the bar never changes width; a long name is cut, the trigger\'s tooltip names it whole (without the tooltip the cut is still a finding)' },
];

export async function lintSurface(page: Page, rootSelector: string, kind: SurfaceKind): Promise<LintFinding[]> {
  // Toasts are transient and float over everything; they are not part of the surface under test.
  await page.evaluate(() => document.querySelectorAll('.toast, .toast-container').forEach(node => node.remove()));
  // Let slide-in drawers and popovers finish their (finite) animations, so geometry is final.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime as number))
      .map(animation => animation.finished.catch(() => {}))),
    new Promise(resolve => setTimeout(resolve, 1500)),
  ]));
  return page.evaluate(({ rootSelector, kind, allow }) => {
    const raw: { rule: string; target: string; detail: string; node?: Element }[] = [];
    const findings = { push: (finding: { rule: string; target: string; detail: string; node?: Element }) => raw.push(finding) };
    const roots = [...document.querySelectorAll<HTMLElement>(rootSelector)].filter(node => {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      // A `display: contents` root (the phone card's tool row lets its controls flow with the card's buttons) has no box of its own.
      return getComputedStyle(node).display === 'contents' && [...node.querySelectorAll('*')].some(child => {
        const b = child.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      });
    });
    if (!roots.length) return [{ rule: 'missing', target: rootSelector, detail: 'surface not on screen' }];
    const W = window.innerWidth;
    const H = window.innerHeight;
    const CONTROL = 'button, input:not([type="hidden"]):not([type="file"]), select, textarea, [role="button"], [role="menuitem"], [role="tab"], ' +
      '[role="checkbox"], [role="switch"], [role="radio"], [role="option"], a[href]';
    const describe = (node: Element) => {
      const name = (node.getAttribute('aria-label') || node.getAttribute('title') || (node as HTMLInputElement).placeholder ||
        node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const type = node.tagName === 'INPUT' ? `[${(node as HTMLInputElement).type}]` : '';
      const cls = [...node.classList].filter(c => c.startsWith('oo-')).slice(0, 2).map(c => `.${c}`).join('');
      return `${node.tagName.toLowerCase()}${type}${cls}${name ? ` "${name}"` : ''}`;
    };
    // The part of a node that is not clipped by a scrolling or clipping ancestor.
    const visibleRect = (node: Element) => {
      let r = node.getBoundingClientRect();
      let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
          r = parent.getBoundingClientRect();
          if (style.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
          if (style.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
        }
      }
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const isShown = (node: Element) => {
      const r = node.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      if (node.closest('[inert], [aria-hidden="true"]')) return false;
      const v = visibleRect(node);
      return v.width >= 2 && v.height >= 2;
    };
    const controls = [...new Set(roots.flatMap(root => [...root.querySelectorAll(CONTROL)]))].filter(isShown);
    const isGrey = (color: string) => /rgba?\((239|240|233), (239|240|233), (239|240|237)/.test(color);
    const badFont = (family: string) => {
      const first = family.split(',')[0].trim().replace(/["']/g, '').toLowerCase();
      if (/mono|courier|consolas|menlo/.test(first)) return 'monospace';
      if (['serif', 'times', 'times new roman', 'georgia'].includes(first)) return 'serif';
      return '';
    };

    for (const node of controls) {
      const style = getComputedStyle(node);
      const tag = node.tagName;
      const type = (node as HTMLInputElement).type;
      // a: browser defaults.
      if ((tag === 'BUTTON' || (tag === 'INPUT' && ['button', 'submit', 'reset'].includes(type))) &&
        (isGrey(style.backgroundColor) || style.borderStyle.includes('outset'))) {
        findings.push({ node, rule: 'browser-button', target: describe(node), detail: `background ${style.backgroundColor}, border ${style.borderStyle}` });
      }
      const font = badFont(style.fontFamily);
      if (font && !(tag === 'INPUT' && ['checkbox', 'radio', 'range', 'color'].includes(type))) {
        findings.push({ node, rule: 'browser-font', target: describe(node), detail: `${font} font (${style.fontFamily.slice(0, 60)})` });
      } else if ((tag === 'INPUT' || tag === 'TEXTAREA') && (node as HTMLInputElement).placeholder) {
        const placeholder = getComputedStyle(node, '::placeholder');
        const placeholderFont = badFont(placeholder.fontFamily);
        if (placeholderFont) findings.push({ node, rule: 'browser-font', target: describe(node), detail: `${placeholderFont} placeholder` });
      }
      if (tag === 'INPUT' && (type === 'checkbox' || type === 'radio')) {
        if (style.appearance !== 'none' && style.accentColor === 'auto') {
          findings.push({ node, rule: 'native-control', target: describe(node), detail: `${type} in the browser's look (accent-color auto)` });
        }
        // Gap to the label text.
        const label = node.closest('label') || (node.id ? document.querySelector(`label[for="${CSS.escape(node.id)}"]`) : null);
        if (label) {
          const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
          const box = node.getBoundingClientRect();
          let gap: number | null = null;
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(text);
            const rects = [...range.getClientRects()].filter(r => r.width > 0);
            if (!rects.length) continue;
            const r = rects[0];
            if (r.left >= box.right - 1) gap = r.left - box.right;
            else if (r.right <= box.left + 1) gap = box.left - r.right;
            // A text node may start with spaces; measure from the first visible character.
            const leading = (text.textContent.match(/^\s*/) || [''])[0].length;
            if (leading && gap != null && r.left >= box.right - 1) {
              const first = document.createRange();
              first.setStart(text, leading);
              first.setEnd(text, Math.min(text.textContent.length, leading + 1));
              const fr = first.getBoundingClientRect();
              if (fr.width > 0) gap = fr.left - box.right;
            }
            break;
          }
          if (gap != null && gap < 6) {
            findings.push({ node, rule: 'checkbox-gap', target: describe(label), detail: `${type} ${gap.toFixed(1)} px from its text (min 6)` });
          }
        }
      }
      if (tag === 'SELECT' && style.appearance !== 'none' && !style.backgroundImage.includes('url')) {
        findings.push({ node, rule: 'native-control', target: describe(node), detail: `select with appearance ${style.appearance}` });
      }
      // c: covered.
      const v = visibleRect(node);
      const cx = Math.min(Math.max(v.left + v.width / 2, 0), W - 1);
      const cy = Math.min(Math.max(v.top + v.height / 2, 0), H - 1);
      const hit = document.elementFromPoint(cx, cy);
      const label = node.closest('label');
      if (hit && hit !== node && !node.contains(hit) && !(label && label.contains(hit)) &&
        !(hit.tagName === 'LABEL' && (hit as HTMLLabelElement).control === node)) {
        findings.push({ node, rule: 'covered', target: describe(node), detail: `centre (${Math.round(cx)},${Math.round(cy)}) hits ${describe(hit)}` });
      }
      // d: outside the window.
      if (v.left < -1 || v.top < -1 || v.right > W + 1 || v.bottom > H + 1) {
        findings.push({ node, rule: 'off-window', target: describe(node), detail: `at ${Math.round(v.left)},${Math.round(v.top)}–${Math.round(v.right)},${Math.round(v.bottom)} in ${W}×${H}` });
      }
    }
    // e: a field fits its content: a value is not cut off, the arrows and the list button lie inside the frame (PDF-F41).
    for (const frame of new Set(roots.flatMap(root => [...root.querySelectorAll('.oo-ui-input')]))) {
      if (!isShown(frame)) continue;
      const box = frame.getBoundingClientRect();
      const input = frame.querySelector<HTMLInputElement>('input.oo-ui-input-native, input');
      if (input && input.value && input.scrollWidth > input.clientWidth + 1) {
        findings.push({ node: input, rule: 'field-fit', target: describe(input), detail: `value "${input.value.slice(0, 20)}" needs ${input.scrollWidth} px, the input is ${input.clientWidth} px wide` });
      }
      for (const part of frame.querySelectorAll('.oo-ui-stepper-button, .oo-ui-preset-button')) {
        if (!isShown(part) && part.getBoundingClientRect().width === 0) continue;
        const r = part.getBoundingClientRect();
        if (r.left < box.left - 1.5 || r.right > box.right + 1.5 || r.top < box.top - 1.5 || r.bottom > box.bottom + 1.5) {
          findings.push({ node: part, rule: 'field-fit', target: describe(part), detail: `lies at ${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}, outside its field ${Math.round(box.left)},${Math.round(box.top)}-${Math.round(box.right)},${Math.round(box.bottom)}` });
        }
      }
    }
    for (const root of roots) {
      // A bar inside a scrolling row (the phone card) is as wide as the part that shows.
      const r = visibleRect(root);
      if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) {
        findings.push({ rule: 'off-window', target: describe(root), detail: `surface at ${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)} in ${W}×${H}` });
      }
    }
    if (kind === 'bar' && W <= 600) {
      const seen = new Set<Element>();
      // Option bars (.oo-pdf-contextbar, the islands) scroll by groups and fade the hidden side on purpose (gallery contract); the text's
      // tool row of the selection card does not: its controls must all be in reach.
      for (const root of roots.filter(node => node.matches('.oo-pdf-mini-toolbar, .oo-pdf-phone-card') || node.closest('.oo-ui-card'))) {
        const holders = [...root.querySelectorAll('*'), root];
        for (let up = root.parentElement; up && up !== document.body; up = up.parentElement) holders.push(up);
        for (const holder of holders) {
          if (seen.has(holder)) continue;
          seen.add(holder);
          const overflowX = getComputedStyle(holder).overflowX;
          if ((overflowX === 'auto' || overflowX === 'scroll') && holder.scrollWidth > holder.clientWidth + 1 && holder.querySelector(CONTROL)) {
            findings.push({ rule: 'sideways-scroll', target: describe(holder), detail: `scrolls sideways (${holder.scrollWidth} px of content in ${holder.clientWidth} px): controls sit behind the edge` });
          }
        }
      }
    }
    if (kind === 'bar' && W <= 600 && window.matchMedia('(pointer: coarse)').matches) {
      for (const root of roots.filter(node => node.matches('.oo-pdf-mini-toolbar, .oo-pdf-phone-card'))) {
        for (const control of root.querySelectorAll(CONTROL)) {
          if (!isShown(control) || control.matches('.oo-ui-stepper-button, .oo-ui-preset-button, input[type="range"], input[type="checkbox"], input[type="radio"]')) continue;
          if (control.parentElement?.closest(CONTROL)) continue;
          const box = (control.closest('.oo-ui-input') && root.contains(control.closest('.oo-ui-input')) ? control.closest('.oo-ui-input')! : control).getBoundingClientRect();
          if (box.width < 43.5 || box.height < 43.5) {
            findings.push({ node: control, rule: 'touch-target', target: describe(control), detail: `${Math.round(box.width)}×${Math.round(box.height)} px, a touch target is at least 44×44 px` });
          }
        }
      }
    }
    for (let i = 0; i < roots.length; i += 1) {
      for (let j = i + 1; j < roots.length; j += 1) {
        if (roots[i].contains(roots[j]) || roots[j].contains(roots[i])) continue;
        const a = roots[i].getBoundingClientRect();
        const b = roots[j].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) findings.push({ rule: 'overlap', target: `${describe(roots[i])} / ${describe(roots[j])}`, detail: `${Math.round(w)}×${Math.round(h)} px overlap` });
      }
    }

    // b: the build of a bar.
    if (kind === 'bar') {
      for (const root of roots.filter(node => node.matches('[role="toolbar"], .oo-pdf-contextbar, .oo-pdf-mini-toolbar, .oo-pdf-topbar, .oo-pdf-toolbar'))) {
        const items = [...root.querySelectorAll(CONTROL)].filter(isShown).filter(node => {
          const type = (node as HTMLInputElement).type;
          if (node.tagName === 'INPUT' && ['checkbox', 'radio', 'range'].includes(type)) return false;
          // The arrows and the list button belong to their number field (the field's frame is measured).
          if (node.matches('.oo-ui-stepper-button, .oo-ui-preset-button')) return false;
          // Only the outermost control counts (a button inside a split button, an input inside a combobox).
          return !node.parentElement?.closest(CONTROL);
        });
        // A field is measured as a whole: a number field by its frame (arrows and list button inside), a field drawn inside a
        // frame (a pill around the page number) by that frame. Only the parts (arrows, list button) are left out.
        const frameOf = (node: Element) => {
          const numberFrame = node.closest('.oo-ui-input');
          if (numberFrame && root.contains(numberFrame)) return numberFrame;
          // A segmented control (Box | Typewriter | Callout) is one control in its frame; its segments sit inside it.
          const segmented = node.closest('.oo-ui-segmented');
          if (segmented && root.contains(segmented)) return segmented;
          const parent = node.parentElement;
          if (!parent || parent === root || parent.querySelectorAll(CONTROL).length !== 1) return node;
          const style = getComputedStyle(parent);
          const framed = parseFloat(style.borderTopWidth) > 0 || !/rgba\(0, 0, 0, 0\)|transparent/.test(style.backgroundColor);
          return framed && parent.getBoundingClientRect().height >= node.getBoundingClientRect().height ? parent : node;
        };
        // A frame that holds a number field's native input is one control (the input itself is not measured again).
        const parts = [...new Set(items.concat([...root.querySelectorAll('.oo-ui-stepper-button, .oo-ui-preset-button')].filter(isShown))
          .map(frameOf))];
        const boxOf = (item: Element) => item.getBoundingClientRect();
        const rows: Element[][] = [];
        for (const item of [...parts].sort((a, b) => boxOf(a).left - boxOf(b).left)) {
          const r = boxOf(item);
          const row = rows.find(list => Math.abs(boxOf(list[0]).top + boxOf(list[0]).height / 2 - (r.top + r.height / 2)) < 10);
          if (row) row.push(item); else rows.push([item]);
        }
        // The phone card's tools wrap onto a second row on purpose (PDF-F33: no sideways scroll); each row is still checked below.
        if (rows.length > 1 && !root.closest('.is-in-card, .oo-pdf-phone-card')) {
          findings.push({ rule: 'toolbar-row', target: describe(root), detail: `breaks into ${rows.length} rows (controls at y ${rows.map(row => Math.round(boxOf(row[0]).top)).join(', ')})` });
        }
        for (const row of rows) {
          if (row.length < 2) continue;
          const heights = row.map(item => Math.round(boxOf(item).height * 10) / 10);
          const centres = row.map(item => (boxOf(item).top + boxOf(item).bottom) / 2);
          if (Math.max(...heights) - Math.min(...heights) > 1) {
            findings.push({ rule: 'toolbar-row', target: describe(root),
              detail: `heights ${Math.min(...heights)}-${Math.max(...heights)} px in one row (${describe(row[heights.indexOf(Math.min(...heights))])} vs ${describe(row[heights.indexOf(Math.max(...heights))])}; all must be equal +-1)` });
          }
          if (Math.max(...centres) - Math.min(...centres) > 1) {
            findings.push({ rule: 'toolbar-row', target: describe(root),
              detail: `centre lines differ by ${(Math.max(...centres) - Math.min(...centres)).toFixed(1)} px (${describe(row[centres.indexOf(Math.min(...centres))])} vs ${describe(row[centres.indexOf(Math.max(...centres))])}; all must share one line +-1)` });
          }
        }
        // No two controls overlap where they can be seen: a control the bar's groups scroll behind their edge is cut there and
        // does not reach the Close beside them (the phone's option bars scroll by groups on purpose).
        for (let i = 0; i < parts.length; i += 1) {
          for (let j = i + 1; j < parts.length; j += 1) {
            if (parts[i].contains(parts[j]) || parts[j].contains(parts[i])) continue;
            const a = visibleRect(parts[i]), b = visibleRect(parts[j]);
            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (w > 1 && h > 1) findings.push({ rule: 'toolbar-row', target: describe(root), detail: `${describe(parts[i])} and ${describe(parts[j])} overlap by ${Math.round(w)}x${Math.round(h)} px` });
          }
        }
        // A visible text (a label, a value) must not run under a control that is not its own.
        const textWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let text = textWalker.nextNode(); text; text = textWalker.nextNode()) {
          const owner = text.parentElement;
          if (!owner || !(text.textContent || '').trim() || !isShown(owner)) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          // Only the part of the text that is on screen counts (a long name is clipped by its control, with an ellipsis).
          let r: { left: number; top: number; right: number; bottom: number; width: number; height: number } = range.getBoundingClientRect();
          const clip = visibleRect(owner);
          const own = getComputedStyle(owner).overflowX !== 'visible' ? owner.getBoundingClientRect() : null;
          const left = Math.max(r.left, clip.left, own?.left ?? -Infinity), right = Math.min(r.right, clip.right, own?.right ?? Infinity);
          r = { left, right, top: r.top, bottom: r.bottom, width: right - left, height: r.height };
          if (r.width < 2 || r.height < 2) continue;
          for (const part of parts) {
            if (part.contains(owner) || owner.contains(part)) continue;
            const b = boxOf(part);
            const w = Math.min(r.right, b.right) - Math.max(r.left, b.left);
            const h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
            if (w > 1 && h > 1) {
              findings.push({ rule: 'toolbar-row', target: describe(root), detail: `the text "${(text.textContent || '').trim().slice(0, 20)}" runs under ${describe(part)} (${Math.round(w)}x${Math.round(h)} px)` });
              break;
            }
          }
        }
        // No label above a field: in a bar the name stands before the field or is only a tooltip.
        for (const label of root.querySelectorAll('.oo-ui-field-label')) {
          if (!isShown(label)) continue;
          const field = label.closest('.oo-ui-field');
          const frame = field?.querySelector('.oo-ui-input, .oo-ui-select, .oo-ui-slider');
          if (!frame) continue;
          const l = label.getBoundingClientRect(), f = frame.getBoundingClientRect();
          if (l.bottom <= f.top + 2) findings.push({ rule: 'toolbar-row', target: describe(root), detail: `the label "${(label.textContent || '').trim()}" stands above its field` });
        }
        const controlRects = items.map(item => item.getBoundingClientRect());
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const reported = new Set<Element>();
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          const content = (text.textContent || '').trim();
          const owner = text.parentElement;
          if (!content || !owner || reported.has(owner)) continue;
          if (owner.closest(`${CONTROL}, label, option, .oo-pdf-context-title, [role="heading"], h1, h2, h3, h4, legend, .oo-pdf-chrome-popover-title, .oo-ui-status`)) continue;
          if (!isShown(owner)) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          const r = range.getBoundingClientRect();
          const between = controlRects.some(c => c.right <= r.left + 1 && Math.abs((c.top + c.bottom) / 2 - (r.top + r.bottom) / 2) < 12) &&
            controlRects.some(c => c.left >= r.right - 1 && Math.abs((c.top + c.bottom) / 2 - (r.top + r.bottom) / 2) < 12);
          const sentence = content.length >= 20;
          if (between || sentence) {
            reported.add(owner);
            findings.push({ rule: 'loose-text', target: describe(root), detail: `"${(owner.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60)}" ${between ? 'between controls' : 'as a hint in the bar'}` });
          }
        }
      }
    }
    // e: texts on a touch screen say "tap", never "click" (PDF-T10, PDF-F14): visible text, tooltips and names.
    if (window.matchMedia('(pointer: coarse)').matches) {
      for (const root of roots) {
        for (const node of [root, ...root.querySelectorAll('*')]) {
          if (!isShown(node)) continue;
          const own = [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.textContent || '').join(' ');
          const said = [own, node.getAttribute('title') || '', node.getAttribute('aria-label') || ''].join(' ');
          if (/\bclick/i.test(said)) {
            findings.push({ node, rule: 'touch-click', target: describe(node), detail: `says "click" on a touch screen: "${said.trim().replace(/\s+/g, ' ').slice(0, 60)}"` });
          }
        }
      }
    }
    // f: bars and floating chips at full opacity (a faint bar reads as disabled, PDF-F24).
    if (kind === 'bar') {
      for (const root of roots) {
        let opacity = 1;
        for (let node: Element | null = root; node && node !== document.documentElement; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        if (opacity < 0.99) findings.push({ rule: 'faint', target: describe(root), detail: `opacity ${opacity.toFixed(2)}` });
      }
    }
    // g: a scrim (dimming backdrop) covers an island wholly or not at all (PDF-F23).
    const SCRIMS = '.oo-pdf-drawer-backdrop, .oo-pdf-modal-backdrop, .oo-pdf-select-sheet-backdrop, .oo-pdf-sign-modal-backdrop, .oo-pdf-compare-modal-backdrop';
    for (const scrim of document.querySelectorAll<HTMLElement>(SCRIMS)) {
      const style = getComputedStyle(scrim);
      const sr = scrim.getBoundingClientRect();
      if (!sr.width || !sr.height || style.visibility === 'hidden' || style.display === 'none') continue;
      if (/rgba\([^)]*,\s*0\)|transparent/.test(style.backgroundColor) && style.backdropFilter === 'none') continue;
      for (const island of document.querySelectorAll<HTMLElement>('.oo-pdf-island, .oo-pdf-topbar, .oo-pdf-toolbar')) {
        const ir = island.getBoundingClientRect();
        if (!ir.width || !ir.height || !isShown(island)) continue;
        const w = Math.min(ir.right, sr.right) - Math.max(ir.left, sr.left);
        const h = Math.min(ir.bottom, sr.bottom) - Math.max(ir.top, sr.top);
        if (w <= 1 || h <= 1 || w * h >= ir.width * ir.height * 0.98) continue;
        const cx = Math.max(ir.left, sr.left) + w / 2;
        const cy = Math.max(ir.top, sr.top) + h / 2;
        const hit = document.elementFromPoint(cx, cy);
        if (hit && (hit === scrim || scrim.contains(hit))) {
          findings.push({ rule: 'scrim-split', target: describe(island), detail: `dimmed over ${Math.round(100 * w * h / (ir.width * ir.height))} % of it by ${describe(scrim)}` });
        }
      }
    }

    // ---- colour helpers (contrast) ----
    const parseColor = (value: string): [number, number, number, number] | null => {
      let m = value.match(/^rgba?\(\s*([\d.]+)[, ]\s*([\d.]+)[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
      if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4])];
      m = value.match(/^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/);
      if (m) return [Number(m[1]) * 255, Number(m[2]) * 255, Number(m[3]) * 255, m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4])];
      return null;
    };
    const over = (top: number[], below: number[]) => {
      const a = top[3] + below[3] * (1 - top[3]);
      if (a <= 0) return [0, 0, 0, 0];
      return [0, 1, 2].map(i => (top[i] * top[3] + below[i] * below[3] * (1 - top[3])) / a).concat(a);
    };
    /** The colour a node's own background shows over everything behind it (page white when nothing paints). */
    const backdrop = (node: Element | null) => {
      const layers: number[][] = [];
      for (let n: Element | null = node; n; n = n.parentElement) {
        const c = parseColor(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) { layers.push(c); if (c[3] >= 0.99) break; }
      }
      let result = [255, 255, 255, 1];
      for (const layer of layers.reverse()) result = over(layer, result);
      return result;
    };
    const luminance = (c: number[]) => {
      const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
    };
    const contrast = (a: number[], b: number[]) => {
      const la = luminance(a), lb = luminance(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const nameOf = (node: Element) => {
      const aria = node.getAttribute('aria-label');
      if (aria?.trim()) return aria.trim();
      const by = node.getAttribute('aria-labelledby');
      if (by) {
        const text = by.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
        if (text) return text;
      }
      const labels = (node as HTMLInputElement).labels;
      if (labels?.length) { const text = [...labels].map(label => (label.textContent || '').trim()).join(' ').trim(); if (text) return text; }
      if (node.getAttribute('title')?.trim()) return node.getAttribute('title')!.trim();
      if (node.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes((node as HTMLInputElement).type) && (node as HTMLInputElement).value) return (node as HTMLInputElement).value;
      if (node.tagName !== 'INPUT' && node.tagName !== 'TEXTAREA' && node.tagName !== 'SELECT') {
        const text = (node.textContent || '').trim();
        if (text) return text;
        if (node.querySelector('img[alt]:not([alt=""])')) return 'img';
      }
      return ((node as HTMLInputElement).placeholder || '').trim();
    };

    // h: every control has a name; a slider has a label that is visible (PDF-F51).
    for (const node of controls) {
      if (node.tagName === 'INPUT' && ['hidden'].includes((node as HTMLInputElement).type)) continue;
      // The native input inside a number field's frame is named by the frame's field; the button parts have their own labels.
      if (!nameOf(node)) findings.push({ node, rule: 'unnamed', target: describe(node), detail: 'no accessible name (aria-label, label, title or text)' });
      const isSlider = (node.tagName === 'INPUT' && (node as HTMLInputElement).type === 'range') || node.getAttribute('role') === 'slider';
      // In a bar (the mini toolbar) the name may be the tooltip; a panel or dialog shows it.
      if (isSlider && (kind === 'panel' || kind === 'dialog')) {
        const labelNodes: Element[] = [...((node as HTMLInputElement).labels || [])];
        for (const id of (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) { const target = document.getElementById(id); if (target) labelNodes.push(target); }
        const field = node.closest('.oo-ui-field');
        const fieldLabel = field?.querySelector('.oo-ui-field-label');
        if (fieldLabel) labelNodes.push(fieldLabel);
        const visibleLabel = labelNodes.some(label => isShown(label) && /[\p{L}]{2,}/u.test((label.textContent || '').trim()));
        if (!visibleLabel) findings.push({ node, rule: 'slider-label', target: describe(node), detail: 'a slider with no visible label (the name is only a tooltip or the value)' });
      }
    }

    // The window itself does not scroll sideways under any surface (PDF-F22: a banner wider than the screen shifted the page).
    {
      const scroller = document.scrollingElement as HTMLElement | null;
      if (scroller && scroller.scrollWidth > W + 1) findings.push({ rule: 'scroll-x', target: 'the page', detail: `the window scrolls sideways: content ${scroller.scrollWidth} px in ${W} px` });
    }
    for (const node of controls) {
      if (/^(bold|italic|underline|strikethrough)$/i.test(nameOf(node)) && (((node as HTMLInputElement).type === 'checkbox') || node.getAttribute('role') === 'checkbox')) {
        findings.push({ node, rule: 'toggle-role', target: describe(node), detail: 'a style toggle that is a checkbox, not a pressed button (the mini toolbar uses buttons with aria-pressed)' });
      }
    }
    // i: nothing scrolls sideways in a bar, no control is cut by its container; text is not cut with an ellipsis (PDF-F33, PDF-F42).
    if (kind === 'bar') {
      for (const root of roots) {
        for (const node of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
          if (!isShown(node)) continue;
          const style = getComputedStyle(node);
          // On a phone the rule `sideways-scroll` covers this (option bars scroll by groups on purpose, the selection card must not).
          if (W > 600 && ['auto', 'scroll'].includes(style.overflowX) && node.scrollWidth > node.clientWidth + 1 && node.querySelector(CONTROL)) {
            findings.push({ node, rule: 'scroll-x', target: describe(node), detail: `scrolls sideways: content ${node.scrollWidth} px in ${node.clientWidth} px` });
          }
          if (style.textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth + 1 && (node.textContent || '').trim()) {
            findings.push({ node, rule: 'text-cut', target: describe(node), detail: `"${(node.textContent || '').trim().slice(0, 40)}" is cut (${node.scrollWidth} px of text in ${node.clientWidth} px)` });
          }
        }
        for (const node of controls) {
          if (!root.contains(node)) continue;
          const r = node.getBoundingClientRect();
          const v = visibleRect(node);
          if (r.width - v.width > 2 && !(W <= 600 && node.closest('.oo-pdf-contextbar'))) findings.push({ node, rule: 'scroll-x', target: describe(node), detail: `cut by its container: ${Math.round(v.width)} of ${Math.round(r.width)} px visible` });
        }
      }
    }

    // j: colour: swatches stand out from their surroundings, text reads against its background.
    for (const well of new Set(roots.flatMap(root => [...root.querySelectorAll('.oo-ui-color')]))) {
      if (!isShown(well) || well.classList.contains('is-disabled')) continue;
      const swatch = well.querySelector('.oo-ui-color-swatch');
      if (!swatch || well.classList.contains('is-mixed')) continue;
      const fill = parseColor(getComputedStyle(swatch).backgroundColor);
      if (!fill) continue;
      const wellStyle = getComputedStyle(well);
      const around = backdrop(well);
      const swatchStyle = getComputedStyle(swatch);
      const edge = (style: CSSStyleDeclaration, base: number[]) => {
        if (!(parseFloat(style.borderTopWidth) > 0) || style.borderTopStyle === 'none') return 0;
        const c = parseColor(style.borderTopColor);
        return c && c[3] > 0 ? contrast(over(c, base), base) : 0;
      };
      const fillContrast = contrast(fill, around);
      const swatchEdge = edge(swatchStyle, around);
      const wellEdge = edge(wellStyle, backdrop(well.parentElement));
      if (fillContrast < 3 && swatchEdge < 1.5 && wellEdge < 1.5) {
        findings.push({ node: well, rule: 'swatch-contrast', target: describe(well),
          detail: `swatch ${swatchStyle.backgroundColor} on ${wellStyle.backgroundColor}: contrast ${fillContrast.toFixed(2)}:1, edge ${Math.max(swatchEdge, wellEdge).toFixed(2)}:1 (needs 3:1 or an edge of 1.5:1)` });
      }
    }
    // A colour input outside the ColorWell block (the legacy bars): its swatch is its value, its edge the input's border.
    for (const input of new Set(roots.flatMap(root => [...root.querySelectorAll<HTMLInputElement>('input[type="color"]')]))) {
      if (!isShown(input) || input.disabled || input.closest('.oo-ui-color')) continue;
      const fill = parseColor(`rgb(${[1, 3, 5].map(i => parseInt(input.value.slice(i, i + 2), 16)).join(', ')})`);
      if (!fill) continue;
      const around = backdrop(input.parentElement);
      const style = getComputedStyle(input);
      const edgeColour = parseColor(style.borderTopColor);
      const edge = parseFloat(style.borderTopWidth) > 0 && edgeColour && edgeColour[3] > 0 ? contrast(over(edgeColour, around), around) : 0;
      const fillContrast = contrast(fill, around);
      if (fillContrast < 3 && edge < 1.5) {
        findings.push({ node: input, rule: 'swatch-contrast', target: describe(input),
          detail: `swatch ${input.value} on ${Math.round(around[0])},${Math.round(around[1])},${Math.round(around[2])}: contrast ${fillContrast.toFixed(2)}:1, edge ${edge.toFixed(2)}:1 (needs 3:1 or an edge of 1.5:1)` });
      }
    }
    for (const node of controls) {
      if ((node as HTMLInputElement).disabled || node.getAttribute('aria-disabled') === 'true' || node.closest('[aria-disabled="true"], fieldset:disabled')) continue;
      if (node.tagName === 'INPUT' && ['checkbox', 'radio', 'range', 'color'].includes((node as HTMLInputElement).type)) continue;
      if (!(node.textContent || '').trim() && !((node as HTMLInputElement).value || '').trim()) continue;
      const style = getComputedStyle(node);
      const fg = parseColor(style.color);
      // A native select laid under its styled twin has transparent text on purpose.
      if (!fg || fg[3] === 0 || node.tagName === 'SELECT') continue;
      const bg = backdrop(node);
      const ratio = contrast(over(fg, bg), bg);
      if (ratio < 3) findings.push({ node, rule: 'text-contrast', target: describe(node), detail: `text ${style.color} on ${Math.round(bg[0])},${Math.round(bg[1])},${Math.round(bg[2])}: ${ratio.toFixed(2)}:1 (needs 3:1)` });
    }

    // k: no two entries of a menu mean the same, no two commands wear the same icon (PDF-F48).
    {
      const iconOf = (node: Element) => (node.querySelector('svg')?.innerHTML || '').replace(/\s+/g, ' ').trim();
      for (const root of roots) {
        const entries = [...root.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], .oo-pdf-chrome-menu-item, button')]
          .filter(isShown).filter(node => !node.parentElement?.closest('button'));
        const names = new Map<string, Element>();
        for (const entry of entries) {
          const names2 = new Set([(entry.getAttribute('aria-label') || '').trim(), (entry.getAttribute('title') || '').trim(), (entry.textContent || '').trim().replace(/\s+/g, ' ')]
            .filter(name => name && !/^[\d.,]+\s*%?$/.test(name)).map(name => name.toLowerCase()));
          for (const name of names2) {
            const other = names.get(name);
            if (other && other !== entry && !other.contains(entry) && !entry.contains(other) && (kind === 'menu' || kind === 'popover')) {
              findings.push({ node: entry, rule: 'duplicate-entry', target: describe(root), detail: `${describe(other)} and ${describe(entry)} mean the same ("${name}")` });
            } else names.set(name, entry);
          }
        }
        // An entry that wears the very icon of the button that opened the menu (Highlight with the pen of "Markup") says nothing new.
        const opener = root.parentElement?.querySelector(':scope > [aria-haspopup]');
        const openerIcon = opener ? iconOf(opener) : '';
        const openerName = opener ? (opener.getAttribute('aria-label') || opener.textContent || '').trim().toLowerCase() : '';
        if (openerIcon && ['menu', 'popover'].includes(kind)) {
          for (const entry of entries) {
            const entryName = (entry.getAttribute('aria-label') || entry.getAttribute('title') || entry.textContent || '').trim().toLowerCase();
            if (iconOf(entry) === openerIcon && entryName !== openerName) {
              findings.push({ node: entry, rule: 'duplicate-entry', target: describe(root), detail: `${describe(entry)} wears the icon of the button that opened the menu (${describe(opener!)})` });
            }
          }
        }
        const byIcon = new Map<string, Element>();
        for (const entry of entries) {
          const icon = iconOf(entry);
          if (!icon || !['menu', 'popover', 'bar'].includes(kind)) continue;
          // A chevron (split-button arrow, stepper, list button, select) means "more" wherever it stands.
          if (entry.matches('.oo-pdf-split-toggle, .oo-ui-stepper-button, .oo-ui-preset-button, .oo-pdf-select-trigger, [aria-haspopup]')) continue;
          const name = (entry.getAttribute('aria-label') || entry.getAttribute('title') || entry.textContent || '').trim().toLowerCase();
          const other = byIcon.get(icon);
          const otherName = other ? (other.getAttribute('aria-label') || other.getAttribute('title') || other.textContent || '').trim().toLowerCase() : '';
          if (other && otherName !== name && !other.contains(entry) && !entry.contains(other)) {
            findings.push({ node: entry, rule: 'duplicate-entry', target: describe(root), detail: `${describe(other)} and ${describe(entry)} wear the same icon` });
          } else if (!other) byIcon.set(icon, entry);
        }
      }
    }
    return raw.filter(finding => !finding.node || !allow.some(item => item.rule === finding.rule && finding.node!.matches(item.selector)))
      .map(({ rule, target, detail }) => ({ rule, target, detail }));
  }, { rootSelector, kind, allow: LINT_ALLOW });
}

export function formatFindings(surface: string, findings: LintFinding[]) {
  if (!findings.length) return `${surface}: ok`;
  return [`${surface}: ${findings.length} finding${findings.length === 1 ? '' : 's'}`,
    ...findings.map(f => `  - [${f.rule}] ${f.target}: ${f.detail}`)].join('\n');
}
