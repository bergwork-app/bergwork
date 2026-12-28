import { expect, it, vi } from 'vitest';
import type { HostAdapter } from '../../contracts';
import { heldGesture } from '../../src/ui/canvas/heldGesture';
import type { ToolContext, ToolHandler } from '../../src/ui/canvas/tools';
import { EditorController } from '../../src/ui/controller';

const at = (x: number) => ({ point: { x, y: 0 } }) as ToolContext;
function recorder() {
  const log: string[] = [];
  const handler: ToolHandler = { down: (c) => { log.push(`down ${c.point.x}`); }, move: (c) => { log.push(`move ${c.point.x}`); },
    up: (c) => { log.push(`up ${c.point.x}`); }, cancel: () => { log.push('cancel'); } };
  return { log, handler };
}

it('hands a whole stroke, or the first half of one, to the tool that was still loading', async () => {
  for (const early of [true, false]) {
    const { log, handler } = recorder(), redraw = vi.fn();
    let done!: () => void;
    const held = heldGesture(new Promise<void>((resolve) => { done = resolve; }), () => handler, redraw);
    held.down(at(1)); held.move(at(2));
    if (early) void held.up(at(3));
    expect(log).toEqual([]);
    done(); await Promise.resolve(); await Promise.resolve();
    if (!early) { expect(log).toEqual(['down 1', 'move 2']); void held.up(at(3)); }
    expect(log).toEqual(['down 1', 'move 2', 'up 3']);
    expect(redraw).toHaveBeenCalled();
  }
});

it('drops a press that was cancelled, or that nobody may take, while the tool was loading', async () => {
  const { log, handler } = recorder();
  const cancelled = heldGesture(Promise.resolve(), () => handler, () => undefined);
  cancelled.down(at(1)); cancelled.cancel({} as never);
  const refused = heldGesture(Promise.resolve(), () => null, () => undefined);
  refused.down(at(1)); void refused.up(at(2));
  await Promise.resolve(); await Promise.resolve();
  expect(log).toEqual([]);
});

it('keeps the tool chosen last when an earlier one finishes loading after it', async () => {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError: vi.fn() } as HostAdapter, 'en', 'dark');
  editor.session.createNewProject(10, 10);
  let slow!: () => void;
  editor.loadFeatureForTool = (tool) => tool === 'brush' ? new Promise((resolve) => { slow = resolve; }) : Promise.resolve();
  const first = editor.activateTool('brush'), second = editor.activateTool('hand');
  await second;
  expect([editor.session.tool, editor.toolLoading]).toEqual(['hand', null]);
  slow(); await first;
  expect(editor.session.tool).toBe('hand');
  editor.destroy();
});
