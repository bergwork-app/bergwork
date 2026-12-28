import type { ToolContext, ToolHandler } from './tools';

/**
 * A press while the chosen tool is still loading, right after the program started. It belongs to that tool: everything is
 * kept and handed over once the tool is there. `find` returns nobody when the press may not go on by then.
 */
export function heldGesture(ready: Promise<unknown>, find: (first: ToolContext) => ToolHandler | null, redraw: () => void): ToolHandler {
  let target: ToolHandler | null = null, waiting = true, first: ToolContext | null = null;
  let calls: ((handler: ToolHandler) => void | Promise<void>)[] = [];
  const pass = (call: (handler: ToolHandler) => void | Promise<void>) => {
    if (waiting) calls.push(call);
    else if (target) return call(target);
  };
  void ready.then(() => {
    waiting = false;
    target = first && find(first);
    if (target) for (const call of calls) void call(target);
    calls = [];
    redraw();
  });
  return {
    down: (context) => { first = context; pass((handler) => handler.down(context)); },
    move: (context) => { pass((handler) => handler.move(context)); },
    up: (context) => pass((handler) => handler.up(context)),
    cancel: (session) => {
      if (waiting) { first = null; calls = []; } else target?.cancel(session);
    },
    overlayOnly: (session) => target?.overlayOnly?.(session) ?? false,
    autoscrolls: (session) => target?.autoscrolls?.(session) ?? false,
  };
}
