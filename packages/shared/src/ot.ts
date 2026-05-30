import type { Op, InsertOp, DeleteOp, Operation } from './types';

export function transformPosition(position: number, op: Op): number {
  switch (op.type) {
    case 'insert':
      if (op.position <= position) {
        return position + op.text.length;
      }
      return position;

    case 'delete':
      if (op.position + op.length <= position) {
        return position - op.length;
      } else if (op.position < position) {
        return op.position;
      }
      return position;

    case 'retain':
      return position;

    default:
      return position;
  }
}

export function transformPositionByOperations(position: number, ops: Op[]): number {
  let newPosition = position;
  for (const op of ops) {
    newPosition = transformPosition(newPosition, op);
  }
  return newPosition;
}

function transformInsertAgainstInsert(a: InsertOp, b: InsertOp): InsertOp {
  if (a.position < b.position) {
    return a;
  }
  if (a.position > b.position) {
    return { ...a, position: a.position + b.text.length };
  }
  return { ...a, position: a.position + b.text.length };
}

function transformInsertAgainstDelete(a: InsertOp, b: DeleteOp): InsertOp {
  if (a.position <= b.position) {
    return a;
  }
  if (a.position >= b.position + b.length) {
    return { ...a, position: a.position - b.length };
  }
  return { ...a, position: b.position };
}

function transformDeleteAgainstInsert(a: DeleteOp, b: InsertOp): DeleteOp {
  if (b.position <= a.position) {
    return { ...a, position: a.position + b.text.length };
  }
  if (b.position >= a.position + a.length) {
    return a;
  }
  return { ...a, length: a.length + b.text.length };
}

function transformDeleteAgainstDelete(a: DeleteOp, b: DeleteOp): DeleteOp | null {
  const aEnd = a.position + a.length;
  const bEnd = b.position + b.length;

  if (aEnd <= b.position) {
    return a;
  }
  if (a.position >= bEnd) {
    return { ...a, position: a.position - b.length };
  }
  if (a.position <= b.position && aEnd >= bEnd) {
    return { ...a, length: a.length - b.length };
  }
  if (a.position <= b.position && aEnd <= bEnd) {
    return { ...a, length: b.position - a.position };
  }
  if (a.position >= b.position && aEnd >= bEnd) {
    return { ...a, position: b.position, length: aEnd - bEnd };
  }
  return null;
}

export function transformOp(a: Op, b: Op): Op | null {
  if (a.type === 'insert' && b.type === 'insert') {
    return transformInsertAgainstInsert(a, b);
  }
  if (a.type === 'insert' && b.type === 'delete') {
    return transformInsertAgainstDelete(a, b);
  }
  if (a.type === 'delete' && b.type === 'insert') {
    return transformDeleteAgainstInsert(a, b);
  }
  if (a.type === 'delete' && b.type === 'delete') {
    return transformDeleteAgainstDelete(a, b);
  }
  if (a.type === 'retain') {
    return { ...a, position: transformPosition(a.position, b) };
  }
  if (b.type === 'retain') {
    return a;
  }
  return a;
}

export function transformOperation(
  incomingOps: Op[],
  concurrentOps: Op[]
): Op[] {
  let result = [...incomingOps];
  
  for (const concurrentOp of concurrentOps) {
    const transformed: Op[] = [];
    for (const op of result) {
      const transformedOp = transformOp(op, concurrentOp);
      if (transformedOp) {
        transformed.push(transformedOp);
      }
    }
    result = transformed;
  }
  
  return result;
}

export function applyOp(content: string, op: Op): string {
  switch (op.type) {
    case 'insert':
      return content.slice(0, op.position) + op.text + content.slice(op.position);

    case 'delete':
      return content.slice(0, op.position) + content.slice(op.position + op.length);

    case 'retain':
      return content;

    default:
      return content;
  }
}

export function applyOperations(content: string, ops: Op[]): string {
  let result = content;
  for (const op of ops) {
    result = applyOp(result, op);
  }
  return result;
}

export function invertOp(op: Op, content: string): Op {
  switch (op.type) {
    case 'insert':
      return {
        type: 'delete',
        position: op.position,
        length: op.text.length
      };

    case 'delete':
      return {
        type: 'insert',
        position: op.position,
        text: content.slice(op.position, op.position + op.length)
      };

    case 'retain':
      return op;

    default:
      return op;
  }
}

export function mergeOperations(op1: Operation, op2: Operation): Operation {
  return {
    ...op2,
    ops: [...op1.ops, ...op2.ops],
    version: op2.version
  };
}

export function normalizeOps(ops: Op[]): Op[] {
  if (ops.length === 0) return ops;

  const normalized: Op[] = [];
  let current = ops[0];

  for (let i = 1; i < ops.length; i++) {
    const next = ops[i];

    if (
      current.type === 'insert' &&
      next.type === 'insert' &&
      current.position + current.text.length === next.position
    ) {
      current = {
        ...current,
        text: current.text + next.text
      };
      continue;
    }

    if (
      current.type === 'delete' &&
      next.type === 'delete' &&
      next.position === current.position + current.length
    ) {
      current = {
        ...current,
        length: current.length + next.length
      };
      continue;
    }

    if (
      current.type === 'delete' &&
      next.type === 'insert' &&
      current.position === next.position &&
      current.length === next.text.length
    ) {
      normalized.push({
        type: 'insert',
        position: current.position,
        text: next.text
      });
      if (i + 1 < ops.length) {
        current = ops[i + 1];
        i++;
      } else {
        current = null as unknown as Op;
      }
      continue;
    }

    normalized.push(current);
    current = next;
  }

  if (current) {
    normalized.push(current);
  }

  return normalized;
}

export function detectConflict(op1: Op[], op2: Op[]): boolean {
  for (const a of op1) {
    for (const b of op2) {
      if (a.type === 'delete' && b.type === 'delete') {
        const aEnd = a.position + a.length;
        const bEnd = b.position + b.length;
        if (a.position < bEnd && b.position < aEnd) {
          return true;
        }
      }
      if (a.type === 'insert' && b.type === 'delete') {
        if (b.position <= a.position && a.position < b.position + b.length) {
          return true;
        }
      }
      if (a.type === 'delete' && b.type === 'insert') {
        if (a.position <= b.position && b.position < a.position + a.length) {
          return true;
        }
      }
    }
  }
  return false;
}

export function resolveConflict(
  localOps: Op[],
  remoteOps: Op[],
  priority: 'local' | 'remote' = 'remote'
): { transformedLocal: Op[]; transformedRemote: Op[] } {
  if (priority === 'remote') {
    const transformedLocal = transformOperation(localOps, remoteOps);
    return {
      transformedLocal,
      transformedRemote: remoteOps
    };
  } else {
    const transformedRemote = transformOperation(remoteOps, localOps);
    return {
      transformedLocal: localOps,
      transformedRemote
    };
  }
}
