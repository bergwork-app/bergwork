/**
 * The update dialog of the desktop app: a downloaded update with its notes ("Later" / "Restart now"), the answer to
 * "Check for updates…" and what changed after an update. State and flow: updates.ts.
 */
import { Button, Dialog, UpdateWindow } from '@bergwork/ui';
import { closeUpdateDialog, installUpdate, notesText, updateStrings as t, useUpdates } from './updates';

export function UpdateDialog() {
  const updates = useUpdates();
  const { dialog, info, notice } = updates;
  if (!dialog) return null;
  if (dialog === 'ready' && info) {
    return (
      <UpdateWindow title={t.titleReady(info.version)} notes={notesText(info.notes)} onCancel={closeUpdateDialog} onSubmit={() => void installUpdate()} buttons={(
        <>
          <Button onClick={closeUpdateDialog}>{t.later}</Button>
          <Button variant="primary" type="submit" disabled={updates.phase !== 'ready'}>{t.restart}</Button>
        </>
      )}>
        <p>{t.restartText}</p>
      </UpdateWindow>
    );
  }
  if (dialog === 'notice' && notice) {
    return <UpdateWindow title={t.titleNotice(notice.to)} notes={notesText(notice.notes)} onCancel={closeUpdateDialog}
      buttons={<Button variant="primary" onClick={closeUpdateDialog}>{t.close}</Button>} />;
  }
  const error = dialog === 'error';
  return (
    <Dialog title={error ? t.titleError : t.titleCurrent} onCancel={closeUpdateDialog} buttons={<Button variant="primary" onClick={closeUpdateDialog}>{t.close}</Button>}>
      <p className="bw-dialog-text">{error ? t.error(updates.error ?? '') : t.current(updates.currentVersion)}</p>
    </Dialog>
  );
}
