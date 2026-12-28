import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const fixture = name => JSON.parse(fs.readFileSync(path.join(here, 'fixtures/commands', name), 'utf8'));
export const src = (...parts) => path.join(here, '../src', ...parts);
export const wordFixtures = () => ({ commands: fixture('word-commands.json'), catalog: fixture('word-catalog.json'), formatState: fixture('word-format-state.json') });
