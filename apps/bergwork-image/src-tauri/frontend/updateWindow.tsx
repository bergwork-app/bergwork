/** The updater's window in berg:work Image (@bergwork/ui UpdateWindow, the same as in berg:work PDF), opened from outside React. */
import { createRoot } from 'react-dom/client';
import { Button, UpdateWindow } from '@bergwork/ui';

export interface UpdateQuestion {
  readonly title: string;
  readonly notes: string;
  /** Under the notes, always in sight */
  readonly text?: string;
  readonly confirm: string;
  /** Without it the window only informs */
  readonly later?: string;
}

/** True for `confirm`; false for `later`, Esc and a click beside the window. */
export function askInWindow(question: UpdateQuestion): Promise<boolean> {
  return new Promise((resolve) => {
    const place = document.createElement('div'), root = createRoot(place);
    const close = (answer: boolean) => {
      // After the click that closed it, so that React does not take itself down.
      setTimeout(() => {
        root.unmount(); place.remove();
        // The keyboard goes back to the editor: with the focus on the notice outside of it, no shortcut works, not even save.
        const editor = document.querySelector<HTMLElement>('.fw-image-editor');
        if (editor && !editor.contains(document.activeElement)) editor.focus({ preventScroll: true });
        // Finish restoring focus before a second question can take it.
        resolve(answer);
      });
    };
    document.body.append(place);
    root.render(
      <UpdateWindow title={question.title} notes={question.notes} onCancel={() => close(false)} onSubmit={() => close(true)} buttons={(
        <>
          {question.later ? <Button onClick={() => close(false)}>{question.later}</Button> : null}
          <Button variant="primary" type="submit">{question.confirm}</Button>
        </>
      )}>
        {question.text ? <p>{question.text}</p> : null}
      </UpdateWindow>,
    );
  });
}
