import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * A PDF laid open by qpdf: every object once, also one nothing names (`--preserve-unreferenced`; without it qpdf drops exactly what a test for
 * leftovers looks for). With that switch qpdf writes the containers of packed objects (/ObjStm), too: each object in them would stand there twice.
 */
export function layOpen(path: string): Buffer {
  const plain = path.replace(/\.pdf$/u, '.qdf');
  try { execFileSync('qpdf', ['--qdf', '--preserve-unreferenced', '--object-streams=disable', path, plain], { stdio: 'pipe' }); } catch { /* warnings */ }
  const objects = readFileSync(plain).toString('latin1').split(/^(?=%% Original object ID: )/mu);
  return Buffer.from(objects.filter(object => !object.split('\nstream\n', 1)[0].includes('/Type /ObjStm')).join(''), 'latin1');
}
