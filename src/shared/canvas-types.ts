export type CanvasPortKind = 'shot' | 'image' | 'video' | 'audio' | 'text' | 'prompt' | 'depth' | 'any';
export type CanvasPortDirection = 'input' | 'output';
export type CanvasEdgeRole = 'asset' | 'reference' | 'first_frame' | 'last_frame' | 'sequence' | 'data';
export type CanvasFrameColor = 'neutral' | 'blue' | 'violet' | 'amber' | 'green' | 'rose';
export type CanvasLod = 'micro' | 'compact' | 'full';

export interface CanvasPortSpec {
  id: string;
  label: string;
  direction: CanvasPortDirection;
  kind: CanvasPortKind;
  multiple?: boolean;
  role?: CanvasEdgeRole;
}

export interface CanvasNodeRecord {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex?: number;
  collapsed?: boolean;
  locked?: boolean;
  frameId?: string;
  refId?: string;
  data: Record<string, unknown>;
}

export interface CanvasEdgeRecord {
  id: string;
  fromNode: string;
  fromPort: string;
  toNode: string;
  toPort: string;
  kind: CanvasPortKind;
  role?: CanvasEdgeRole;
}

export interface CanvasFrameRecord {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: CanvasFrameColor;
  collapsed?: boolean;
}

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasDocumentV1 {
  version: 1;
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  frames: CanvasFrameRecord[];
  sequenceNodeId: string;
  viewport?: CanvasViewport;
}

export interface CanvasAgentPresence {
  sessionId: string;
  label: string;
  role: string;
  nodeIds: string[];
  status: string;
  updatedAt: string;
}

export const CANVAS_SEQUENCE_NODE_ID = 'film-output';
export const CANVAS_NODE_TYPES = {
  shot: 'storyboard/shot',
  draftShot: 'storyboard/draft-shot',
  filmOutput: 'storyboard/film-output',
  assetImage: 'asset/image',
  assetText: 'asset/text',
  assetAudio: 'asset/audio',
  assetVideo: 'asset/video',
  note: 'spatial/note',
  comment: 'spatial/comment',
  compare: 'spatial/compare',
  subgraph: 'spatial/subgraph',
  aiPrompt: 'ai/prompt',
  aiImageGen: 'ai/image-gen',
  aiVideoGen: 'ai/video-gen',
  aiLipSync: 'ai/lip-sync',
  aiAudioGen: 'ai/audio-gen',
  codeScene: 'code/scene',
  previzBlender: 'previz/blender',
  reviewContactSheet: 'review/contact-sheet',
  reviewCutDetect: 'review/cut-detect',
} as const;
