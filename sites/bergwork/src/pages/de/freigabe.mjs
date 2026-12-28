// Rücksprungseite nach der Microsoft-365-Administratorzustimmung für berg:work Projects (Link aus der App für die IT).
// Microsoft leitet nach https://bergwork.app/freigabe mit ?admin_consent=True&tenant=… bzw. ?error=…&error_description=….
// worker.js schaltet den passenden Block ein und setzt Mandant und Microsofts Meldung maskiert ein – ohne JavaScript,
// passend zur strengen CSP. Nicht indexiert.
export function render() {
  return {
    current: 'freigabe',
    lang: 'de',
    path: '/de/freigabe/',
    noindex: true,
    title: 'Freigabe für berg:work Projects',
    description: 'Ergebnis der Microsoft-365-Freigabe für berg:work Projects.',
    body: `<section class="message-page consent-page">
<p class="kicker">berg:work Projects · Microsoft 365</p>
<div data-consent="none">
<h1>Freigabe für Projects.</h1>
<p>Microsoft leitet auf diese Seite weiter, nachdem ein Administrator berg:work Projects in Microsoft 365 freigegeben hat. Die Adresse wurde ohne Ergebnis aufgerufen.</p>
<p>Wenn du die Freigabe gerade abgeschlossen hast, wähle in der App <strong>Neu prüfen</strong>.</p>
</div>
<div data-consent="ok" hidden>
<h1>Freigabe erteilt.</h1>
<p>berg:work Projects ist jetzt für euren Microsoft-365-Mandanten freigegeben. Du kannst diesen Tab schließen.</p>
<p>Wer in der App auf die Freigabe wartet, klickt auf <strong>Neu prüfen</strong>. Alle anderen müssen nichts tun; die App übernimmt die Freigabe beim nächsten Abgleich.</p>
<p class="consent-detail" data-consent-tenant hidden>Mandant <code></code></p>
</div>
<div data-consent="error" hidden>
<h1>Freigabe nicht erteilt.</h1>
<p>In eurem Microsoft-365-Mandanten wurde nichts geändert.</p>
<p>Meist wurde der Vorgang abgebrochen oder dem Konto fehlen die nötigen Rechte. Für die Freigabe wird ein Globaler Administrator oder ein Administrator für privilegierte Rollen benötigt. Öffne den Link aus der App erneut mit einem Admin-Konto oder leite ihn an eure IT weiter.</p>
<p class="consent-detail consent-detail--error" data-consent-message hidden>Meldung von Microsoft <code></code></p>
</div>
<p class="band-actions"><a class="button" href="/de/projects/">Zur Seite von berg:work Projects</a></p>
</section>`,
  };
}
