import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { browserForbidden } from './support/rechner.mjs';
import { linkPrivatePdfs } from '../scripts/link-private-pdfs.mjs';
import { fetchExternalPdfs } from './fixtures/fetch-external-pdfs.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export default async function globalSetup() {
  if (browserForbidden()) throw new Error(browserForbidden());

  // The PDF editor, OCR engine and HEIC decoder come from packages/; build and copy them into the served tree.
  const shared = spawnSync(process.execPath, [join(here, '..', 'scripts', 'prepare-shared.mjs')], { stdio: 'inherit' });
  if (shared.status !== 0) throw new Error('prepare-shared failed (see output above).');

  // Private PDFs from the side repository, when there is one (otherwise their specs skip and are listed).
  linkPrivatePdfs();

  // Freely downloadable PDFs of others: loaded once, checked by hash. Offline their specs skip and are listed.
  const external = await fetchExternalPdfs({ log: console.log });
  for (const { name, reason } of external.missing) console.warn(`[external-pdfs] MISSING ${name}: ${reason}`);

  const requiredFixtures = ['text-basic.pdf', 'encrypted.pdf', 'ux-audit-objects.pdf',
    'ocr-image-only-rotated.pdf', 'image-heavy-structured.pdf'];
  if (requiredFixtures.some(name => !existsSync(join(here, 'fixtures', name)))) {
    const script = join(here, 'fixtures', 'generate.js');
    const r = spawnSync(process.execPath, [script], { stdio: 'inherit' });
    if (r.status !== 0) {
      throw new Error('Fixture generation failed (see output above).');
    }
  }

  const trueEditMarker = join(here, 'fixtures', 'true-edit-colored-background.pdf');
  if (!existsSync(trueEditMarker)) {
    const script = join(here, 'fixtures', 'generate-true-edit.js');
    const r = spawnSync(process.execPath, [script], { stdio: 'inherit' });
    if (r.status !== 0) {
      throw new Error('True-edit fixture generation failed (see output above).');
    }
  }

  // The corpus tier uses test/pdfs by default. Fetch the optional external
  // manifest corpus only when explicitly requested so CI stays deterministic.
  if (process.env.RUN_CORPUS === '1' && process.env.FETCH_CORPUS === '1') {
    const { fetchCorpus } = await import('./fixtures/corpus.js');
    await fetchCorpus();
  }
}
