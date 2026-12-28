import type { ProjectTab, ProjectWorkspace } from '../core/workspace';
import type { Dialog, UiStore } from './store';

interface Request {
  readonly dialog: Dialog;
  readonly owner: ProjectTab | null;
  readonly finish: (answer?: string) => void;
}

/** Dialogs that change or describe the shown project. Export only reads: it stays with its project and may be running. */
const PROJECT_DIALOGS = new Set<string>(['canvasSize', 'imageSize', 'proofSetup', 'trim', 'newGuide', 'contentFill', 'upscale', 'saveRecipe']);
const changesProject = (dialog: Dialog) => PROJECT_DIALOGS.has(dialog.kind === 'custom' ? dialog.name : dialog.kind);

/** Only the first request is visible. A stale button or async completion cannot close its successor. */
export class DialogQueue {
  private requests: Request[] = [];
  private destroyed = false;
  private readonly unsubscribe: () => void;
  revision = 0;

  constructor(private readonly ui: UiStore, private readonly workspace: ProjectWorkspace) {
    this.unsubscribe = workspace.subscribe(() => {
      if (this.requests.length) this.cancelWhere(({ dialog, owner }) => !!owner
        && (!workspace.tabs.includes(owner) || (changesProject(dialog) && owner !== workspace.current)));
    });
  }

  get hasPendingAlert(): boolean { return this.requests.some(({ dialog }) => dialog.kind === 'alert'); }

  show(dialog: Dialog, owner: ProjectTab | null): void {
    const finish = (answer?: string) => {
      if (dialog.kind === 'confirm') dialog.resolve(answer ?? dialog.buttons.find((b) => b.role === 'cancel')?.value ?? 'cancel');
      if (dialog.kind === 'custom') dialog.onDismiss?.();
    };
    if (this.destroyed || (owner && !this.workspace.tabs.includes(owner))) { finish(); return; }
    const visible: Dialog = dialog.kind === 'confirm'
      ? { ...dialog, resolve: (value) => this.dismiss(visible, value) } : dialog;
    this.requests.push({ dialog: visible, owner, finish });
    if (this.requests.length === 1) this.publish();
  }

  dismiss(dialog: Dialog | null, answer?: string): void {
    if (!dialog || this.requests[0]?.dialog !== dialog) return;
    const request = this.requests.shift()!;
    this.publish();
    request.finish(answer);
  }

  private publish(): void {
    this.revision++;
    this.ui.setState({ dialog: this.requests[0]?.dialog ?? null, openMenu: null });
  }

  private cancelWhere(matches: (request: Request) => boolean): void {
    const cancelled = this.requests.filter(matches);
    if (!cancelled.length) return;
    const active = this.requests[0];
    this.requests = this.requests.filter((request) => !matches(request));
    if (active !== this.requests[0]) this.publish();
    for (const request of cancelled) request.finish();
  }

  cancelAll(): void { this.cancelWhere(() => true); }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribe();
    this.cancelAll();
  }
}
