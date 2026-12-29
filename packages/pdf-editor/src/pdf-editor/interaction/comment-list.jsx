// The Comments panel: every comment of the document with type and author filters, replies and review
// status, jump to the comment, XFDF export and import. The list is read from the session (see comment-index.js);
// the shell supplies the actions through measureStore (loadComments, reply, setStatus, reveal, exportXfdf,
// importXfdf).

import { t as tr, locale as pdfLocale } from '../i18n.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { icon } from '../../../../web-kit/src/icons.js';
import { REVIEW_STATES } from '../engine/comment-index.js';
import { commentToolStore, useCommentToolSettings } from './comment-tools.jsx';
import { useMeasureState } from './measure-layer.jsx';
import { Button, IconButton } from '../ui/index.js';

const Icon = ({ name }) => <span className="oo-pdf-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name) }} />;

const TYPE_ICONS = {
  Note: 'sticky-note', 'Text box': 'text-box', Typewriter: 'type', Callout: 'message-square', Line: 'minus', Arrow: 'arrow-right',
  Rectangle: 'square', Ellipse: 'circle', Polygon: 'shapes', Polyline: 'measure-perimeter', Cloud: 'cloud', Drawing: 'pencil',
  Highlight: 'highlighter', Underline: 'underline', Strikethrough: 'strikethrough', Stamp: 'stamp', Redaction: 'scissors',
  Distance: 'measure-distance', 'Dimension chain': 'measure-chain', Perimeter: 'measure-perimeter', Area: 'measure-area',
};
const STATUS_LABEL = { get None() { return tr("No status"); }, get Accepted() { return tr("Accepted"); }, get Rejected() { return tr("Rejected"); }, get Cancelled() { return tr("Cancelled"); }, get Completed() { return tr("Completed"); } };

function formatDate(value, locale = pdfLocale()) {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
  } catch {
    return value;
  }
}

function CommentRow({ comment, author, onReveal, onReply, onRemoveReply, onStatus }) {
  const [replying, setReplying] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      await onReply(comment, draft);
      setDraft('');
      setReplying(false);
    } catch { /* the shell shows the error */ } finally { setBusy(false); }
  };
  return (
    <li className={`oo-pdf-comment-row status-${comment.status.toLowerCase()}`}>
      <button type="button" className="oo-pdf-comment-main" onClick={() => onReveal(comment)} title={tr("Show on the page")}>
        <span className="oo-pdf-comment-swatch" style={{ color: comment.color || undefined }}><Icon name={TYPE_ICONS[comment.type] || 'message-square'} /></span>
        <span className="oo-pdf-comment-text">
          <span className="oo-pdf-comment-meta">
            <strong>{tr(comment.type)}</strong>
            <span>p. {comment.pageNumber}</span>
            {comment.author && <span>{comment.author}</span>}
            {(comment.modified || comment.created) && <span>{formatDate(comment.modified || comment.created)}</span>}
          </span>
          {comment.contents && <span className="oo-pdf-comment-contents">{comment.contents}</span>}
        </span>
      </button>
      {comment.replies.length > 0 && (
        <ul className="oo-pdf-comment-replies" aria-label={tr("Replies")}>
          {comment.replies.map((reply, index) => (
            <li key={reply.objectNumber ?? index}>
              <span className="oo-pdf-comment-meta"><strong>{reply.author || tr("Reply")}</strong><span>{formatDate(reply.modified)}</span>
                {reply.removable && <IconButton icon="trash-2" size="sm" label={tr("Delete reply")} disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try { await onRemoveReply(comment, reply); }
                    catch { /* the shell shows the error */ } finally { setBusy(false); }
                  }} />}
              </span>
              <span className="oo-pdf-comment-contents">{reply.contents}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="oo-pdf-comment-actions">
        <select aria-label={tr("Review status")} value={comment.status} title={comment.statusAuthor ? tr("Set by {v1}", { v1: comment.statusAuthor }) : tr("Review status")}
          onChange={event => onStatus(comment, event.target.value)}>
          {REVIEW_STATES.map(state => <option key={state} value={state}>{STATUS_LABEL[state]}</option>)}
        </select>
        {!replying && <Button onClick={() => setReplying(true)}>{tr("Reply")}</Button>}
      </div>
      {replying && (
        <div className="oo-pdf-comment-reply">
          <textarea rows="2" aria-label={tr("Reply")} value={draft} autoFocus placeholder={author ? tr("Reply as {author}", { author }) : tr("Reply")}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); }
              if (event.key === 'Escape') { event.stopPropagation(); setReplying(false); }
            }} />
          <div className="oo-pdf-comment-actions">
            <Button variant="primary" disabled={busy || !draft.trim()} onClick={send}>{tr("Send")}</Button>
            <Button onClick={() => setReplying(false)}>{tr("Cancel")}</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Body of the Comments panel in the tools drawer. `revision` changes after every document change. */
export function CommentListPanel({ docId, revision = 0, disabled = false }) {
  const measure = useMeasureState();
  const settings = useCommentToolSettings();
  const [comments, setComments] = useState(null);
  const [error, setError] = useState('');
  const [type, setType] = useState('');
  const [author, setAuthor] = useState('');
  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef(null);
  const actions = measure.actions;

  useEffect(() => {
    let cancelled = false;
    if (!docId || !actions.loadComments) { setComments(null); return undefined; }
    const timer = setTimeout(() => {
      actions.loadComments()
        .then(list => { if (!cancelled) { setComments(list); setError(''); } })
        .catch(loadError => { if (!cancelled) setError(loadError?.message || tr("The comments could not be read.")); });
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [actions, docId, revision]);

  const types = useMemo(() => [...new Set((comments || []).map(item => item.type))].sort(), [comments]);
  const authors = useMemo(() => [...new Set((comments || []).map(item => item.author).filter(Boolean))].sort(), [comments]);
  const shown = (comments || []).filter(item => (!type || item.type === type) && (!author || item.author === author) &&
    (!status || item.status === status));
  const reply = (comment, value) => actions.reply?.(comment, value, settings.author);
  const setReviewStatus = (comment, state) => actions.setStatus?.(comment, state, settings.author);

  return (
    <div className="oo-pdf-comment-list">
      <div className="oo-pdf-comment-filters" role="group" aria-label={tr("Filter comments")}>
        <select aria-label={tr("Type")} value={type} onChange={event => setType(event.target.value)}>
          <option value="">{tr("All types")}</option>
          {types.map(value => <option key={value} value={value}>{tr(value)}</option>)}
        </select>
        <select aria-label={tr("Author")} value={author} onChange={event => setAuthor(event.target.value)}>
          <option value="">{tr("Anyone")}</option>
          {authors.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <select aria-label={tr("Status")} value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">{tr("Status")}</option>
          {REVIEW_STATES.map(value => <option key={value} value={value}>{STATUS_LABEL[value]}</option>)}
        </select>
      </div>
      <label className="oo-pdf-comment-author">{tr("Your name")} <input type="text" value={settings.author} placeholder={tr("For replies and new comments")}
        onChange={event => commentToolStore.set({ author: event.target.value })} /></label>
      {error && <p className="oo-pdf-measure-error" role="alert">{error}</p>}
      {notice && <p className="oo-pdf-mini-stat" role="status">{notice}</p>}
      {comments == null && !error && <p className="oo-pdf-mini-stat">{tr("Reading comments…")}</p>}
      {comments && !shown.length && <p className="oo-pdf-mini-stat">{comments.length ? tr("No comment matches the filter.") : tr("This PDF has no comments yet.")}</p>}
      <ul className="oo-pdf-comment-items" aria-label={tr("Comments")}>
        {shown.map(comment => (
          <CommentRow key={`${comment.pageIndex}:${comment.objectNumber ?? comment.annotationIndex}`} comment={comment} author={settings.author}
            onReveal={value => actions.reveal?.(value)} onReply={reply} onRemoveReply={actions.removeReply} onStatus={setReviewStatus} />
        ))}
      </ul>
      <div className="oo-pdf-comment-footer">
        <span className="oo-pdf-context-value">{comments ? tr("{v1} of {v2}", { v1: shown.length, v2: comments.length }) : ''}</span>
        <Button size="sm" icon="download" disabled={disabled || !comments?.length} onClick={() => actions.exportXfdf?.()}
          title={tr("All comments as an XFDF file (Acrobat, PDF-XChange)")}>{tr("Export XFDF")}</Button>
        <Button size="sm" icon="folder-open" disabled={disabled} onClick={() => fileRef.current?.click()} title={tr("Add the comments of an XFDF file")}>{tr("Import XFDF")}</Button>
        <input ref={fileRef} className="sr-only" tabIndex={-1} type="file" accept=".xfdf,application/vnd.adobe.xfdf,application/xml,text/xml"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            setNotice('');
            void file.text().then(content => actions.importXfdf?.(content)).then(result => {
              if (result) setNotice(tr.plural("{n} comment added{v3}.", "{n} comments added{v3}.", result.added, { v3: result.skipped ? tr(", {v1} already there or not placeable", { v1: result.skipped }) : '' }));
            }).catch(() => {});
          }} />
      </div>
    </div>
  );
}
