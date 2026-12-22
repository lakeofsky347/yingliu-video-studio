import type {
  CanvasAgentPresence,
  CanvasDocumentV1,
  CanvasEdgeRecord,
  CanvasFrameRecord,
  CanvasLod,
  CanvasNodeRecord,
  CanvasPortKind,
  CanvasPortSpec,
} from './canvas-types.ts';
import type { Asset, Shot, VideoProject } from './types.ts';

export type {
  CanvasAgentPresence,
  CanvasDocumentV1,
  CanvasEdgeRecord,
  CanvasFrameRecord,
  CanvasLod,
  CanvasNodeRecord,
  CanvasPortKind,
  CanvasPortSpec,
};

export type CanvasNodeCategory = 'spatial' | 'asset' | 'storyboard' | 'ai' | 'code3d' | 'review';

export interface CanvasNodeQuickAction {
  id: string;
  label: string;
  icon: string;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

export interface CanvasRuntimeContext {
  project: VideoProject;
  canvas: CanvasDocumentV1;
  assetUrl: (asset: Asset) => string;
  shotThumbs: Record<string, string>;
  playingShotId: string | null;
  locked: boolean;
  activeAgents: CanvasAgentPresence[];
  fps: number;
  selectedIds: readonly string[];
  updateNode: (nodeId: string, patch: Partial<CanvasNodeRecord>) => void;
  updateNodeData: (nodeId: string, patch: Record<string, unknown>) => void;
  deleteNodes: (nodeIds: string[]) => void;
  duplicateNode: (nodeId: string) => void;
  selectNode: (nodeId: string | null, additive?: boolean) => void;
  openShotSource: (shotId: string) => void;
  openWordEdit: (shotId?: string) => void;
  openPanel: (tab: 'audio' | 'media' | 'source' | 'workflow' | 'spec' | 'history' | 'tasks' | 'exports' | 'environment' | 'previz') => void;
  promoteDraftShot: (nodeId: string) => void;
  demoteShotToDraft: (shotId: string) => void;
  swapDraftIntoShot: (draftNodeId: string, targetShotId: string) => void;
  spawnConnectedNode: (type: string, sourceNodeId: string, sourcePort: string, position: { x: number; y: number }, data?: Record<string, unknown>) => string | null;
  spawnNodes: (nodes: CanvasNodeRecord[], edges?: CanvasEdgeRecord[]) => void;
  requestExport: () => void;
  notify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
  confirmAction: (options: { title: string; body?: string; confirmLabel?: string; tone?: 'danger' | 'default' }) => Promise<boolean>;
  apiCall: <T = unknown>(endpoint: string, payload?: unknown) => Promise<T>;
  refreshProject: () => Promise<boolean>;
  /** Project-scoped RPC. The runtime verifies the originating project before executing asynchronous commands. */
  mediaCommand: <T = unknown>(endpoint: string, payload?: Record<string, unknown>, refreshProject?: boolean) => Promise<T>;
  onOpenSession?: (sessionId: string) => void;
}

export interface CanvasNodeRenderProps<TData extends Record<string, unknown> = Record<string, unknown>> {
  node: CanvasNodeRecord & { data: TData };
  ctx: CanvasRuntimeContext;
  selected: boolean;
  playing: boolean;
  lod: CanvasLod;
  shot?: Shot;
  asset?: Asset;
  incomingEdges: CanvasEdgeRecord[];
  outgoingEdges: CanvasEdgeRecord[];
  activeAgent?: CanvasAgentPresence;
  onStartWire?: (port: CanvasPortSpec, event: { clientX: number; clientY: number }) => void;
}

export interface CanvasNodePlugin<TData extends Record<string, unknown> = Record<string, unknown>> {
  type: string;
  category: CanvasNodeCategory;
  title: () => string;
  description?: () => string;
  icon: string;
  defaultSize: { width: number; height: number };
  minSize?: { width: number; height: number };
  resizable?: boolean;
  defaultData?: () => TData;
  /** Whether users can manually create this node from the quick-add / drop-wire menus. */
  creatable?: boolean;
  ports: (node: CanvasNodeRecord & { data: TData }, canvas: CanvasDocumentV1, project: VideoProject) => CanvasPortSpec[];
  renderCard: (props: CanvasNodeRenderProps<TData>) => unknown;
  quickActions?: (node: CanvasNodeRecord & { data: TData }, ctx: CanvasRuntimeContext) => CanvasNodeQuickAction[];
  searchKeywords?: readonly string[];
}

export interface CanvasToolPlugin {
  id: string;
  label: () => string;
  icon: string;
  shortcut?: string;
  cursor?: string;
  order: number;
  /** Called once when this tool becomes active. Return synchronous cleanup for switching, unregistering or unmounting. */
  onActivate?: (ctx: CanvasRuntimeContext) => void | (() => void);
  /** Primary click on empty canvas, in world coordinates. Called only while the tool is active and canvas is unlocked. */
  onPointerDown?: (ctx: CanvasRuntimeContext, point: CanvasToolPointer) => void | Promise<void>;
}

export interface CanvasToolPointer {
  x: number;
  y: number;
}

export interface CanvasCommandPlugin {
  id: string;
  label: () => string;
  description?: () => string;
  icon: string;
  shortcut?: string;
  group: 'edit' | 'canvas' | 'navigate' | 'export';
  run: (ctx: CanvasRuntimeContext) => void | Promise<void>;
}

export interface CanvasPluginPack {
  id: string;
  name: () => string;
  nodes?: CanvasNodePlugin<any>[];
  tools?: CanvasToolPlugin[];
  commands?: CanvasCommandPlugin[];
}
