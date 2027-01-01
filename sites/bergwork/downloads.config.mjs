// The products and platforms on the download pages (Florian, 2026-12-22: the newest releases go on the page).
//
// Which version there is, and whether there is one at all, comes from the update server alone: worker.js reads the stable
// channel of the product and shows either the download or “coming soon”. A new feed needs no change here.
// `open: false` takes a platform off the page even if its feed exists (the brake for a bad release).
// `published` lists the packages that are known to be out. It counts only while the update server does not answer: then
// these keep their link and every other package says “coming soon”. Add a platform after its first release.
// The overview and the text of the PDF page follow the same list: a platform that is not in it is “coming soon”.
//
// Never point this at the test channel: an installed app fetches its updates from the channel it was built for.
//
// `updates` is the folder of the product on the update server (packages/desktop-release): <updates>/latest.json, the
// version's SHA256SUMS next to its files. Android has no updater; its APKs have their own list (`android`).
// The Mac packages have their own folder (`mac`, packages/desktop-release/mac.mjs) and may have another version, too.
export const CHANNEL = 'stable';

const SERVER = 'https://updates.bergwork.app';

const product = (id, open, published) => ({
  updates: `${SERVER}/${id}/${CHANNEL}`,
  android: `${SERVER}/android/${id}/${CHANNEL}/latest.json`,
  mac: `${SERVER}/mac/${id}/${CHANNEL}`,
  platforms: Object.fromEntries(Object.entries(open).map(([platform, value]) => [platform, { open: value, published: published.includes(platform) }])),
});

export const DOWNLOADS = {
  projects: product('projects', { windows: true, macos: true, linux: true, deb: true, android: true }, ['windows', 'macos', 'linux', 'deb', 'android']),
  pdf: product('pdf', { windows: true, macos: true, linux: true, deb: true, android: true }, ['windows', 'macos', 'linux', 'deb', 'android']),
  image: product('image', { windows: true, macos: true, linux: true, deb: true }, ['windows', 'macos', 'linux', 'deb']),
};

/** How the file of a platform is named on the update server (by its ending). */
export const PACKAGES = {
  windows: { ending: '_x64-setup.exe', label: 'Windows installer' },
  macos: { ending: '_universal.dmg', label: 'macOS disk image' },
  linux: { ending: '_amd64.AppImage', label: 'Linux AppImage' },
  deb: { ending: '_amd64.deb', label: 'Debian/Ubuntu package' },
  android: { abi: 'arm64', label: 'Android package (APK)' },
};

/** The open platforms of a product, in the order of the page. */
export function openPlatforms(id, downloads = DOWNLOADS) {
  return Object.entries(downloads[id].platforms).filter(([platform, { open }]) => open && PACKAGES[platform]).map(([platform]) => platform);
}

/** Whether a package is known to be out, for the page without an answer from the update server. */
export const isPublished = (id, platform, downloads = DOWNLOADS) => downloads[id].platforms[platform]?.published === true;
