import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox, IconButton, Input, Note, PanelSection, Segmented, TextArea } from '../../../pdf-editor/src/pdf-editor/ui/index.js';

/**
 * The side pane of the Word view (like the PDF editor's): Navigation (headings), Find and replace, Comments and
 * tracked changes. Everything it shows comes from engine commands (document.inspect, edit.find*, review.*); clicking a
 * row moves the caret there (jumpTo). On a phone the pane covers the page from the bottom.
 */
const TABS = [
  { value: 'navigation', label: 'Navigation' },
  { value: 'find', label: 'Find' },
  { value: 'comments', label: 'Comments' },
];

export function WordPanes({ pane, options, client, command, jumpTo, info, caretState, onClose, onSwitch, onError }) {
  // Escape closes the pane from anywhere on the page (a button that just disabled itself may have lost the focus).
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="menu"], dialog[open]')) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <aside className="oo-office-pane" aria-label="Side pane" onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }} data-testid="office-pane" data-pane={pane}
    data-office-outline={pane === 'navigation' ? '' : undefined} data-office-find={pane === 'find' ? '' : undefined} data-office-comments={pane === 'comments' ? '' : undefined}>
    <div className="oo-office-pane-head">
      <Segmented label="Pane" size="sm" value={pane} options={TABS} onChange={onSwitch} />
      <span className="oo-office-spacer" />
      <IconButton icon="x" label="Close pane" size="sm" onClick={onClose} />
    </div>
    <div className="oo-office-pane-body">
      {pane === 'navigation' && <NavigationPane client={client} jumpTo={jumpTo} rev={info.rev} onError={onError} />}
      {pane === 'find' && <FindPane client={client} command={command} options={options} onClose={onClose} onError={onError} />}
      {pane === 'comments' && <CommentsPane client={client} command={command} jumpTo={jumpTo} rev={info.rev} caretState={caretState} onError={onError} />}
    </div>
  </aside>;
}

// ── navigation ───────────────────────────────────────────────────────────────────────────
const headingLevel = (style) => {
  const m = /^heading\s*(\d)/i.exec(style || '');
  if (m) return Number(m[1]);
  return /^title$/i.test(style || '') ? 0 : null;
};

function NavigationPane({ client, jumpTo, rev, onError }) {
  const [items, setItems] = useState(null);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const { blocks } = await client.run('document.inspect', { text: true });
        if (!alive) return;
        setItems((blocks || []).filter((b) => b.type === 'paragraph' && headingLevel(b.style) != null && (b.text || '').trim())
          .map((b) => ({ index: b.index, level: headingLevel(b.style), text: b.text.trim() })));
      } catch (error) { if (alive) onError?.(error); }
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [client, rev, onError]);
  if (!items) return <Note>Reading the headings…</Note>;
  if (!items.length) return <Note data-testid="office-nav-empty">No headings yet. Give a paragraph a Heading style and it shows up here.</Note>;
  return <ul className="oo-office-nav" data-testid="office-nav">
    {items.map((item) => <li key={item.index}>
      <Button variant="quiet" size="sm" className="oo-office-nav-item" style={{ paddingLeft: 8 + item.level * 14 }} data-level={item.level}
        onClick={() => jumpTo({ story: 'body', path: [item.index], off: 0 })}>{item.text}</Button>
    </li>)}
  </ul>;
}

// ── find and replace ─────────────────────────────────────────────────────────────────────
function FindPane({ client, command, options, onClose, onError }) {
  const [text, setText] = useState('');
  const [replacement, setReplacement] = useState('');
  const [replace, setReplace] = useState(Boolean(options.replace));
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [result, setResult] = useState(null); // { count, index }
  const textRef = useRef('');
  textRef.current = text;
  const input = useRef(null);
  const replaceInput = useRef(null);
  const flags = { matchCase, wholeWord };

  // Opening (Ctrl+F / Ctrl+H) focuses the field at once (typed keys must not reach the page) and then takes the selected
  // word, unless something was typed meanwhile.
  useEffect(() => {
    setReplace(Boolean(options.replace));
    (options.replace ? replaceInput : input).current?.focus();
    input.current?.focus();
    let alive = true;
    client.run('document.selection', {}).then((sel) => {
      if (!alive) return;
      if (sel.text && !sel.text.includes('\n') && sel.text.length < 80) {
        if (!textRef.current) { setText(sel.text); setTimeout(() => input.current?.select?.(), 30); }
      }
    }).catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.nonce]);

  const find = useCallback(async (needle, id = 'edit.find') => {
    if (!needle) { setResult(null); return; }
    try {
      const out = await command(id, { text: needle, ...flags });
      if (id === 'edit.find') setResult({ count: out?.count ?? 0, index: out?.count ? 0 : -1 });
      else if (out) setResult({ count: out.count ?? 0, index: out.index ?? 0 });
    } catch (error) { onError?.(error); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command, matchCase, wholeWord]);

  useEffect(() => {
    const timer = setTimeout(() => find(text), 200);
    return () => clearTimeout(timer);
  }, [text, matchCase, wholeWord, find]);

  const step = (backwards) => find(text, backwards ? 'edit.findPrevious' : 'edit.findNext');
  const doReplace = async (all) => {
    try {
      const out = await command(all ? 'edit.replaceAll' : 'edit.replace', { text, with: replacement, ...flags });
      if (all) setResult({ count: 0, index: -1, replaced: out?.count ?? out?.replaced ?? 0 });
      else find(text);
    } catch (error) { onError?.(error); }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey); }
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    // Ctrl+H / Ctrl+F inside the pane (the page shortcuts do not reach text fields).
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'h') {
      event.preventDefault();
      setReplace(true);
      setTimeout(() => replaceInput.current?.focus(), 0);
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') { event.preventDefault(); input.current?.select(); }
  };
  const summary = result == null ? '' : result.replaced != null ? `Replaced ${result.replaced}` : result.count ? `${Math.max(0, result.index) + 1} / ${result.count}` : 'No matches';

  return <div className="oo-office-find" data-testid="office-find">
    <PanelSection title="Find" flush>
      <Input ref={input} label="Find what" value={text} onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} placeholder="Find in document" />
      {replace && <Input ref={replaceInput} label="Replace with" value={replacement} onChange={(event) => setReplacement(event.target.value)} onKeyDown={onKeyDown} placeholder="Replace with" />}
      <div className="oo-office-find-row">
        <Checkbox label="Match case" checked={matchCase} onChange={setMatchCase} />
        <Checkbox label="Whole words" checked={wholeWord} onChange={setWholeWord} />
      </div>
      <div className="oo-office-find-row">
        <span className="oo-office-find-count" role="status" data-testid="office-find-count">{summary}</span>
        <span className="oo-office-spacer" />
        <IconButton icon="chevron-up" label="Previous match" size="sm" disabled={!result?.count} onClick={() => step(true)} />
        <IconButton icon="chevron-down" label="Next match" size="sm" disabled={!result?.count} onClick={() => step(false)} />
      </div>
      <div className="oo-office-find-row">
        <Button size="sm" variant="quiet" onClick={() => setReplace((value) => !value)} aria-pressed={replace}>{replace ? 'Hide replace' : 'Replace…'}</Button>
        {replace && <>
          <Button size="sm" disabled={!text || !result?.count} onClick={() => doReplace(false)}>Replace</Button>
          <Button size="sm" disabled={!text || !result?.count} onClick={() => doReplace(true)}>Replace all</Button>
        </>}
      </div>
    </PanelSection>
  </div>;
}

// ── comments and changes ─────────────────────────────────────────────────────────────────
const when = (iso) => { try { return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };

function CommentsPane({ client, command, jumpTo, rev, caretState, onError }) {
  const [comments, setComments] = useState(null);
  const [changes, setChanges] = useState([]);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [reply, setReply] = useState('');
  const load = useCallback(async () => {
    try {
      setComments(await client.run('review.comments', {}));
      setChanges(await client.run('review.changes', {}));
    } catch (error) { onError?.(error); }
  }, [client, onError]);
  useEffect(() => { const timer = setTimeout(load, 150); return () => clearTimeout(timer); }, [load, rev]);

  const act = async (id, params) => { await command(id, params); await load(); };
  const threads = (comments || []).filter((c) => c.parent == null);
  const repliesOf = (id) => (comments || []).filter((c) => c.parent === id);
  return <div className="oo-office-comments" data-testid="office-comments">
    <PanelSection title="New comment" flush>
      <TextArea label="Comment on the selection" rows={2} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Write a comment on the selection" />
      <Button size="sm" variant="primary" disabled={!draft.trim()} onClick={async () => { await act('review.newComment', { text: draft.trim() }); setDraft(''); }}>Comment</Button>
    </PanelSection>
    <PanelSection title={`Comments${comments ? ` (${threads.length})` : ''}`} flush>
      {comments && !threads.length && <Note>No comments in this document.</Note>}
      {threads.map((c) => <div key={c.id} className={`oo-office-comment${c.resolved ? ' is-resolved' : ''}`} data-testid="office-comment">
        <div className="oo-office-comment-head">
          <strong>{c.author}</strong><span className="oo-office-comment-date">{when(c.date)}</span>
        </div>
        <Button variant="quiet" size="sm" className="oo-office-comment-text" onClick={() => c.anchor && jumpTo(c.anchor)}>{c.text}</Button>
        {repliesOf(c.id).map((r) => <div key={r.id} className="oo-office-reply"><strong>{r.author}</strong> {r.text}</div>)}
        {replyTo === c.id
          ? <div className="oo-office-reply-form">
            <TextArea label="Reply" rows={2} value={reply} onChange={(event) => setReply(event.target.value)} autoFocus />
            <div className="oo-office-find-row">
              <Button size="sm" variant="primary" disabled={!reply.trim()} onClick={async () => { await act('review.reply', { id: c.id, text: reply.trim() }); setReply(''); setReplyTo(null); }}>Reply</Button>
              <Button size="sm" variant="quiet" onClick={() => setReplyTo(null)}>Cancel</Button>
            </div>
          </div>
          : <div className="oo-office-find-row">
            <Button size="sm" variant="quiet" onClick={() => { setReplyTo(c.id); setReply(''); }}>Reply</Button>
            <Button size="sm" variant="quiet" onClick={() => act('review.resolveComment', { id: c.id, value: !c.resolved })}>{c.resolved ? 'Reopen' : 'Resolve'}</Button>
            <Button size="sm" variant="quiet" onClick={() => act('review.deleteComment', { id: c.id })}>Delete</Button>
          </div>}
      </div>)}
    </PanelSection>
    <PanelSection title={`Tracked changes (${changes.length})`} flush collapsible defaultOpen={changes.length > 0}>
      {!changes.length && <Note>No tracked changes. Turn on Track Changes on the Review tab.</Note>}
      {changes.map((c, index) => <div key={index} className="oo-office-change" data-testid="office-change">
        <div className="oo-office-comment-head"><strong>{c.kind === 'insert' ? 'Inserted' : c.kind === 'delete' ? 'Deleted' : c.kind}</strong><span className="oo-office-comment-date">{c.author}</span></div>
        <Button variant="quiet" size="sm" className="oo-office-comment-text" onClick={() => jumpTo(c.start)}>{c.text || '(text)'}</Button>
        <div className="oo-office-find-row">
          <Button size="sm" variant="quiet" onClick={async () => { await jumpTo(c.start); await act('review.accept', {}); }}>Accept</Button>
          <Button size="sm" variant="quiet" onClick={async () => { await jumpTo(c.start); await act('review.reject', {}); }}>Reject</Button>
        </div>
      </div>)}
      {changes.length > 1 && <div className="oo-office-find-row">
        <Button size="sm" onClick={() => act('review.acceptAll', {})}>Accept all</Button>
        <Button size="sm" onClick={() => act('review.rejectAll', {})}>Reject all</Button>
      </div>}
    </PanelSection>
  </div>;
}
