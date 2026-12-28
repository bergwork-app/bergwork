import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { fixturePath, openPdfTools, uploadPdf, workerArtifacts } from './util';

// Every file handed to the editor opens. The system hands over several files as single requests, all at once (the
// installed web app's "Open with" and "Share"), and a file can be dropped while another still loads. The later one used
// to cancel the earlier one, without a word.

const plain = () => readFileSync(fixturePath('text-basic.pdf')).toString('base64');

function lockedPdf(name: string, password: string) {
  const folder = workerArtifacts('open-several');
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  execFileSync('qpdf', ['--encrypt', password, 'owner-secret', '256', '--', fixturePath('text-basic.pdf'), path]);
  return path;
}

/** Hands the files over as the system does: one request each, all in the same moment. */
const openFromSystem = (page: Page, files: { name: string; base64: string }[]) => page.evaluate(list => {
  for (const { name, base64 } of list) {
    const file = new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], name, { type: 'application/pdf' });
    document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { file } }));
  }
}, files);

const tabs = (page: Page) => page.locator('.oo-pdf-doc-tab');

test('three files opened from the file manager at once all open', { tag: '@critical' }, async ({ page }) => {
  await openPdfTools(page, 'document');
  // Three different files: an identical one would only switch to the open copy.
  const bytes = Buffer.from(plain(), 'base64');
  const different = (mark: string) => Buffer.concat([bytes, Buffer.from(`\n%${mark}\n`)]).toString('base64');
  await openFromSystem(page, ['one', 'two', 'three'].map(name => ({ name: `${name}.pdf`, base64: different(name) })));
  await expect(tabs(page)).toHaveCount(3, { timeout: 30_000 });
  for (const name of ['one', 'two', 'three']) await expect(tabs(page).filter({ hasText: `${name}.pdf` })).toHaveCount(1);
});

test('a file dropped while another loads opens too, and the browser does not leave the editor for it', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const prevented = await page.evaluate(async base64 => {
    const file = (name: string) => new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], name, { type: 'application/pdf' });
    const drop = (name: string) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file(name));
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer });
      document.querySelector('.oo-pdf-shell')!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    drop('first.pdf');
    // The open button is locked while a file loads.
    const loading = () => (document.querySelector('.oo-pdf-shell input[type="file"]') as HTMLInputElement).disabled;
    const until = performance.now() + 10_000;
    while (!loading() && performance.now() < until) await new Promise(done => { setTimeout(done, 0); });
    return { loading: loading(), prevented: drop('second.pdf') };
  }, plain());
  expect(prevented).toEqual({ loading: true, prevented: true });
  await expect(tabs(page)).toHaveCount(3, { timeout: 30_000 });
  for (const name of ['first', 'second']) await expect(tabs(page).filter({ hasText: `${name}.pdf` })).toHaveCount(1);
});

test('two protected files ask for their passwords one after the other', async ({ page }) => {
  await openPdfTools(page, 'document');
  const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
  await input.setInputFiles([lockedPdf('locked-one.pdf', 'first-secret'), lockedPdf('locked-two.pdf', 'second-secret')]);
  const dialog = page.getByRole('dialog', { name: 'Password required' });
  await expect(dialog).toContainText('locked-one.pdf', { timeout: 30_000 });
  // A wrong password keeps the same file.
  await dialog.getByLabel('Password').fill('wrong');
  await dialog.getByRole('button', { name: 'Open PDF' }).click();
  await expect(dialog.getByRole('alert')).toContainText('did not unlock', { timeout: 30_000 });
  await expect(dialog).toContainText('locked-one.pdf');
  await dialog.getByLabel('Password').fill('first-secret');
  await dialog.getByRole('button', { name: 'Open PDF' }).click();
  await expect(dialog).toContainText('locked-two.pdf', { timeout: 30_000 });
  await expect(dialog.getByLabel('Password')).toHaveValue('');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByLabel('Password').fill('second-secret');
  await dialog.getByRole('button', { name: 'Open PDF' }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await expect(tabs(page)).toHaveCount(2);
});
