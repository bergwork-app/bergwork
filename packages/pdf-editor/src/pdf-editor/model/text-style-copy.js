// Copy style and Paste style between text boxes. A font chosen for a text box lives in its formatting (richTextDocument), the plain
// fields still say Helvetica: read from those, the font stayed behind.
import { applyCharacterFormatting, applyParagraphFormatting, createRichTextDocument } from './rich-text-document.js';

/** The look of a text: that of its first letter, and of its first paragraph. */
export function copiedTextLook(richTextDocument) {
  if (!richTextDocument) return null;
  const document = createRichTextDocument(richTextDocument);
  const character = document.runs[0]?.style || document.defaultCharacterStyle;
  const resource = document.fontResources.find(item => item.resourceId === character.resourceId);
  if (!resource) return null;
  const { alignment, lineHeight } = document.paragraphs[0]?.style || document.defaultParagraphStyle;
  return { character, resource, paragraph: { alignment, lineHeight } };
}

/** The whole text of `richTextDocument` in that look. */
export function withCopiedTextLook(richTextDocument, { character, resource, paragraph }) {
  const document = createRichTextDocument(richTextDocument);
  const whole = { start: 0, end: document.text.length };
  const withFont = createRichTextDocument({ ...document,
    fontResources: [...document.fontResources.filter(item => item.resourceId !== resource.resourceId), resource] });
  const formatted = applyParagraphFormatting(whole.end ? applyCharacterFormatting(withFont, whole, character) : withFont, whole, paragraph);
  return { version: 1, ...createRichTextDocument({ ...formatted, fontResources: [resource],
    defaultCharacterStyle: { ...formatted.defaultCharacterStyle, ...character },
    defaultParagraphStyle: { ...formatted.defaultParagraphStyle, ...paragraph } }) };
}

/** The same look in the plain fields of a text box, as `fontKey` names a standard face. */
export function copiedLookFields({ character, resource, paragraph }, fontKeyFor) {
  const embedded = resource.kind === 'embedded';
  return {
    fontKey: embedded ? '' : fontKeyFor(resource), fontFamily: resource.family,
    fontResourceHash: embedded ? resource.resourceId : '', fontResourceHashes: embedded ? [resource.resourceId] : [],
    embeddedFontFamily: embedded ? resource.family : '', fontWeight: resource.weight, fontStyle: resource.style, fontOverride: true,
    fontSize: character.fontSize, color: character.color.slice(0, 7),
    textAlign: paragraph.alignment === 'start' ? 'left' : paragraph.alignment === 'end' ? 'right' : paragraph.alignment, lineHeight: paragraph.lineHeight,
  };
}
