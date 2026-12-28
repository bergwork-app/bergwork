import type { ProjectTab, ProjectWorkspace } from '../core/workspace';
import type { FileSaveTarget, FileState, FileSystemHost, HostFileReference } from '../platform/hosts';

export interface ProjectFile {
  readonly target: FileSaveTarget;
  readonly state?: FileState;
  readonly sourceOnly?: boolean;
}

/** Hold the old name until a Save As succeeds. A cancelled write releases only the new name. */
export class OpenProjects {
  private readonly tracked = new Map<ProjectTab, ProjectFile>();
  private readonly reserved = new Set<string>();
  private readonly unsubscribe: () => void;

  constructor(private readonly workspace: ProjectWorkspace, private readonly files?: FileSystemHost) {
    this.unsubscribe = workspace.subscribe(() => {
      for (const [tab, file] of this.tracked) if (!workspace.tabs.includes(tab)) {
        this.tracked.delete(tab);
        this.release(file);
      }
    });
  }

  get(tab: ProjectTab): ProjectFile | undefined { return this.tracked.get(tab); }

  async inspect(target: FileSaveTarget): Promise<ProjectFile> {
    return { target, state: await this.files?.fileState?.(target) };
  }

  async reserve(file: ProjectFile, activate?: HostFileReference): Promise<boolean> {
    const key = file.state?.key;
    if (!key) return true;
    for (const [other, opened] of this.tracked) if (opened.state?.key === key) {
      if (activate) this.workspace.select(other.id);
      return false;
    }
    if (this.reserved.has(key)) return false;
    this.reserved.add(key);
    try {
      if (await this.files?.claimFile?.(key, activate) === false) {
        this.reserved.delete(key);
        return false;
      }
      return true;
    } catch (error) {
      this.reserved.delete(key);
      throw error;
    }
  }

  remember(tab: ProjectTab, file: ProjectFile): void {
    const previous = this.tracked.get(tab);
    if (!this.workspace.tabs.includes(tab)) { this.release(file); return; }
    this.tracked.set(tab, file);
    if (previous && previous.state?.key !== file.state?.key) this.release(previous);
  }

  release(file: ProjectFile): void {
    const key = file.state?.key;
    if (key && this.reserved.delete(key)) void this.files?.releaseFile?.(key).catch(() => {});
  }

  destroy(): void {
    this.unsubscribe();
    for (const file of this.tracked.values()) this.release(file);
    this.tracked.clear();
  }
}
