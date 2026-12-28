/**
 * Fernwork — shared custom-dropdown helper for viewer toolbars.
 *
 * Encapsulates the "click-to-toggle, click-outside-to-close, only-one-
 * open" behaviour of the toolbar dropdowns shared by the DXF / Shape /
 * IFC / STL viewers, plus the iOS Safari "portal to body" workaround
 * for `position: fixed` menus that would otherwise be clipped by an
 * ancestor's stacking context (see comment block in `init`).
 *
 * Markup contract — each dropdown lives inside the host container and
 * looks like:
 *
 *   <div class="xv-dd" data-dd="tool">
 *     <button type="button" class="xv-dd-trigger" aria-haspopup="menu" aria-expanded="false">
 *       <span class="xv-dd-label">Pan</span><svg class="xv-dd-chev">…</svg>
 *     </button>
 *     <div class="xv-dd-menu" role="menu" hidden>
 *       <button class="xv-dd-item" role="menuitemradio" data-value="pan">…</button>
 *       …
 *     </div>
 *   </div>
 *
 * Returns an API exposing per-dropdown lookup, label/active-state
 * setters, a close-all and a teardown for tests / hot-reload.
 *
 * Why a shared helper: the original implementation lived inline in
 * vector-viewer.js. Once IFC and STL needed the same dropdown UX it
 * was copy/paste or extract — extract is cheaper and guarantees the
 * three viewers behave identically (Esc-to-close, scroll closes the
 * open menu, etc.).
 */

/**
 * Initialise dropdowns for every `.xv-dd` element inside `container`.
 *
 * @param {HTMLElement} container — viewer root; the only element we'll touch.
 * @returns {{
 *   getMenu: (name: string) => HTMLElement | null,
 *   getDd:   (name: string) => HTMLElement | null,
 *   setLabel:(name: string, text: string) => void,
 *   setActive:(name: string, value: string) => void,
 *   setItemDisabled:(name: string, predicate: (item: HTMLElement) => boolean, disabled: boolean) => void,
 *   closeAll: () => void,
 *   destroy:  () => void
 * }}
 */
export function setupViewerDropdowns(container) {
  const allDds = Array.from(container.querySelectorAll('.xv-dd'));

  // Portal each menu to <body>.
  // iOS Safari has a long-standing quirk where `position: fixed` doesn't
  // escape ancestors that establish a stacking context via `transform`,
  // `filter`, `backdrop-filter`, `will-change`, `contain`, or
  // `-webkit-overflow-scrolling: touch`. The menu ends up rendered under
  // the page header / sidebar instead of on top of everything. Moving
  // the menu to be a direct child of <body> sidesteps every possible
  // offending ancestor. Chromium follows the spec and renders `fixed`
  // correctly without the portal, but doing it on every browser keeps
  // behaviour uniform across viewers.
  //
  // We stash the menu reference on the .xv-dd container as `_menu` so
  // every helper below can reach it after the DOM move (querySelector
  // through the .xv-dd container would no longer find it).
  for (const dd of allDds) {
    const menu = dd.querySelector(':scope > .xv-dd-menu');
    if (!menu) continue;
    dd._menu = menu;
    document.body.appendChild(menu);
  }

  function closeAll(except) {
    for (const dd of allDds) {
      if (dd === except) continue;
      const m = dd._menu;
      const t = dd.querySelector(':scope > .xv-dd-trigger');
      if (m) {
        m.hidden = true;
        // Drop the inline coords we set on open so the next open
        // recomputes them fresh (handles toolbar scroll, page resize,
        // device-rotation between opens).
        m.style.top = '';
        m.style.left = '';
      }
      if (t) t.setAttribute('aria-expanded', 'false');
      dd.classList.remove('open');
    }
  }

  // Place the menu under its trigger using viewport-relative coords.
  // The menu uses `position: fixed` and lives in <body>, so we feed
  // it the trigger's screen coords each time it opens.
  function positionMenu(trigger, menu) {
    const r = trigger.getBoundingClientRect();
    // First pass: hint at a position so we can measure the menu's
    // own width correctly (offsetWidth needs the element to be
    // displayed somewhere on screen).
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.left = `${Math.round(r.left)}px`;
    const menuW = menu.offsetWidth;
    const menuH = menu.offsetHeight;
    const margin = 8;
    let left = r.left;
    if (left + menuW > window.innerWidth - margin) {
      left = window.innerWidth - menuW - margin;
    }
    if (left < margin) left = margin;
    let top = r.bottom + 4;
    // If the menu would clip the bottom of the viewport, flip it
    // above the trigger instead. Better than a clipped menu the user
    // can't scroll through.
    if (top + menuH > window.innerHeight - margin && r.top - menuH - 4 > margin) {
      top = r.top - menuH - 4;
    }
    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
  }

  function open(dd) {
    closeAll(dd);
    const m = dd._menu;
    const t = dd.querySelector(':scope > .xv-dd-trigger');
    if (!m || !t) return;
    m.hidden = false;
    t.setAttribute('aria-expanded', 'true');
    dd.classList.add('open');
    // Position after un-hiding so offsetWidth/offsetHeight read non-zero.
    positionMenu(t, m);
  }

  for (const dd of allDds) {
    const trigger = dd.querySelector(':scope > .xv-dd-trigger');
    if (!trigger || !dd._menu) continue;
    trigger.addEventListener('click', () => {
      if (dd.classList.contains('open')) closeAll();
      else open(dd);
    });
  }

  // "Click outside" closes everything. Since menus now live in
  // <body>, we need to also recognise clicks inside `.xv-dd-menu`
  // as in-menu (they're no longer descendants of `.xv-dd`).
  function onDocClick(e) {
    if (e.target.closest && (e.target.closest('.xv-dd') || e.target.closest('.xv-dd-menu'))) return;
    closeAll();
  }
  function onKeydown(e) {
    if (e.key === 'Escape') closeAll();
  }
  // Reposition / close the open dropdown on layout shifts. The menu
  // is position:fixed so it doesn't move with the trigger when the
  // toolbar scrolls horizontally or the user resizes the window —
  // simplest fix is to just close it; the user is clearly interacting
  // with something else if they're scrolling/resizing mid-menu.
  function onLayoutShift() {
    if (allDds.some((d) => d.classList.contains('open'))) closeAll();
  }
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onLayoutShift);
  window.addEventListener('scroll', onLayoutShift, true); // capture to catch toolbar scroll

  function getDd(name)   { return container.querySelector(`.xv-dd[data-dd="${name}"]`); }
  function getMenu(name) { const d = getDd(name); return d ? d._menu : null; }

  function setLabel(name, text) {
    const dd = getDd(name);
    if (!dd) return;
    const lbl = dd.querySelector('.xv-dd-label');
    if (lbl) lbl.textContent = text;
  }
  function setActive(name, value) {
    const dd = getDd(name);
    if (!dd || !dd._menu) return;
    // Query the menu itself (now portaled to <body>), not the .xv-dd
    // container — items live inside the menu only.
    dd._menu.querySelectorAll('.xv-dd-item[data-value]').forEach((it) => {
      const on = it.dataset.value === value;
      it.classList.toggle('active', on);
      if (it.getAttribute('role') === 'menuitemradio') {
        it.setAttribute('aria-checked', on ? 'true' : 'false');
      }
    });
  }
  function setItemDisabled(name, predicate, disabled) {
    const menu = getMenu(name);
    if (!menu) return;
    menu.querySelectorAll('.xv-dd-item').forEach((el) => {
      if (!predicate(el)) return;
      el.classList.toggle('disabled', !!disabled);
      el.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    });
  }

  function destroy() {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKeydown);
    window.removeEventListener('resize', onLayoutShift);
    window.removeEventListener('scroll', onLayoutShift, true);
    // Move portaled menus back to their owners so a re-init starts clean.
    for (const dd of allDds) {
      if (dd._menu && dd._menu.parentElement === document.body) {
        dd.appendChild(dd._menu);
      }
    }
  }

  return { getMenu, getDd, setLabel, setActive, setItemDisabled, closeAll, destroy };
}

/**
 * Inline SVG for the chevron used in every dropdown trigger. Inlined
 * (not via CSS background-image) so it inherits currentColor and
 * shrinks/grows with the surrounding font size.
 */
export const CHEV_SVG = `<svg class="xv-dd-chev" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
