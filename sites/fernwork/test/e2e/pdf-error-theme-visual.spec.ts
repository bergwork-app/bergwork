import { expect, test } from '@playwright/test';
import { openPagesPanel, openPdfTools, uploadPdf } from './util';

const LONG_ERROR = 'Native PDF editing could not finish because the selected object contains an unsupported appearance dictionary (PDFIUM_NATIVE_OBJECT_7A9F4C2D8E11_WITHOUT_BREAKS.pdf). Your original PDF and pending edits remain preserved; dismiss this message or retry after choosing a compatible object.';

type SurfaceMetric = {
  selector: string;
  left: number;
  right: number;
  scrollWidth: number;
  clientWidth: number;
};

type ContrastMetric = {
  selector: string;
  ratio: number;
};

test('PDF errors and actions stay readable and contained in dark and light workspaces', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');

  for (const theme of ['dark', 'light'] as const) {
    for (const viewport of [
      { name: 'desktop', width: 1280, height: 800 },
      { name: 'mobile-390', width: 390, height: 844 },
      { name: 'mobile-320', width: 320, height: 720 },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const openDrawer = page.locator('.oo-pdf-drawer.is-open');
      if (await openDrawer.count()) {
        await openDrawer.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(page.locator('.oo-pdf-drawer')).not.toHaveClass(/is-open/);
      }
      await page.evaluate(async ({ theme, message }) => {
        document.documentElement.dataset.theme = theme;
        document.querySelectorAll('.pdf-error-theme-fixture, .toast-container, .oo-dialog-overlay').forEach(node => node.remove());

        const editor = document.querySelector('.oo-pdf-editor');
        const viewportNode = document.querySelector('.oo-pdf-viewport');
        if (!editor || !viewportNode) throw new Error('PDF editor did not mount.');

        const notice = document.createElement('div');
        notice.className = 'oo-pdf-session-notice is-actionable pdf-error-theme-fixture';
        notice.setAttribute('role', 'alert');
        notice.innerHTML = `<strong>Editing and export paused</strong><span>${message}</span><div class="oo-pdf-action-grid"><button type="button">Dismiss message</button><button class="oo-pdf-primary" type="button">Reload PDF editor safely</button></div>`;
        viewportNode.prepend(notice);

        const preview = document.createElement('div');
        preview.className = 'oo-pdf-preview-status is-error pdf-error-theme-fixture';
        preview.setAttribute('role', 'status');
        preview.textContent = 'Preview failed. Showing the unchanged source PDF.';
        editor.appendChild(preview);

        const blocked = document.createElement('div');
        blocked.className = 'oo-pdf-history-blocked pdf-error-theme-fixture';
        blocked.setAttribute('role', 'alert');
        blocked.innerHTML = `<span>${message}</span><button class="oo-pdf-ghost-button" type="button">Retry Undo</button><button class="oo-pdf-ghost-button" type="button">Dismiss</button>`;
        editor.appendChild(blocked);

        const toastModulePath = '/assets/toast.js';
        const { showToast } = await import(toastModulePath);
        showToast(message, 'error', 60_000);
      }, { theme, message: LONG_ERROR });

      const selectors = [
        '.oo-pdf-session-notice.pdf-error-theme-fixture',
        '.oo-pdf-preview-status.is-error',
        '.oo-pdf-history-blocked',
        '.toast-error',
      ];
      for (const selector of selectors) await expect(page.locator(selector)).toBeVisible();

      // Capture the stress state before geometry assertions so a containment
      // regression always leaves a visual artifact to diagnose.
      await page.screenshot({
        path: testInfo.outputPath(`pdf-errors-${theme}-${viewport.name}.png`),
        animations: 'disabled',
      });

      for (const [surface, activeSelector] of [
        ['session', selectors[0]],
        ['preview', selectors[1]],
        ['history', selectors[2]],
        ['toast', selectors[3]],
      ] as const) {
        await page.evaluate(({ selectors, activeSelector }) => {
          for (const selector of selectors) {
            const node = document.querySelector(selector) as HTMLElement | null;
            if (node) node.style.visibility = selector === activeSelector ? 'visible' : 'hidden';
          }
        }, { selectors, activeSelector });
        await page.screenshot({
          path: testInfo.outputPath(`pdf-${surface}-${theme}-${viewport.name}.png`),
          animations: 'disabled',
        });
      }
      await page.evaluate(selectors => {
        for (const selector of selectors) {
          const node = document.querySelector(selector) as HTMLElement | null;
          if (node) node.style.removeProperty('visibility');
        }
      }, selectors);

      const metrics = await page.evaluate((selectors): SurfaceMetric[] => selectors.map(selector => {
        const node = document.querySelector(selector) as HTMLElement | null;
        if (!node) throw new Error(`Missing ${selector}`);
        const rect = node.getBoundingClientRect();
        return { selector, left: rect.left, right: rect.right, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      }), selectors);
      for (const metric of metrics) {
        expect(metric.left, `${metric.selector} starts inside the viewport`).toBeGreaterThanOrEqual(-0.5);
        expect(metric.right, `${metric.selector} ends inside the viewport`).toBeLessThanOrEqual(viewport.width + 0.5);
        expect(metric.scrollWidth, `${metric.selector} has no horizontal overflow`).toBeLessThanOrEqual(metric.clientWidth + 1);
      }

      const textOverflow = await page.locator([
        '.oo-pdf-session-notice.pdf-error-theme-fixture span',
        '.oo-pdf-history-blocked span',
        '.oo-pdf-preview-status.is-error',
        '.toast-error > span',
        '.oo-pdf-action-grid > button',
      ].join(',')).evaluateAll(nodes => nodes.map(node => ({
        text: node.textContent,
        scrollWidth: (node as HTMLElement).scrollWidth,
        clientWidth: (node as HTMLElement).clientWidth,
      })));
      for (const item of textOverflow) {
        expect(item.scrollWidth, `${item.text} wraps without clipping`).toBeLessThanOrEqual(item.clientWidth + 1);
      }

      const actionStyles = await page.locator('.oo-pdf-action-grid > button, .oo-pdf-history-blocked button').evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node);
        return { radius: Number.parseFloat(style.borderRadius), background: style.backgroundColor };
      }));
      for (const style of actionStyles) {
        expect(style.radius).toBeGreaterThanOrEqual(6);
        expect(style.background).not.toBe('rgb(239, 239, 239)');
      }

      const contrast = await page.evaluate((selectors): ContrastMetric[] => {
        type Rgba = { r: number; g: number; b: number; a: number };
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Canvas color parser is unavailable.');
        const parse = (value: string): Rgba => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = value;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
          return { r, g, b, a: alpha / 255 };
        };
        const composite = (front: Rgba, back: Rgba): Rgba => {
          const a = front.a + back.a * (1 - front.a);
          if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
          return {
            r: (front.r * front.a + back.r * back.a * (1 - front.a)) / a,
            g: (front.g * front.a + back.g * back.a * (1 - front.a)) / a,
            b: (front.b * front.a + back.b * back.a * (1 - front.a)) / a,
            a,
          };
        };
        const effectiveBackground = (element: Element): Rgba => {
          let result: Rgba = { r: 0, g: 0, b: 0, a: 0 };
          for (let node: Element | null = element; node; node = node.parentElement) {
            result = composite(result, parse(getComputedStyle(node).backgroundColor));
            if (result.a >= 0.999) break;
          }
          return composite(result, { r: 255, g: 255, b: 255, a: 1 });
        };
        const luminance = ({ r, g, b }: Rgba) => {
          const channel = (value: number) => {
            const normalized = value / 255;
            return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };
        return selectors.map(selector => {
          const node = document.querySelector(selector);
          if (!node) throw new Error(`Missing ${selector}`);
          const foreground = parse(getComputedStyle(node).color);
          const background = effectiveBackground(node);
          const light = Math.max(luminance(foreground), luminance(background));
          const dark = Math.min(luminance(foreground), luminance(background));
          return { selector, ratio: (light + 0.05) / (dark + 0.05) };
        });
      }, selectors);
      for (const item of contrast) expect(item.ratio, `${item.selector} contrast`).toBeGreaterThanOrEqual(4.5);

      await page.evaluate(() => {
        document.querySelectorAll('.pdf-error-theme-fixture, .toast-container').forEach(node => node.remove());
      });
      const drawer = page.locator('.oo-pdf-drawer');
      const addPageButton = page.getByRole('button', { name: 'Append PDF or image' });
      if (!await drawer.evaluate(node => node.classList.contains('is-open'))) {
        await openPagesPanel(page);
      }
      await expect(drawer).toHaveClass(/is-open/);
      await expect(addPageButton).toBeVisible();
      await addPageButton.scrollIntoViewIfNeeded();
      await addPageButton.click();
      const dialog = page.getByRole('dialog', { name: 'Add pages' });
      await expect(dialog).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`pdf-add-page-dialog-${theme}-${viewport.name}.png`),
        animations: 'disabled',
      });
      const dialogRect = await dialog.boundingBox();
      expect(dialogRect).not.toBeNull();
      expect(dialogRect!.x).toBeGreaterThanOrEqual(0);
      expect(dialogRect!.x + dialogRect!.width).toBeLessThanOrEqual(viewport.width);
      await expect(dialog.getByRole('button', { name: 'Open PDF or image' })).toHaveCSS('border-radius', '8px');
      await expect(dialog.getByRole('button', { name: 'Append blank page' })).toHaveCSS('border-radius', '8px');
      await dialog.getByRole('button', { name: 'Close' }).click();

      await page.evaluate(async (message) => {
        const dialogModulePath = '/assets/dialog.js';
        const { ooAlert } = await import(dialogModulePath);
        void ooAlert({
          title: 'PDF export could not be completed',
          message,
          confirmLabel: 'Keep editing',
        });
      }, LONG_ERROR);
      const errorDialog = page.getByRole('dialog', { name: 'PDF export could not be completed' });
      await expect(errorDialog).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`pdf-error-dialog-${theme}-${viewport.name}.png`),
        animations: 'disabled',
      });
      const dialogMetrics = await errorDialog.evaluate(node => {
        const box = node.querySelector('.oo-dialog') as HTMLElement;
        const message = node.querySelector('.oo-dialog-message') as HTMLElement;
        const button = node.querySelector('.oo-dialog-footer .btn') as HTMLElement;
        const boxRect = box.getBoundingClientRect();
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Canvas color parser is unavailable.');
        const parse = (value: string) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = value;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const luminance = (rgb: number[]) => rgb.reduce((sum, value, index) => {
          const normalized = value / 255;
          const linear = normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
          return sum + linear * [0.2126, 0.7152, 0.0722][index];
        }, 0);
        const foreground = luminance(parse(getComputedStyle(message).color));
        const background = luminance(parse(getComputedStyle(box).backgroundColor));
        return {
          left: boxRect.left,
          right: boxRect.right,
          messageScrollWidth: message.scrollWidth,
          messageClientWidth: message.clientWidth,
          buttonRadius: Number.parseFloat(getComputedStyle(button).borderRadius),
          contrast: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
        };
      });
      expect(dialogMetrics.left).toBeGreaterThanOrEqual(0);
      expect(dialogMetrics.right).toBeLessThanOrEqual(viewport.width);
      expect(dialogMetrics.messageScrollWidth).toBeLessThanOrEqual(dialogMetrics.messageClientWidth + 1);
      expect(dialogMetrics.buttonRadius).toBeGreaterThanOrEqual(6);
      expect(dialogMetrics.contrast).toBeGreaterThanOrEqual(4.5);
      await errorDialog.getByRole('button', { name: 'Keep editing' }).click();
    }
  }
});
