import { werkzeichen } from '../home/icons.mjs';

export function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Status as a small tag with a hairline.
export function status(label) {
  return `<span class="tag status">${escapeHtml(label)}</span>`;
}

// The app's own mark (projects, pdf, image); decorative, the product name always follows as text.
export function productMark(id, size = '') {
  return `<span class="product-mark${size ? ` product-mark--${escapeHtml(size)}` : ''}">${werkzeichen(id)}</span>`;
}

export function bulletList(items, className = 'feature-list') {
  return `<ul class="${escapeHtml(className)}">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
}

export function sectionHeading(kicker, title, intro = '') {
  return `<div class="section-heading">
    <p class="kicker">${escapeHtml(kicker)}</p>
    <h2>${escapeHtml(title)}</h2>
    ${intro ? `<p>${escapeHtml(intro)}</p>` : ''}
  </div>`;
}
