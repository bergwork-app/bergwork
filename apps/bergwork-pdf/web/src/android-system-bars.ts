/** Both surfaces are opaque. WebView serializes their computed sRGB colours as rgb(r, g, b). */
function rgb(color: string) {
  const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color);
  return match ? (Number(match[1]) << 16) | (Number(match[2]) << 8) | Number(match[3]) : undefined;
}

export function systemBarColors(host: HTMLElement, style = getComputedStyle) {
  const title = host.querySelector<HTMLElement>('.bw-titlebar');
  const editor = host.querySelector('.oo-pdf-shell');
  const work = rgb(style(editor ?? host).backgroundColor);
  const fullscreen = host.ownerDocument.fullscreenElement;
  // A full-window editor can cover the title without removing it from the layout.
  const visible = title?.offsetHeight && (!fullscreen || fullscreen.contains(title)) && editor?.getBoundingClientRect().top !== 0;
  const top = visible ? rgb(style(title).backgroundColor) : work;
  return work !== undefined && top !== undefined ? [top, work] as const : undefined;
}

/** One host per WebView. The design base applies both manual and system changes to <html>. */
export function followSystemBars(host: HTMLElement) {
  const activity = globalThis.BergworkActivity;
  if (!activity) return;
  let last: readonly number[] | undefined;
  const update = () => {
    const colors = systemBarColors(host);
    if (!colors || (colors[0] === last?.[0] && colors[1] === last[1])) return;
    activity.setSystemBars(...colors);
    last = colors;
  };
  new MutationObserver(update).observe(document.documentElement, { attributeFilter: ['class', 'data-theme', 'data-look'] });
  const sizes = new ResizeObserver(update);
  const title = host.querySelector('.bw-titlebar');
  if (title) sizes.observe(title);
  const stage = host.querySelector('.bw-stage');
  if (stage) new MutationObserver(() => {
    const editor = stage.querySelector('.oo-pdf-shell');
    if (editor) sizes.observe(editor);
    update();
  }).observe(stage, { childList: true });
  document.addEventListener('fullscreenchange', update);
  update();
}
