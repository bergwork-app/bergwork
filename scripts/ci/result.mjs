import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const parts = JSON.parse(process.env.JOBS).map(({ name }) => {
  try {
    const data = JSON.parse(readFileSync('parts/part-' + name + '/part.json'));
    if (data.name === name && Array.isArray(data.failed)) return data;
  } catch { /* Missing or truncated report, including job timeouts. */ }
  return { name, failed: ['missing result'] };
});
const list = key => parts.flatMap(part => (part[key] || []).map(test => part.name + ' · ' + test));
const count = key => parts.reduce((n, part) => n + (part[key] || 0), 0);
const failed = list('failed'), known = list('known'), local = list('local');
if (!failed.length && process.env.CHECK !== 'success') failed.push('job failure: ' + process.env.CHECK);
const ok = !failed.length;
const skipped = count('skipped'), privatePDF = count('privatePDF');
const text = [
  '## ' + (ok ? 'Grün' : 'Rot') + ' · ' + sha.slice(0, 12) + ' · ' + parts.length + ' Jobs',
  failed.length + ' neue Fehler · ' + known.length + ' bekannte Fehler',
  'Browser: ' + count('passed') + ' bestanden · ' + skipped + ' nicht geprüft, davon ' + privatePDF + ' wegen privater PDFs',
  'Läuft nur bei uns: ' + local.length,
  ...[...failed, ...local].slice(0, 15).map(line => '- \u0060' + line.replace(/[\r\n\x60]/g, ' ') + '\u0060'),
].join('\n\n');
appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
writeFileSync('tests.json', JSON.stringify({ sha, ok, failed, known, local, skipped, privatePDF, parts }, null, 2));
if (!ok) process.exitCode = 1;
