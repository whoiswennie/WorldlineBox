import { randomUUID } from 'node:crypto';
import type { BrowserWindow, WebContents } from 'electron';
import { DSH_APPROVAL_CHANGED_CHANNEL, dshApprovalDecisionSchema, type DshApproval, type DshApprovalContent } from '../../shared/dsh-approval';

interface Pending {
  prompt: DshApproval;
  visible?: ApprovalVisible;
  release?: () => void;
  finish(approved: boolean): void;
}
export type ApprovalVisible = (prompt: DshApproval, decide: (approved:boolean) => boolean) => () => void;

/** Only the visible request can be decided, and only by the original main window. */
export class DshApprovalQueue {
  private owner?: WebContents;
  private readonly pending: Pending[] = [];

  ask(parent: BrowserWindow, content: DshApprovalContent, actor: string | undefined, signal: AbortSignal, visible?: ApprovalVisible): Promise<boolean> {
    if (signal.aborted || parent.isDestroyed() || parent.webContents.isDestroyed()) return Promise.resolve(false);
    const owner = parent.webContents;
    if (this.owner && this.owner !== owner) this.cancelAll();
    if (!this.owner) {
      this.owner = owner;
      owner.on('destroyed', this.cancelAll);
      owner.on('render-process-gone', this.cancelAll);
      owner.on('did-start-navigation', this.navigation);
    }
    return new Promise(resolve => {
      const abort = () => this.settle(entry, false);
      const entry: Pending = {
        prompt: { ...content, actor, requestId: randomUUID() }, visible,
        finish: approved => { signal.removeEventListener('abort', abort); resolve(approved); entry.release?.(); },
      };
      signal.addEventListener('abort', abort, { once: true });
      this.pending.push(entry);
      if (this.pending.length === 1) {
        try {
          if (parent.isMinimized()) parent.restore();
          if (!parent.isVisible()) parent.show();
          this.notify();
        } catch { this.cancelAll(); }
      }
    });
  }

  handle(sender: WebContents, input: unknown) {
    if (sender !== this.owner) return input === undefined ? null : false;
    const head = this.pending[0];
    if (input === undefined) return head?.prompt ?? null;
    const result = dshApprovalDecisionSchema.safeParse(input);
    if (!result.success || !head || result.data.requestId !== head.prompt.requestId) return false;
    this.settle(head, result.data.approved);
    return true;
  }

  private readonly navigation = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (event.isMainFrame && !event.isSameDocument) this.cancelAll();
  };

  readonly cancelAll = () => {
    for (const entry of this.pending.splice(0)) entry.finish(false);
    this.detach();
  };

  private settle(entry: Pending, approved: boolean) {
    const index = this.pending.indexOf(entry);
    if (index < 0) return;
    this.pending.splice(index, 1);
    entry.finish(approved);
    if (index === 0) this.notify();
    if (!this.pending.length) this.detach();
  }

  private notify() {
    try {
      const head = this.pending[0];
      this.owner?.send(DSH_APPROVAL_CHANGED_CHANNEL, head?.prompt ?? null);
      if (head?.visible) head.release = head.visible(head.prompt, approved => {
        if (this.pending[0] !== head || this.owner?.isDestroyed() !== false) return false;
        this.settle(head, approved);
        return true;
      });
    }
    catch { this.cancelAll(); }
  }

  private detach() {
    this.owner?.off('destroyed', this.cancelAll);
    this.owner?.off('render-process-gone', this.cancelAll);
    this.owner?.off('did-start-navigation', this.navigation);
    this.owner = undefined;
  }
}
