/** The frame of a selected drawn shape, a line and a group (pdf-tools-theme.css draws it on ::before, 3 px clear of the shape):
 *  no part of the page's picture. For the style that takes the editor's chrome out of a compared picture. */
export const SHAPE_FRAME_OFF = '.oo-pdf-object::before, .oo-pdf-object-content::before, .oo-pdf-multi-selection::before { content: none !important; }';
