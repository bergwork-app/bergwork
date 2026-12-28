// Judges the pictures of a line after an edit (test/e2e/pdf-text-edit-picture-series.spec.ts). A frame is `alt` (the line as before the
// edit), `falsch` (neither the old nor the final line) or `richtig` (the final line). Pure, so the unit test can play it through.

/** Pixels of two equal sized pictures ({ w, h, g }: grey values) that differ by more than 40 of 255. */
export function differing(a, b) {
  if (a.w !== b.w || a.h !== b.h) return Infinity;
  let count = 0;
  for (let i = 0; i < a.g.length; i += 1) if (Math.abs(a.g[i] - b.g[i]) > 40) count += 1;
  return count;
}

/**
 * frames: [{ from, to, off, moved, quiet }] in ms after the click beside; off: pixels away from the final picture, moved: from the old one,
 * quiet: the editor reported nothing pending before and after the picture.
 */
export function judgeSeries(frames, same = 20) {
  const kinds = frames.map(frame => (frame.off <= same ? 'richtig' : frame.moved <= same ? 'alt' : 'falsch'));
  const lastWrong = kinds.findLastIndex(kind => kind !== 'richtig');
  const until = kind => Math.round(frames.reduce((sum, frame, i) => sum + (kinds[i] === kind ? (frames[i + 1]?.from ?? frame.to) - frame.from : 0), 0));
  const lies = frames.filter((frame, i) => kinds[i] === 'falsch' && frame.quiet);
  return {
    kinds,
    /** From when on the picture is right and stays so; null: not within the time. */
    richtig_ab: lastWrong === frames.length - 1 ? null : lastWrong < 0 ? 0 : Math.round(frames[lastWrong + 1].from),
    falsch_ms: until('falsch'), alt_ms: until('alt'),
    /** Frames that showed something wrong while the editor reported nothing pending. */
    fertig_aber_falsch: lies.length, fertig_aber_falsch_von_bis: lies.length ? [Math.round(lies[0].from), Math.round(lies.at(-1).to)] : null,
  };
}

/** The runs of one or two states as a table: per line and operation every single run, because the slowest one is what a person remembers. */
export function seriesTable(states) {
  const names = states.length > 1 ? ['vorher ', 'nachher'] : ['Lauf   '], keys = [...new Set(states.flat().map(run => `${run.line} ${run.op}`))];
  const seconds = value => (value === null ? 'nie' : (value / 1000).toFixed(1));
  return keys.flatMap(key => [key, ...states.map((runs, i) => {
    const own = runs.filter(run => `${run.line} ${run.op}` === key), good = own.filter(run => !run.fehlt), odd = own.length - good.length;
    if (!good.length) return `  ${names[i]}  nicht gemessen (${own.map(run => run.fehlt).join(', ') || 'kein Lauf'})`;
    return `  ${names[i]}  richtiges Bild nach ${good.map(run => seconds(run.richtig_ab)).join(' / ')} s   falsches Bild ${good.map(run => seconds(run.falsch_ms)).join(' / ')} s   fertig gemeldet, aber falsch: ${
      good.map(run => (run.fertig_aber_falsch ? `${seconds(run.fertig_aber_falsch_von_bis[0])}–${seconds(run.fertig_aber_falsch_von_bis[1])} s` : 'nein')).join(' / ')}   übernommen nach ${good.map(run => seconds(run.uebernommen_ms ?? null)).join(' / ')} s, gespeichert in ${good.map(run => seconds(run.speichern_ms ?? null)).join(' / ')} s${
      good.some(run => !run.wie_gespeichert) ? '   Endbild anders als gespeichert' : ''}${good.some(run => !run.beendet) ? '   nicht zur Ruhe gekommen' : ''}${odd ? `   ${odd} nicht gemessen` : ''}`;
  })]).join('\n');
}
