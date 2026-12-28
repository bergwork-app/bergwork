/**
 * The window of a desktop app's updater (berg:work PDF and Image): what a version changes, and the way to it. The list
 * can have any length: only it scrolls, the last words and the buttons stay in sight on every screen.
 */
import type { ReactNode } from 'react';
import { Dialog } from './Dialog';

/** Release notes as lines: `- …`, `* …` are bullets, others paragraphs (CHANGELOG.md, packages/desktop-release). */
export function noteLines(text: string): { bullet: boolean; text: string }[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    .map((line) => (/^[-*] /.test(line) ? { bullet: true, text: line.slice(2).trim() } : { bullet: false, text: line }));
}

export function UpdateWindow(props: {
  readonly title: string;
  /** The release notes in the interface's language, as written in the changelog */
  readonly notes: string;
  /** Under the notes, always in sight: what happens next */
  readonly children?: ReactNode;
  readonly buttons: ReactNode;
  readonly onCancel: () => void;
  readonly onSubmit?: () => void;
}) {
  const lines = noteLines(props.notes), bullets = lines.filter((line) => line.bullet);
  return (
    <Dialog title={props.title} onCancel={props.onCancel} {...(props.onSubmit ? { onSubmit: props.onSubmit } : {})} buttons={props.buttons}
      scrolling footer={props.children}>
      {lines.filter((line) => !line.bullet).map((line, index) => <p key={index}>{line.text}</p>)}
      {bullets.length ? <ul>{bullets.map((line, index) => <li key={index}>{line.text}</li>)}</ul> : null}
    </Dialog>
  );
}
