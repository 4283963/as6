import type { Op, CursorPosition } from './types';
import { transformPosition, transformPositionByOperations } from './ot';

export function transformCursor(
  cursor: CursorPosition,
  op: Op
): CursorPosition {
  const newIndex = transformPosition(cursor.index, op);
  let newLength = cursor.length;

  if (cursor.length > 0) {
    const endPosition = cursor.index + cursor.length;
    const newEndPosition = transformPosition(endPosition, op);
    newLength = Math.max(0, newEndPosition - newIndex);
  }

  return {
    ...cursor,
    index: newIndex,
    length: newLength
  };
}

export function transformCursorByOperations(
  cursor: CursorPosition,
  ops: Op[]
): CursorPosition {
  const newIndex = transformPositionByOperations(cursor.index, ops);
  let newLength = cursor.length;

  if (cursor.length > 0) {
    const endPosition = cursor.index + cursor.length;
    const newEndPosition = transformPositionByOperations(endPosition, ops);
    newLength = Math.max(0, newEndPosition - newIndex);
  }

  return {
    ...cursor,
    index: newIndex,
    length: newLength
  };
}

export function transformCursors(
  cursors: Map<string, CursorPosition>,
  ops: Op[],
  excludeUserId?: string
): Map<string, CursorPosition> {
  const newCursors = new Map<string, CursorPosition>();

  for (const [userId, cursor] of cursors) {
    if (userId === excludeUserId) {
      newCursors.set(userId, cursor);
    } else {
      newCursors.set(userId, transformCursorByOperations(cursor, ops));
    }
  }

  return newCursors;
}

export function validateCursor(cursor: CursorPosition, contentLength: number): boolean {
  if (cursor.index < 0 || cursor.index > contentLength) {
    return false;
  }
  if (cursor.length < 0) {
    return false;
  }
  if (cursor.index + cursor.length > contentLength) {
    return false;
  }
  return true;
}

export function clampCursor(cursor: CursorPosition, contentLength: number): CursorPosition {
  const clampedIndex = Math.max(0, Math.min(cursor.index, contentLength));
  const clampedLength = Math.max(0, Math.min(cursor.length, contentLength - clampedIndex));

  return {
    ...cursor,
    index: clampedIndex,
    length: clampedLength
  };
}

const COLORS = [
  '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4',
  '#FFEAA7', '#DDA0DD', '#98D8C8', '#F7DC6F',
  '#BB8FCE', '#85C1E9', '#F8B500', '#00CED1'
];

export function generateUserColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = ((hash << 5) - hash) + userId.charCodeAt(i);
    hash = hash & hash;
  }
  const index = Math.abs(hash) % COLORS.length;
  return COLORS[index];
}
