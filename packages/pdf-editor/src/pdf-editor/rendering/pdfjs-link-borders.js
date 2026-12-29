// PDF.js leaves Link borders to its HTML layer, which neither the first page picture
// nor a printed sheet has. Its annotation reader already filters by print/display flags.
export async function drawPdfJsLinkBorders(page, context, viewport, intent, offsetX = 0, offsetY = 0) {
  const annotations = await page.getAnnotations({ intent });
  for (const link of annotations) {
    if (!link.hasLinkBorder || link.hasAppearance || !link.color || !(link.borderStyle.width > 0)) continue;
    const [left, bottom, right, top] = link.rect;
    const { width, style, dashArray } = link.borderStyle;
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, -offsetX, -offsetY);
      context.transform(...viewport.transform);
      context.lineWidth = width;
      context.strokeStyle = `rgb(${link.color.join(',')})`;
      if (style === 2) context.setLineDash(dashArray); // DASHED
      if (style === 5) { // UNDERLINE
        context.beginPath();
        context.moveTo(left, bottom + width / 2);
        context.lineTo(right, bottom + width / 2);
        context.stroke();
      } else {
        context.strokeRect(left + width / 2, bottom + width / 2, right - left - width, top - bottom - width);
      }
    } finally { context.restore(); }
  }
}
