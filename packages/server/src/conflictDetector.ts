import { v4 as uuidv4 } from 'uuid';
import type { Op, EditRegion, TextLock } from '@collab/shared';

export interface ConflictDetectorConfig {
  timeWindowMs: number;
  minOverlappingOps: number;
  minOverlappingUsers: number;
  lockDurationMs: number;
  regionPadding: number;
}

const DEFAULT_CONFIG: ConflictDetectorConfig = {
  timeWindowMs: 500,
  minOverlappingOps: 3,
  minOverlappingUsers: 2,
  lockDurationMs: 500,
  regionPadding: 5
};

interface TrackedOp {
  userId: string;
  region: EditRegion;
  timestamp: number;
}

export class ConflictDetector {
  private config: ConflictDetectorConfig;
  private recentOps: Map<string, TrackedOp[]> = new Map();
  private activeLocks: Map<string, TextLock> = new Map();
  private lockTimers: Map<string, NodeJS.Timeout> = new Map();

  constructor(config?: Partial<ConflictDetectorConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  opToRegion(userId: string, op: Op): EditRegion {
    switch (op.type) {
      case 'insert':
        return {
          start: op.position,
          end: op.position + op.text.length,
          userId,
          timestamp: Date.now(),
          opType: 'insert'
        };
      case 'delete':
        return {
          start: op.position,
          end: op.position + op.length,
          userId,
          timestamp: Date.now(),
          opType: 'delete'
        };
      case 'retain':
        return {
          start: op.position,
          end: op.position + op.length,
          userId,
          timestamp: Date.now(),
          opType: 'retain'
        };
    }
  }

  regionsOverlap(a: EditRegion, b: EditRegion): boolean {
    return a.start < b.end && b.start < a.end;
  }

  mergeRegions(regions: EditRegion[]): { start: number; end: number } {
    if (regions.length === 0) return { start: 0, end: 0 };
    let start = Infinity;
    let end = -Infinity;
    for (const r of regions) {
      start = Math.min(start, r.start);
      end = Math.max(end, r.end);
    }
    return { start, end };
  }

  recordOperation(docId: string, userId: string, ops: Op[]): void {
    if (!this.recentOps.has(docId)) {
      this.recentOps.set(docId, []);
    }

    const trackedList = this.recentOps.get(docId)!;
    const now = Date.now();

    for (const op of ops) {
      trackedList.push({
        userId,
        region: this.opToRegion(userId, op),
        timestamp: now
      });
    }

    this.pruneOldOps(docId, now);
  }

  private pruneOldOps(docId: string, now: number): void {
    const trackedList = this.recentOps.get(docId);
    if (!trackedList) return;

    const cutoff = now - this.config.timeWindowMs;
    const pruned = trackedList.filter(t => t.timestamp >= cutoff);
    this.recentOps.set(docId, pruned);
  }

  detectConflict(docId: string): TextLock | null {
    const trackedList = this.recentOps.get(docId);
    if (!trackedList || trackedList.length < this.config.minOverlappingOps) {
      return null;
    }

    const now = Date.now();
    const recentOps = trackedList.filter(t => t.timestamp >= now - this.config.timeWindowMs);
    if (recentOps.length < this.config.minOverlappingOps) {
      return null;
    }

    const uniqueUsers = new Set(recentOps.map(t => t.userId));
    if (uniqueUsers.size < this.config.minOverlappingUsers) {
      return null;
    }

    const overlappingGroups: EditRegion[][] = [];
    const assigned = new Set<number>();

    for (let i = 0; i < recentOps.length; i++) {
      if (assigned.has(i)) continue;

      const group: EditRegion[] = [recentOps[i].region];
      assigned.add(i);

      for (let j = i + 1; j < recentOps.length; j++) {
        if (assigned.has(j)) continue;

        if (this.regionsOverlap(recentOps[i].region, recentOps[j].region)) {
          group.push(recentOps[j].region);
          assigned.add(j);
        }
      }

      if (group.length >= this.config.minOverlappingOps) {
        const groupUsers = new Set(group.map(r => r.userId));
        if (groupUsers.size >= this.config.minOverlappingUsers) {
          overlappingGroups.push(group);
        }
      }
    }

    if (overlappingGroups.length === 0) {
      return null;
    }

    let largestGroup = overlappingGroups[0];
    for (const group of overlappingGroups) {
      if (group.length > largestGroup.length) {
        largestGroup = group;
      }
    }

    const merged = this.mergeRegions(largestGroup);
    const involvedUsers = [...new Set(largestGroup.map(r => r.userId))];

    for (const [, existingLock] of this.activeLocks) {
      if (existingLock.docId === docId) {
        const lockOverlaps = merged.start < existingLock.end && existingLock.start < merged.end;
        if (lockOverlaps && now < existingLock.unlockAt) {
          return null;
        }
      }
    }

    const padding = this.config.regionPadding;
    const lock: TextLock = {
      lockId: uuidv4(),
      docId,
      start: Math.max(0, merged.start - padding),
      end: merged.end + padding,
      reason: `多人同时编辑区域 ${merged.start}-${merged.end}`,
      lockedBy: involvedUsers,
      lockedAt: now,
      unlockAt: now + this.config.lockDurationMs
    };

    this.activeLocks.set(lock.lockId, lock);
    this.recentOps.set(docId, []);

    return lock;
  }

  scheduleUnlock(
    lockId: string,
    callback: (lock: TextLock) => void
  ): void {
    const lock = this.activeLocks.get(lockId);
    if (!lock) return;

    const delay = Math.max(0, lock.unlockAt - Date.now());

    const timer = setTimeout(() => {
      const activeLock = this.activeLocks.get(lockId);
      if (activeLock) {
        callback(activeLock);
        this.activeLocks.delete(lockId);
      }
      this.lockTimers.delete(lockId);
    }, delay);

    this.lockTimers.set(lockId, timer);
  }

  isRegionLocked(docId: string, start: number, end: number): boolean {
    const now = Date.now();
    for (const [, lock] of this.activeLocks) {
      if (lock.docId === docId && now < lock.unlockAt) {
        if (start < lock.end && lock.start < end) {
          return true;
        }
      }
    }
    return false;
  }

  getActiveLocks(docId: string): TextLock[] {
    const now = Date.now();
    const locks: TextLock[] = [];
    for (const [, lock] of this.activeLocks) {
      if (lock.docId === docId && now < lock.unlockAt) {
        locks.push(lock);
      }
    }
    return locks;
  }

  removeLock(lockId: string): void {
    this.activeLocks.delete(lockId);
    const timer = this.lockTimers.get(lockId);
    if (timer) {
      clearTimeout(timer);
      this.lockTimers.delete(lockId);
    }
  }

  clearDoc(docId: string): void {
    this.recentOps.delete(docId);
    const locksToRemove: string[] = [];
    for (const [lockId, lock] of this.activeLocks) {
      if (lock.docId === docId) {
        locksToRemove.push(lockId);
      }
    }
    for (const lockId of locksToRemove) {
      this.removeLock(lockId);
    }
  }

  destroy(): void {
    for (const [, timer] of this.lockTimers) {
      clearTimeout(timer);
    }
    this.lockTimers.clear();
    this.activeLocks.clear();
    this.recentOps.clear();
  }
}
