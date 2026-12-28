/**
 * Dialogs, bars and panels that load on first use: berg:work's shared loader (schliff/nachladen, there also why not
 * React's `lazy` and `Suspense`) with the editor's error message.
 */

import type { ComponentType } from 'react';
import { nachladen, type NachladenOptionen, type Nachgeladen } from '@bergwork/ui/schliff/nachladen';
import type { EditorController } from './controller';

interface WithController { controller: EditorController }

/** `name` ends up in the error report, so keep it stable. `silent`: someone else already reports the same module. */
export function lazyPart<P extends object>(
  name: string,
  load: () => Promise<ComponentType<P>>,
  options: Pick<NachladenOptionen<P & WithController>, 'platzhalter'> & { silent?: boolean } = {},
): Nachgeladen<P & WithController> {
  const { silent, ...rest } = options;
  return nachladen<P & WithController>(name, async () => ({ default: await load() as ComponentType<P & WithController> }), {
    ...rest,
    // At once, also for a preload nobody waits for: only the console.
    protokolliere: (part, error) => console.warn(`[lazy-part] ${part}: ${error.message}`),
    // Only when the part should be on screen.
    zeigeFehler: (part, error, props) => {
      const { controller, close, onClose } = props as WithController & { close?: () => void; onClose?: () => void };
      // A window that cannot appear must give up its turn, or this message and every later window would wait behind it.
      (close ?? onClose)?.();
      if (!silent) controller.reportError('part-load-failed', new Error(`${part}: ${error.message}`, { cause: error }));
    },
  });
}
