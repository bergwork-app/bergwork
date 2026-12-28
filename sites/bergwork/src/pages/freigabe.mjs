// Return page after a Microsoft 365 admin consent for berg:work Projects (the link the app gives to IT).
// Microsoft redirects to https://bergwork.app/freigabe with ?admin_consent=True&tenant=… or ?error=…&error_description=….
// worker.js switches on the matching block and fills in the tenant and Microsoft's message, escaped – so the page works
// without JavaScript and under the site's strict CSP. Not indexed.
export function render() {
  return {
    current: 'freigabe',
    path: '/freigabe/',
    noindex: true,
    title: 'Approval for berg:work Projects',
    description: 'Result of the Microsoft 365 approval for berg:work Projects.',
    body: `<section class="message-page consent-page">
<p class="kicker">berg:work Projects · Microsoft 365</p>
<div data-consent="none">
<h1>Approval for Projects.</h1>
<p>Microsoft redirects here after an administrator approves berg:work Projects in Microsoft 365. This page was opened without a consent result.</p>
<p>If you just completed the approval, select <strong>Check again</strong> in the app.</p>
</div>
<div data-consent="ok" hidden>
<h1>Approval granted.</h1>
<p>berg:work Projects is now approved for your Microsoft 365 tenant. You can close this browser tab.</p>
<p>Anyone waiting in the app can select <strong>Check again</strong>. All other users do not need to take action; the app picks up the approval on its next sync.</p>
<p class="consent-detail" data-consent-tenant hidden>Tenant <code></code></p>
</div>
<div data-consent="error" hidden>
<h1>Approval not granted.</h1>
<p>No changes were made in your Microsoft 365 tenant.</p>
<p>This usually happens when the dialog was cancelled or the signed-in account lacks admin rights. Granting approval requires a Global Administrator or Privileged Role Administrator. Open the link from the app again with an admin account, or forward it to your IT team.</p>
<p class="consent-detail consent-detail--error" data-consent-message hidden>Message from Microsoft <code></code></p>
</div>
<p class="band-actions"><a class="button" href="/projects/">Open berg:work Projects page</a></p>
</section>`,
  };
}
