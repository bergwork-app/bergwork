#!/usr/bin/env node
// Writes smoke.pdf: four pages with headings, body text, tables, vector shapes and a form field — enough for the
// web smoke test and for the screenshots on bergwork.app. Regenerate with `node scripts/fixtures/make-smoke-pdf.mjs`,
// then `node scripts/fixtures/make-scanned-page.mjs` (page 1 as a scan).
//
// The report is about an office move on purpose: berg:work is for any line of work, never "for surveyors"
// (interne Notiz not-for-surveyors). The takes of bergwork.app aim at the heading, the
// table and the meeting table with its label (sites/bergwork/media/pdf-take.mjs, capture-pdf.mjs).
import { writeFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const doc = await PDFDocument.create();
doc.setTitle('Office move report');
doc.setCreationDate(new Date('2026-10-01T09:00:00Z'));
doc.setModificationDate(new Date('2026-10-01T09:00:00Z'));
const regular = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const ink = rgb(0.11, 0.1, 0.09), muted = rgb(0.42, 0.4, 0.38), red = rgb(0.84, 0.25, 0.2), line = rgb(0.85, 0.83, 0.8);
const wood = rgb(0.93, 0.91, 0.88);

const body = 'The team moves to the second floor over one weekend. Every box carries the number of its new room, and '
  + 'the plan shows where the furniture goes. Rooms marked in red have fragile equipment.';
function wrap(text, width, font, size) {
  const lines = []; let current = '';
  for (const word of text.split(' ')) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width) { lines.push(current); current = word; } else current = next;
  }
  return [...lines, current];
}

const page = doc.addPage([595, 842]);
page.drawRectangle({ x: 0, y: 792, width: 595, height: 50, color: ink });
page.drawText('Office move report', { x: 48, y: 810, size: 18, font: bold, color: rgb(1, 1, 1) });
page.drawText('Floor 2, Sunnyside Road', { x: 48, y: 750, size: 24, font: bold, color: ink });
page.drawText('Moving days 2 to 4 October 2026 · Project 2026-117', { x: 48, y: 728, size: 10, font: regular, color: muted });
wrap(body, 499, regular, 11).forEach((text, index) => page.drawText(text, { x: 48, y: 696 - index * 16, size: 11, font: regular, color: ink }));

const rows = [['Room', 'Team', 'Desks', 'Boxes'], ['Room 1', 'Accounts', '2', '32'], ['Room 2', 'IT support', '2', '41'],
  ['Room 3', 'Meetings', '0', '6'], ['Room 4', 'Design', '2', '38']];
rows.forEach((row, r) => {
  const y = 610 - r * 22;
  if (r) page.drawLine({ start: { x: 48, y: y + 16 }, end: { x: 547, y: y + 16 }, thickness: 0.5, color: line });
  row.forEach((cell, c) => page.drawText(cell, { x: 48 + c * 125, y, size: 10, font: r ? regular : bold, color: r === 2 && c === 0 ? red : ink }));
});

// Room plan: walls with door gaps, and the meeting table. The table has free floor to its right, where the take moves it.
page.drawRectangle({ x: 48, y: 210, width: 499, height: 250, borderColor: line, borderWidth: 1 });
const walls = [
  [66, 442, 529, 442], [529, 442, 529, 228], [529, 228, 330, 228], [290, 228, 66, 228], [66, 228, 66, 442], // outside, the entrance below
  [190, 442, 190, 410], [190, 378, 190, 292], [190, 260, 190, 228], [66, 335, 190, 335], // rooms 1 and 2 on the left
  [452, 442, 452, 360], [452, 328, 452, 228], // room 4 on the right
];
walls.forEach(([x1, y1, x2, y2]) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 3, color: ink }));
[['Room 1', 76, 424], ['Room 2', 76, 317], ['Room 3', 200, 424], ['Room 4', 462, 424]].forEach(([text, x, y]) => page.drawText(text,
  { x, y, size: 9, font: bold, color: text === 'Room 2' ? red : ink }));
[[84, 350], [134, 350], [84, 244], [134, 244], [484, 244], [484, 290]].forEach(([x, y]) => page.drawRectangle({ x, y, width: 36, height: 18, borderColor: muted, borderWidth: 0.75 }));
page.drawRectangle({ x: 230, y: 300, width: 120, height: 80, color: wood, borderColor: ink, borderWidth: 1 });
page.drawText('Meeting table', { x: 262, y: 336, size: 9, font: regular, color: muted });

// Contact details: the kind of personal data a redaction removes before the report goes out.
// 030 23125 xxx: numbers the Bundesnetzagentur keeps free for film and television
page.drawText('Move contact: Maria Keller, +49 30 23125 018, maria.keller@example.com', { x: 48, y: 180, size: 10, font: regular, color: ink });

const form = doc.getForm();
page.drawText('Checked by', { x: 48, y: 150, size: 10, font: bold, color: ink });
const field = form.createTextField('checked_by');
field.addToPage(page, { x: 130, y: 140, width: 200, height: 22, borderColor: line });

const second = doc.addPage([595, 842]);
second.drawText('Notes', { x: 48, y: 780, size: 20, font: bold, color: ink });
wrap(`${body} ${body}`, 499, regular, 11).forEach((text, index) => second.drawText(text, { x: 48, y: 750 - index * 16, size: 11, font: regular, color: ink }));

// Bars of boxes per room, one chart a day.
const third = doc.addPage([595, 842]);
third.drawText('Appendix A · Boxes per day', { x: 48, y: 780, size: 20, font: bold, color: ink });
[['Friday', [18, 26, 4, 12]], ['Saturday', [14, 15, 2, 20]], ['Sunday', [0, 0, 0, 6]]].forEach(([day, boxes], i) => {
  const top = 720 - i * 220, floor = top - 150;
  third.drawText(day, { x: 48, y: top, size: 11, font: bold, color: ink });
  third.drawLine({ start: { x: 48, y: top - 40 }, end: { x: 547, y: top - 40 }, thickness: 0.5, color: line, dashArray: [4, 3] });
  third.drawText('30 boxes', { x: 508, y: top - 36, size: 8, font: regular, color: muted });
  boxes.forEach((count, room) => {
    const x = 72 + room * 125, height = count * (110 / 30);
    if (count) third.drawRectangle({ x, y: floor, width: 70, height, borderColor: ink, borderWidth: 1, color: wood });
    third.drawText(String(count), { x: x + 30, y: floor + height + 5, size: 9, font: regular, color: ink });
    third.drawText(`Room ${room + 1}`, { x: x + 20, y: floor - 14, size: 9, font: regular, color: muted });
  });
  third.drawLine({ start: { x: 48, y: floor }, end: { x: 547, y: floor }, thickness: 1.5, color: ink });
});

const fourth = doc.addPage([842, 595]);
fourth.drawText('Appendix B · Box list', { x: 48, y: 540, size: 20, font: bold, color: ink });
const header = ['Box', 'Room', 'Contents', 'Weight', 'Day', 'Checked'];
const contents = ['Files', 'Monitors', 'Books', 'Cables', 'Kitchen', 'Lamps'];
for (let r = 0; r < 18; r += 1) {
  const y = 500 - r * 24;
  const row = r === 0 ? header : [`Box ${r}`, `Room ${1 + (r % 4)}`, contents[r % 6], `${(6 + (r * 13) % 11).toFixed(1)} kg`, r % 3 ? 'Friday' : 'Saturday', r % 4 ? 'yes' : 'twice'];
  if (r) fourth.drawLine({ start: { x: 48, y: y + 16 }, end: { x: 794, y: y + 16 }, thickness: 0.5, color: line });
  row.forEach((cell, c) => fourth.drawText(cell, { x: 48 + c * 125, y, size: 10, font: r ? regular : bold, color: r && cell === 'twice' ? red : ink }));
}

await writeFile(new URL('./smoke.pdf', import.meta.url), await doc.save({ useObjectStreams: false }));
console.log('smoke.pdf written');
