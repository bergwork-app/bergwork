// Startseite: nur Bedienung. Das HTML kommt fertig aus dem Bau (src/home/render.mjs); Texte zum Umschalten stehen in
// data-on/data-off der Knöpfe. Keine Inline-Styles (CSP): Werte werden über element.style gesetzt.
(() => {
  const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const root = document.documentElement;
  if (/[?&]static=1/.test(location.search)) root.classList.add('static');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  root.classList.add('interactive-home');
  const label = (btn, on) => { btn.textContent = on ? btn.dataset.on : btn.dataset.off; };

  // Die Szene: der Knopf am Film von Projects hält alles an, was sich von selbst bewegt; außerhalb des Bildes ruht es ohnehin. Der Zeiger
  // verschiebt die Lagen ein wenig gegeneinander.
  const hero = $('.hero'), hold = $('.hold'), take = $('#projects .clip video');
  hold.hidden = reduced.matches;
  reduced.addEventListener('change', () => { hold.hidden = reduced.matches; });
  hold.addEventListener('click', () => {
    const held = hero.classList.toggle('held');
    hold.dataset.state = held ? 'paused' : 'playing';
    hold.setAttribute('aria-label', held ? hold.dataset.on : hold.dataset.off);
    // site.js spielt den Film, solange er im Bild und nicht von Hand angehalten ist.
    take.dataset.userPaused = held ? 'true' : '';
    const box = take.getBoundingClientRect();
    if (held) take.pause(); else if (box.top < innerHeight && box.bottom > 0) take.play().catch(() => {});
  });
  new IntersectionObserver(([entry]) => hero.classList.toggle('away', !entry.isIntersecting)).observe(hero);
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    hero.addEventListener('pointermove', (e) => { if (!reduced.matches && !hero.classList.contains('held')) $('.art', hero).style.setProperty('--look', (e.clientX / innerWidth * 2 - 1).toFixed(2)); });
  }

  // Die Reiter der Beispielmappe bedienen denselben Satz Ansichten wie das Schichtenmodell.
  const binder = $('.binder');
  const sample = $('.sample', binder);
  for (const button of $$('button[data-open]')) button.disabled = false;
  for (const tab of $$('.tabs button', binder)) {
    tab.addEventListener('click', () => {
      for (const button of $$('.tabs button', binder)) button.setAttribute('aria-pressed', String(button === tab));
      for (const panel of $$('[data-id]', binder)) panel.hidden = panel.dataset.id !== tab.dataset.tab;
      if (!reduced.matches && !root.classList.contains('static')) sample.animate([{ transform: 'perspective(900px) rotateX(-15deg)', transformOrigin: '50% 0', opacity: .7 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'ease-out' });
    });
  }

  /* ---- Anfang: das Projekt auseinandernehmen und wieder zusammensetzen ---- */
  {
    const stack = $('#pstack'), rig = $('#prig'), rows = $('#prows'), hint = $('#phint'), flatBtn = $('#pflat');
    let flat = true, turn = 0, used = false;
    // Die übrigen Vollbilder sind erst beim Öffnen des Modells nötig.
    const load = (im) => { if (im.dataset.src) { im.src = im.dataset.src; delete im.dataset.src; } };
    const show = (id) => {
      $$('.base img', rig).forEach((im) => { if (im.dataset.t === id) load(im); im.classList.toggle('on', im.dataset.t === id); });
      for (const row of $$('.lrow', rows)) {
        const selected = flat && row.dataset.t === id;
        row.classList.toggle('on', selected);
        row.setAttribute('aria-pressed', String(selected));
      }
      for (const hot of $$('.hot', rig)) hot.setAttribute('aria-pressed', String(hot.dataset.t === id));
      stack.dataset.tab = id;
    };
    const hl = (id) => {
      if (flat) id = '';
      stack.classList.toggle('dim', !!id);
      $$('.glass', rig).forEach((s) => s.classList.toggle('hl', s.dataset.t === id));
      $$('.lrow', rows).forEach((r) => r.classList.toggle('hl', r.dataset.t === id));
    };
    const setFlat = (f) => {
      flat = f; hl('');
      stack.classList.toggle('flat', f); stack.style.setProperty('--k', f ? 0 : 1); label(flatBtn, !f);
      hint.classList.toggle('off', !f || used);
      $$('.hot', rig).forEach((b) => { b.disabled = !f; b.tabIndex = f ? 0 : -1; });
      show(stack.dataset.tab || 'files');
    };
    rows.addEventListener('pointerover', (e) => { const r = e.target.closest('.lrow'); if (r) hl(r.dataset.t); });
    rows.addEventListener('pointerleave', () => hl(''));
    rows.addEventListener('click', (e) => { const r = e.target.closest('.lrow'); if (!r) return; stack.dataset.tab = r.dataset.t; used = true; setFlat(true); });
    rig.addEventListener('pointerover', (e) => { const s = e.target.closest('.glass'); if (s) hl(s.dataset.t); });
    rig.addEventListener('pointerleave', () => hl(''));
    rig.addEventListener('click', (e) => {
      const b = e.target.closest('.hot'), s = e.target.closest('.glass');
      if (b) { used = true; hint.classList.add('off'); show(b.dataset.t); } else if (s && !flat) { stack.dataset.tab = s.dataset.t; setFlat(true); }
    });
    flatBtn.addEventListener('click', () => setFlat(!flat));
    $('#pspin').addEventListener('click', () => { turn = (turn + 1) % 3; stack.style.setProperty('--rz', ['-32deg', '28deg', '-10deg'][turn]); if (flat) setFlat(false); });
    // Der Stapel sitzt in einem Dialog. Erst nach showModal() ist seine Breite bekannt.
    const fit = () => {
      if (innerWidth <= 820) {
        // The turned sheet is wider than its face. Keep its outer corners inside the dialog.
        stack.style.setProperty('--as', Math.min(1, stack.clientWidth / 385).toFixed(3));
        stack.style.setProperty('--fs', Math.min(1.25, stack.clientWidth / 310).toFixed(3));
        return;
      }
      const s = Math.max(0.72, Math.min(1.16, (innerHeight - 140) / 620, stack.clientWidth / 740));
      stack.style.setProperty('--as', s.toFixed(3)); stack.style.setProperty('--fs', Math.min(1.28, 1.28 * s, stack.clientWidth / 620).toFixed(3));
    };
    const dialog = $('#model');
    addEventListener('resize', () => { if (dialog.open) fit(); });
    sample.addEventListener('click', () => {
      dialog.showModal();
      dialog.scrollTop = 0;
      fit();
      stack.dataset.tab = $('.tabs [aria-pressed="true"]', binder).dataset.tab;
      $$('.base img', rig).forEach(load);
      setFlat(false);
    });
  }

  // Auf dem Telefon nutzt die echte App den ganzen Bildschirm. Bei großen Fenstern bleibt sie eingebettet.
  const frame = $('#liveframe');
  for (const opener of $$('[data-open]')) {
    if (opener === sample) continue;
    opener.addEventListener('click', (event) => {
      const dialog = document.getElementById(opener.dataset.open);
      if (dialog.id === 'live') {
        if (innerWidth <= 820 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (!frame.hasAttribute('src')) frame.src = frame.dataset.src;
      }
      dialog.showModal();
    });
  }
  for (const dialog of $$('dialog')) {
    $('[data-close]', dialog).addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => $('video', dialog)?.pause());
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
  }

  /* ---- „Move anything“: die Überschrift lässt sich selbst greifen ---- */
  for (const el of $$('.grab')) {
    let d = null, x = 0, y = 0;
    el.addEventListener('pointerdown', (e) => { d = { px: e.clientX - x, py: e.clientY - y }; el.setPointerCapture(e.pointerId); el.classList.add('held'); e.preventDefault(); });
    el.addEventListener('pointermove', (e) => { if (!d) return; x = e.clientX - d.px; y = e.clientY - d.py; el.style.transform = `translate(${x}px, ${y}px)`; el.classList.add('moved'); });
    const up = () => { if (!d) return; d = null; el.classList.remove('held'); };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('dblclick', () => { x = y = 0; el.style.transform = ''; el.classList.remove('moved'); });
  }
})();
