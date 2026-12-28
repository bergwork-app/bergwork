import React, { useState } from 'react';
import { Button, IconButton, Menu, Slider } from '../../../pdf-editor/src/pdf-editor/ui/index.js';

/**
 * The status bar of the Word view: page x of y, word count, language, a note when fonts were replaced, the paper
 * colour (light/dark/follow the theme), and the zoom (buttons, slider, "page width", "whole page").
 */
export function WordStatusBar({ page, pages, stats, lang, zoom, zoomMode, onZoom, onZoomValue, paper, dark, onPaper, fontNote, narrow }) {
  const [paperAnchor, setPaperAnchor] = useState(null);
  const percent = Math.round(zoom * 100);
  return <div className="oo-office-statusbar" data-testid="office-statusbar" data-office-statusbar="">
    <span className="oo-office-status-text" data-testid="office-page-count">Page {page} of {pages}</span>
    {!narrow && stats && <span className="oo-office-status-text" data-testid="office-word-count">{stats.words} {stats.words === 1 ? 'word' : 'words'}</span>}
    {!narrow && stats && <span className="oo-office-status-text" data-testid="office-char-count">{stats.characters} {stats.characters === 1 ? 'character' : 'characters'}</span>}
    {!narrow && stats && <span className="oo-office-status-text" data-testid="office-reading-time">{Math.max(1, Math.ceil(stats.words / 238))} min read</span>}
    {!narrow && lang && <span className="oo-office-status-text" data-testid="office-language">{lang}</span>}
    {fontNote && <span className="oo-office-status-note" data-testid="office-font-note" title={fontNote}>{fontNote}</span>}
    <span className="oo-office-spacer" />
    <IconButton icon={dark ? 'moon' : 'sun'} label={`Paper: ${paper === 'auto' ? 'follows the theme' : paper}`} size="sm"
      onClick={(event) => setPaperAnchor(event.currentTarget)} data-testid="office-paper" />
    {paperAnchor && <Menu anchor={paperAnchor} label="Paper colour" side="top" align="end" onClose={() => setPaperAnchor(null)}
      items={[['auto', 'Follow the theme'], ['light', 'Light paper'], ['dark', 'Dark paper']].map(([value, label]) => ({ id: value, label, checked: paper === value, onSelect: () => onPaper(value) }))} />}
    {!narrow && <Button variant="quiet" size="sm" onClick={() => onZoom('pageWidth')} aria-pressed={zoomMode === 'width'} title="Fit the page width">Page width</Button>}
    {!narrow && <Button variant="quiet" size="sm" onClick={() => onZoom('onePage')} aria-pressed={zoomMode === 'page'} title="Show a whole page">Whole page</Button>}
    <IconButton icon="minus" label="Zoom out" size="sm" onClick={() => onZoomValue(zoom / 1.25)} />
    {!narrow && <Slider label="Zoom" labelPosition="hidden" value={Math.min(400, Math.max(25, percent))} min={25} max={400} step={5} showValue={false}
      onChange={(value) => onZoomValue(value / 100)} className="oo-office-zoom-slider" />}
    <IconButton icon="plus" label="Zoom in" size="sm" onClick={() => onZoomValue(zoom * 1.25)} />
    <Button variant="quiet" size="sm" onClick={() => onZoom(100)} title="Reset zoom to 100%" data-testid="office-zoom" data-office-zoom="">{percent}%</Button>
  </div>;
}
