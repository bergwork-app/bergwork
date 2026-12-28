// Umbau U5b3: the editor's inline icon (web-kit's SVG in a span), moved verbatim out of pdf-tools-shell.jsx.
import { memo } from 'react';
import { icon } from '../../../../web-kit/src/icons.js';

export const Icon = memo(function Icon({ name }) {
  return <span className="oo-pdf-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name) }} />;
});
