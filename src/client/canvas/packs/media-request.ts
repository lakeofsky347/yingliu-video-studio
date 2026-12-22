import type { MediaRequest, MediaTask } from '../../../jobs/contracts.ts';
import type { CanvasNodeRecord } from '../../../shared/canvas-types.ts';

export type CanvasMediaInput = Omit<MediaRequest, 'expectedRevision' | 'uploadConsentId' | 'clientRequestId' | 'ownerSessionId'>;

export interface CanvasMediaRequest {
  version: 1;
  nodeId: string;
  requestId: string;
  input: CanvasMediaInput;
}

/** Ignore metadata inherited by a duplicate node or a copied project. */
export function canvasMediaRequest(node: CanvasNodeRecord, projectId: string): CanvasMediaRequest | undefined {
  const value = node.data.mediaRequest as Partial<CanvasMediaRequest> | undefined;
  if (value?.version !== 1 || value.nodeId !== node.id || value.input?.projectId !== projectId ||
      typeof value.requestId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(value.requestId)) return undefined;
  return value as CanvasMediaRequest;
}

export function findCanvasMediaTask(tasks: MediaTask[], request: CanvasMediaRequest): MediaTask | undefined {
  return tasks.find(task => task.projectId === request.input.projectId && task.clientRequestId === request.requestId);
}

export function canStartCanvasMediaRound(task: MediaTask): boolean {
  return ['ready', 'complete', 'failed', 'cancelled'].includes(task.phase);
}

export function canResumeCanvasMediaTask(task: MediaTask): boolean {
  return !canStartCanvasMediaRound(task) && (task.observation === 'paused' || task.phase === 'unknown');
}

export function sameCanvasMediaInput(a: CanvasMediaInput, b: CanvasMediaInput): boolean {
  // Canonicalize object keys (including parameter order); preserve array order for first/last frames.
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
    return JSON.stringify(value);
  };
  return canonical(a) === canonical(b);
}

export interface CanvasMediaSubmission {
  nodeId: string;
  previousRequestId?: string;
  requestId: string;
  input: CanvasMediaInput;
  destination?: unknown;
}
