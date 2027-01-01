import { scene } from '../lib/paper.mjs';
import config from '../../site.config.mjs';
import { escapeHtml, productMark, status } from '../lib/html.mjs';
import { featureRow } from '../lib/media.mjs';

// Every statement here is in CLAIMS.md (rows P01–P40).
export function render({ media }) {
  const name = config.products.projects;
  return {
    current: 'projects',
    product: 'projects',
    path: '/projects/',
    og: 'ogProjects',
    title: 'Projects for Microsoft 365',
    description: 'berg:work Projects organises Microsoft 365 by project: files, mail, tasks, Teams chat, calendar, contacts, notes and time tracking in one app for Windows, macOS, Linux and Android.',
    body: `<header class="page-band illustrated">
      <div>
        ${productMark('projects', 'large')}
        <p class="kicker kicker--name">${escapeHtml(name)}</p>
        <h1>Microsoft 365 <em>by project</em></h1>
        <p>A desktop and Android app for offices working with Microsoft 365. Select a project in the sidebar, and the tabs across the top show only the files, emails, tasks, chats, calendar entries, contacts, notes and reports for that project. Your emails, files and chats stay in Microsoft 365.</p>
        <p class="band-note">${status('Early version')} <span>Windows, macOS, Linux and Android.</span></p>
        <p class="band-actions"><a class="button" href="/download/projects/">Download Projects</a> <a class="button button--cream" href="${escapeHtml(config.projectsPreview('en'))}">Open web demo</a></p>
      </div>
      ${scene('projects')}
    </header>

    <section class="showcase ruled-section" aria-labelledby="projects-idea-title">
      <div class="section-heading">
        <p class="kicker">Overview</p>
        <h2 id="projects-idea-title">Every tool filtered to one project</h2>
      </div>
      ${featureRow(media.get('projects-take'), 'One window instead of four apps', `<p>In standard Microsoft 365, work is split by tool: emails sit in Outlook, documents in SharePoint, tasks in Planner and messages in Teams. berg:work Projects groups these tools by project. Selecting a project on the left filters every tab at the top to that job.</p>
        <p>Above the project list, two top-level views show your personal workspace across all projects and the company overview with all projects, people and templates.</p>`)}
    </section>

    <section class="feature-section ruled-section" aria-labelledby="projects-features-title">
      <div class="section-heading">
        <p class="kicker">From the web demo</p>
        <h2 id="projects-features-title">What comes with every project</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(media.get('projects-overview'), 'Project list', `<p>The company overview displays every project with its number, status, progress, open tasks, project lead, team and due date. Every folder inside your project storage automatically appears as a project under its folder name.</p>`)}
        ${featureRow(media.get('projects-files'), 'Project files', `<p>Direct access to each project folder in SharePoint or OneDrive, and on desktop computers also on network drives. Templates create a consistent subfolder structure for new projects.</p>`)}
        ${featureRow(media.get('projects-intake'), 'Project email', `<p>The counter beside your name shows unassigned incoming mail. Assigning an email to a project moves the whole conversation into that project’s Mail tab so the team can read and reply. Mark an item as “Only for me” to keep it private.</p>
          <p>Personal and shared mailboxes such as info@ work side by side, while all emails remain in Outlook.</p>`)}
        ${featureRow(media.get('projects-tasks'), 'Tasks and boards', `<p>Organise tasks in a board or table view with your company’s own status columns, checklists, due dates and assignees. Tasks sync with Microsoft Planner for work accounts, or Microsoft To Do for personal accounts.</p>`)}
        ${featureRow(media.get('projects-chat'), 'Teams chat', `<p>Read and send messages, mentions, reactions and threaded replies directly in the project’s Microsoft Teams channel. With administrator approval, new projects automatically get their own channel.</p>`)}
        ${featureRow(media.get('projects-calendar'), 'Calendar and time tracking', `<p>Shows the project’s Outlook appointments alongside logged working hours when your office enables the optional time clock.</p>`)}
        ${featureRow([media.get('projects-contacts'), media.get('projects-notes')], 'Contacts and notes', `<p>Assign contacts to a project by configurable roles such as client, partner, invoice recipient or supplier. Project notes are stored as OneNote pages.</p>`)}
        ${featureRow(media.get('projects-insights'), 'Hours and budget', `<p>Optional analytics summarise logged hours per task and week, budget usage and unbilled amounts based on recorded working time.</p>`)}
        ${featureRow(media.get('projects-drag'), 'Drag and drop between tabs', `<p>Drag a file onto the Mail tab to attach it to a new email, or drag an email onto Tasks to create a task. Press <kbd>Ctrl</kbd> <kbd>K</kbd> to search across projects, emails, files and commands, or open the context menu on any row.</p>`)}
      </div>
    </section>

    <section class="feature-section ruled-section" aria-labelledby="projects-setup-title">
      <div class="section-heading">
        <p class="kicker">Onboarding</p>
        <h2 id="projects-setup-title">Quick setup with templates</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(media.get('projects-setup'), 'Office templates', `<p>Choose a template such as General or Agency. You can also start without one. The preview shows the status workflow, project properties, folder structure, numbering format and active modules. Storage, team and modules are configured step by step.</p>
          <p>Initial setup takes about three minutes. Every step can be skipped, and all settings remain editable afterwards.</p>`)}
      </div>
    </section>

    <section class="commitments ruled-section" aria-labelledby="projects-m365-title">
      <div class="section-heading">
        <p class="kicker">Microsoft 365</p>
        <h2 id="projects-m365-title">Emails and files stay in Microsoft 365</h2>
        <p>berg:work Projects works directly with your existing Microsoft 365 instead of moving your office into a second cloud.</p>
      </div>
      <div class="commitment-grid">
        <article><h3>No berg:work server</h3><p>The app communicates directly with Microsoft 365. Emails stay in Outlook, files in OneDrive and SharePoint, chats in Teams, tasks in Planner and notes in OneNote. Project details, settings and time records are stored as files inside your Microsoft 365 as well. No berg:work account is needed.</p></article>
        <article><h3>Single admin approval</h3><p>The app requests all needed permissions once. An administrator can approve it for the entire organisation so no further consent prompts follow. In a small company, you can approve it yourself while signing in.</p></article>
        <article><h3>Documentation for IT</h3><p>Every permission, its reason, the approval steps and how to revoke access are listed on one page: <a href="/projects/it/">Information for IT</a>. The app links to the same guide and provides the approval URL.</p></article>
        <article><h3>Local and demo mode</h3><p>Start locally with the OneDrive folder on your computer, or try the sample office first. Signing in to Microsoft 365 later adds mail, calendar, Teams and cloud storage.</p></article>
        <article><h3>Work and personal accounts</h3><p>Personal Microsoft accounts support personal mail, calendar, files and To Do. Microsoft Teams, shared mailboxes and SharePoint require a work account.</p></article>
        <article><h3>English and German</h3><p>The interface follows your operating system language in English or German.</p></article>
      </div>
    </section>

    <section class="feature-section ruled-section" aria-labelledby="projects-privacy-title">
      <div class="section-heading">
        <p class="kicker">Network and storage</p>
        <h2 id="projects-privacy-title">Connections and local data</h2>
      </div>
      <ul class="plain-list">
        <li><strong>Microsoft 365:</strong> Sign-in goes to login.microsoftonline.com, and data syncs through Microsoft Graph, SharePoint and OneDrive, the same services used by Outlook and Teams.</li>
        <li><strong>Update checks:</strong> On desktop, the app periodically fetches a small version file from updates.bergwork.app (delivered by Cloudflare). Like any web server, Cloudflare sees your IP address. No project or Microsoft 365 data is transmitted.</li>
        <li><strong>No telemetry:</strong> There are no analytics, crash reports or ads. Refresh tokens stay in the system credential store (Windows Credential Manager or Linux Secret Service), never as plain text on disk.</li>
        <li><strong>Local working copy:</strong> The app keeps a working copy in its local data folder with hourly backups and an additional backup before every update.</li>
        <li><strong>For AI assistants and scripts:</strong> An optional local interface (REST and MCP) runs only on your device (127.0.0.1) for Claude Code, Codex, Claude Desktop and VS Code. It is off by default and asks before making changes unless configured otherwise.</li>
      </ul>
    </section>

    <section class="planned-panel" aria-labelledby="projects-updates-title">
      <div><p class="kicker">Updates</p><h2 id="projects-updates-title">Updates right in the app</h2></div>
      <div>
        <p>When a new version is out, “Update ready – restart” appears in the title bar. Click it to see what is new and start the update from there. Your data is backed up first.</p>
        <p>This works on Windows and with the Linux AppImage. For the .deb package, get the new version from the <a href="/download/projects/">download page</a>.</p>
      </div>
    </section>

    <section class="limitations ruled-section" aria-labelledby="projects-notes-title">
      <div class="section-heading">
        <p class="kicker">Current status</p>
        <h2 id="projects-notes-title">What to keep in mind</h2>
      </div>
      <ul class="plain-list plain-list--compact">
        <li><strong>Early release:</strong> The app is under active development and receives regular updates directly inside the app.</li>
        <li><strong>Windows SmartScreen:</strong> The Windows installer is not code-signed yet. SmartScreen warns once (“More info” › “Run anyway”), and Windows Smart App Control blocks unsigned installers. See the <a href="/download/projects/">download page</a> for step-by-step instructions.</li>
        <li><strong>Microsoft sign-in:</strong> During consent, Microsoft currently displays the publisher as “unverified”.</li>
        <li><strong>Supported systems:</strong> 64-bit Windows, macOS (Intel and Apple chips, tested on macOS 15), 64-bit Linux (x86-64) and Android. There is no iPhone version.</li>
      </ul>
    </section>

    <section class="cta-band" aria-labelledby="projects-cta-title">
      <h2 id="projects-cta-title">Try berg:work Projects</h2>
      <p>Explore the sample office in your browser, with no installation or sign-in required.</p>
      <div class="cta-actions">
        <a class="button" href="${escapeHtml(config.projectsPreview('en'))}">Open web demo</a>
        <a class="button button--cream" href="/download/projects/">Download Projects</a>
      </div>
    </section>`,
  };
}
