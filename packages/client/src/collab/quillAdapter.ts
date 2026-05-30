import type { DeltaOperation, Range } from 'quill';
import type Quill from 'quill';
import type { Op, Operation, CursorPosition, TextLock } from '@collab/shared';
import { applyOperations, transformPositionByOperations } from '@collab/shared';

export class QuillCollaborationAdapter {
  private quill: Quill;
  private ignoreNextChange: boolean = false;
  private lastContent: string = '';
  private lastCursor: Range | null = null;
  private cursorUpdateThrottle: number = 50;
  private lastCursorUpdate: number = 0;
  private lockedRegions: Map<string, TextLock> = new Map();
  private lockOverlays: Map<string, HTMLElement> = new Map();

  constructor(quill: Quill) {
    this.quill = quill;
    this.lastContent = quill.getText();
  }

  getQuill(): Quill {
    return this.quill;
  }

  getContent(): string {
    return this.quill.getText();
  }

  getSelection(): Range | null {
    return this.quill.getSelection();
  }

  setContent(content: string): void {
    this.ignoreNextChange = true;
    this.quill.setText(content);
    this.lastContent = content;
    this.ignoreNextChange = false;
  }

  deltaToOps(delta: DeltaOperation[], oldContent: string): Op[] {
    const ops: Op[] = [];
    let position = 0;

    for (const d of delta) {
      if (d.insert !== undefined) {
        const text = typeof d.insert === 'string' ? d.insert : '\n';
        ops.push({
          type: 'insert',
          position,
          text,
          attributes: d.attributes as Record<string, unknown> | undefined
        });
        position += text.length;
      } else if (d.delete !== undefined) {
        ops.push({
          type: 'delete',
          position,
          length: d.delete
        });
      } else if (d.retain !== undefined) {
        if (d.attributes) {
          ops.push({
            type: 'retain',
            position,
            length: d.retain,
            attributes: d.attributes as Record<string, unknown>
          });
        }
        position += d.retain;
      }
    }

    return ops.filter(op => {
      if (op.type === 'retain' && !op.attributes) return false;
      if (op.type === 'insert' && op.text === '') return false;
      if (op.type === 'delete' && op.length === 0) return false;
      return true;
    });
  }

  opsToDelta(ops: Op[]): DeltaOperation[] {
    const delta: DeltaOperation[] = [];
    let currentPos = 0;

    const sortedOps = [...ops].sort((a, b) => a.position - b.position);

    for (const op of sortedOps) {
      if (op.position > currentPos) {
        delta.push({ retain: op.position - currentPos });
        currentPos = op.position;
      }

      if (op.type === 'insert') {
        delta.push({
          insert: op.text,
          attributes: op.attributes
        });
        currentPos += op.text.length;
      } else if (op.type === 'delete') {
        delta.push({ delete: op.length });
      } else if (op.type === 'retain' && op.attributes) {
        delta.push({
          retain: op.length,
          attributes: op.attributes
        });
        currentPos += op.length;
      }
    }

    return delta;
  }

  applyRemoteOperation(operation: Operation): void {
    this.ignoreNextChange = true;
    
    const delta = this.opsToDelta(operation.ops);
    if (delta.length > 0) {
      this.quill.updateContents(delta as any, 'silent');
      this.lastContent = this.quill.getText();
    }

    this.ignoreNextChange = false;
  }

  shouldIgnoreChange(): boolean {
    return this.ignoreNextChange;
  }

  handleTextChange(
    delta: DeltaOperation[],
    oldDelta: DeltaOperation[],
    source: string
  ): { ops: Op[]; oldContent: string } | null {
    if (source !== 'user' || this.ignoreNextChange) {
      return null;
    }

    const oldContent = this.lastContent;
    const ops = this.deltaToOps(delta, oldContent);

    if (ops.length === 0) {
      return null;
    }

    for (const op of ops) {
      if (this.isOpInLockedRegion(op)) {
        this.ignoreNextChange = true;
        this.quill.setText(this.lastContent);
        this.ignoreNextChange = false;
        return null;
      }
    }

    this.lastContent = this.quill.getText();
    return { ops, oldContent };
  }

  handleSelectionChange(
    range: Range | null,
    oldRange: Range | null,
    source: string
  ): { index: number; length: number } | null {
    if (source !== 'user' || this.ignoreNextChange) {
      return null;
    }

    const now = Date.now();
    if (now - this.lastCursorUpdate < this.cursorUpdateThrottle) {
      return null;
    }
    this.lastCursorUpdate = now;

    if (!range) {
      this.lastCursor = null;
      return null;
    }

    if (this.lastCursor &&
        this.lastCursor.index === range.index &&
        this.lastCursor.length === range.length) {
      return null;
    }

    this.lastCursor = range;
    return { index: range.index, length: range.length };
  }

  applyRemoteCursor(cursor: CursorPosition): void {
    const container = this.quill.container;
    this.updateRemoteCursorDisplay(container, cursor);
  }

  private updateRemoteCursorDisplay(container: HTMLElement, cursor: CursorPosition): void {
    const cursorsContainer = container.querySelector('.remote-cursors') as HTMLElement;
    if (!cursorsContainer) return;

    let cursorEl = cursorsContainer.querySelector(`[data-user-id="${cursor.userId}"]`) as HTMLElement;
    if (!cursorEl) {
      cursorEl = document.createElement('div');
      cursorEl.className = 'remote-cursor';
      cursorEl.setAttribute('data-user-id', cursor.userId);
      cursorEl.innerHTML = `
        <div class="remote-cursor-caret" style="color: ${cursor.color}"></div>
        <div class="remote-cursor-label" style="background: ${cursor.color}">${cursor.userName}</div>
      `;
      cursorsContainer.appendChild(cursorEl);
    }

    const bounds = this.quill.getBounds(cursor.index, cursor.length);
    if (bounds) {
      const editorContainer = container.querySelector('.ql-container') as HTMLElement;
      const containerRect = editorContainer.getBoundingClientRect();
      const editorRect = container.querySelector('.ql-editor')?.getBoundingClientRect();
      
      if (editorRect) {
        const left = bounds.left + editorRect.left - containerRect.left;
        const top = bounds.top + editorRect.top - containerRect.top;
        
        cursorEl.style.left = `${left}px`;
        cursorEl.style.top = `${top}px`;
        cursorEl.style.display = 'block';
      }
    }
  }

  removeRemoteCursor(userId: string, container: HTMLElement): void {
    const cursorEl = container.querySelector(`[data-user-id="${userId}"]`);
    if (cursorEl) {
      cursorEl.remove();
    }
  }

  clearRemoteCursors(container: HTMLElement): void {
    const cursorsContainer = container.querySelector('.remote-cursors');
    if (cursorsContainer) {
      cursorsContainer.innerHTML = '';
    }
  }

  transformLocalSelection(selection: Range, ops: Op[]): Range {
    const newIndex = transformPositionByOperations(selection.index, ops);
    const newEnd = transformPositionByOperations(selection.index + selection.length, ops);
    
    return {
      index: newIndex,
      length: Math.max(0, newEnd - newIndex)
    };
  }

  restoreSelection(selection: Range): void {
    this.ignoreNextChange = true;
    this.quill.setSelection(selection);
    this.ignoreNextChange = false;
  }

  setIgnoreNextChange(ignore: boolean): void {
    this.ignoreNextChange = ignore;
  }

  private isOpInLockedRegion(op: Op): boolean {
    const now = Date.now();
    for (const [, lock] of this.lockedRegions) {
      if (now >= lock.unlockAt) continue;

      const opEnd = op.type === 'insert' ? op.position + op.text.length : op.position + op.length;
      if (op.position < lock.end && lock.start < opEnd) {
        return true;
      }
    }
    return false;
  }

  isPositionInLockedRegion(index: number, length: number = 0): boolean {
    const now = Date.now();
    const end = index + length;
    for (const [, lock] of this.lockedRegions) {
      if (now >= lock.unlockAt) continue;
      if (index < lock.end && lock.start < end) {
        return true;
      }
    }
    return false;
  }

  applyLock(lock: TextLock): void {
    this.lockedRegions.set(lock.lockId, lock);
    this.renderLockOverlay(lock);
  }

  removeLock(lockId: string): void {
    this.lockedRegions.delete(lockId);
    const overlay = this.lockOverlays.get(lockId);
    if (overlay) {
      overlay.remove();
      this.lockOverlays.delete(lockId);
    }
  }

  private renderLockOverlay(lock: TextLock): void {
    const container = this.quill.container;
    const editorRoot = container.querySelector('.ql-editor') as HTMLElement;
    if (!editorRoot) return;

    let overlay = this.lockOverlays.get(lock.lockId);
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'conflict-lock-overlay';
      overlay.setAttribute('data-lock-id', lock.lockId);
      overlay.innerHTML = `<div class="lock-label">🔒 ${lock.reason}</div>`;
      container.querySelector('.ql-container')?.appendChild(overlay);
      this.lockOverlays.set(lock.lockId, overlay);
    }

    const startBounds = this.quill.getBounds(Math.min(lock.start, this.quill.getText().length - 1));
    const endBounds = this.quill.getBounds(Math.min(lock.end, this.quill.getText().length - 1));

    if (startBounds && endBounds) {
      const qlContainer = container.querySelector('.ql-container') as HTMLElement;
      const containerRect = qlContainer.getBoundingClientRect();
      const editorRect = editorRoot.getBoundingClientRect();

      const top = startBounds.top + editorRect.top - containerRect.top;
      const left = startBounds.left + editorRect.left - containerRect.left;
      const bottom = endBounds.bottom + editorRect.top - containerRect.top;
      const right = endBounds.right + editorRect.left - containerRect.left;

      overlay.style.top = `${top}px`;
      overlay.style.left = `${left}px`;
      overlay.style.width = `${right - left}px`;
      overlay.style.height = `${bottom - top}px`;
      overlay.style.display = 'block';
    }
  }

  refreshLockOverlays(): void {
    const now = Date.now();
    const expired: string[] = [];

    for (const [lockId, lock] of this.lockedRegions) {
      if (now >= lock.unlockAt) {
        expired.push(lockId);
      } else {
        this.renderLockOverlay(lock);
      }
    }

    for (const lockId of expired) {
      this.removeLock(lockId);
    }
  }

  clearAllLocks(): void {
    for (const [lockId] of this.lockOverlays) {
      const overlay = this.lockOverlays.get(lockId);
      if (overlay) {
        overlay.remove();
      }
    }
    this.lockOverlays.clear();
    this.lockedRegions.clear();
  }

  getLockedRegions(): TextLock[] {
    const now = Date.now();
    const locks: TextLock[] = [];
    for (const [, lock] of this.lockedRegions) {
      if (now < lock.unlockAt) {
        locks.push(lock);
      }
    }
    return locks;
  }
}
