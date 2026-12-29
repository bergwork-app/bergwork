export default {
  siteName: 'berg:work',
  siteUrl: 'https://bergwork.app',
  contactEmail: 'info@bergwork.app',
  theme: {
    paper: '#f8f7f4',
    ink: '#1b1a18',
  },
  // Use the same general office for the embedded demo, direct links and download fallback.
  projectsPreview: (lang) => `/demo/projects/?seed=allgemein&lang=${lang}`,
  // The source code is public since 2026-12-29: source-available under BSL 1.1, so never call it Open Source. The address of the
  // repository adds the GitHub link to the right of the header (Florian, 2026-12-28), the link and the licence in plain words to
  // the footer and the download pages, and lets search engines find /license/. Who pays and who does not is on /pricing/.
  publicSource: { repository: 'https://github.com/bergwork-app/bergwork', get on() { return Boolean(this.repository); } },
  products: {
    projects: 'berg:work Projects',
    pdf: 'berg:work PDF', // CONFIRM: working product name.
    image: 'berg:work Image', // CONFIRM: working product name.
  },
};
