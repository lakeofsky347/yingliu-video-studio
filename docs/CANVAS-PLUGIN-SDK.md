# Infinite Canvas Plugin SDK

`yingliu-video-studio` v3.0 exposes a plugin-based hybrid infinite canvas (**Canvas2D dot matrix + SVG Bezier wires & alignment guides + GPU-transformed virtualized DOM/React node layer**).

## Registry Access

At client startup (`src/client/index.tsx`), all six built-in packs are registered idempotently and the live registry is exposed at:

```ts
globalThis.__YINGLIU_CANVAS_REGISTRY__
```

Third-party DSH plugins can register custom node types, tools, or commands at runtime and receive live subscription updates:

```ts
const registry = globalThis.__YINGLIU_CANVAS_REGISTRY__;
const dispose = registry?.registerPack({
  id: 'vendor.my-pack',
  name: () => 'My Pack',
  nodes: [
    {
      type: 'vendor/custom-card',
      category: 'spatial',
      title: () => 'Custom Card',
      icon: 'spark',
      defaultSize: { width: 240, height: 140 },
      resizable: true,
      creatable: true,
      defaultData: () => ({ text: '' }),
      ports: () => [
        { id: 'in', label: 'In', direction: 'input', kind: 'text', role: 'data' },
        { id: 'out', label: 'Out', direction: 'output', kind: 'text', multiple: true, role: 'data' },
      ],
      renderCard: ({ node, ctx }) => (
        <div style={{ padding: 10 }}>
          {String(node.data.text ?? '')}
          <button onClick={() => ctx.updateNodeData(node.id, { text: 'Updated' })}>
            Update
          </button>
        </div>
      ),
    },
  ],
});
```

Call `dispose()` in your plugin's `ctx.effect` cleanup to unregister cleanly.

## Core Types

All SDK contracts live in:
- `src/shared/canvas-types.ts` — `CanvasDocumentV1`, `CanvasNodeRecord`, `CanvasEdgeRecord`, `CanvasFrameRecord`, `CanvasPortKind`, `CanvasPortSpec`, `CanvasViewport`, `CanvasAgentPresence`.
- `src/shared/canvas-plugin-sdk.ts` — `CanvasPluginPack`, `CanvasNodePlugin`, `CanvasToolPlugin`, `CanvasCommandPlugin`, `CanvasRuntimeContext`, `CanvasNodeRenderProps`.

### Built-in Node Packs (`src/client/canvas/packs/`)

| Pack ID | Nodes |
| --- | --- |
| `builtin.spatial` | `spatial/note`, `spatial/comment`, `spatial/compare`, `spatial/subgraph` |
| `builtin.assets` | `asset/image`, `asset/text`, `asset/audio`, `asset/video` |
| `builtin.storyboard` | `storyboard/shot`, `storyboard/draft-shot`, `storyboard/film-output` |
| `builtin.ai` | `ai/prompt`, `ai/image-gen`, `ai/video-gen`, `ai/lip-sync`, `ai/audio-gen` |
| `builtin.code3d` | `code/scene`, `previz/blender` |
| `builtin.review` | `review/contact-sheet`, `review/cut-detect` |

> **Security & policy contract**: AI generation nodes MUST route through `ctx.mediaCommand`, respect `assertProductionOperation`, and obtain explicit user upload confirmation via `ctx.confirmAction` + `media.authorize-upload` before transmitting any local reference assets.

## Persistence & Layout Decoupling

The canvas state is persisted at `project.extensions.canvas` (`CanvasDocumentV1`).
- Layout-only mutations (node positions, sizes, frames, notes, comments, viewport) pass `isLayoutOnlyProjectDiff(prev, next) === true`.
- `StudioService` saves these under history group `'canvas-layout'` with `{ skipPreviewRefresh: true }`, avoiding unnecessary preview rebuilds while keeping `previewRevision` intact.

## Agent Spatial Tool (`video_canvas`) & Live Presence

Registered in `src/host/session-tools.ts`, backed by RPC endpoints `canvas.inspect`, `canvas.mutate`, and `canvas.layout`:

- **`action: 'inspect'`**: Paginated read (`offset >= 0`, `limit` 1–60, default 30). Returns `nodes`, `edges`, `frames`, `totalNodes`, `nextOffset`, `sequenceNodeId`, `viewport`.
- **`action: 'mutate'`**: Requires `expectedRevision`. Supports `upsertNodes`, `removeNodeIds` (plugin/note/draft nodes only; main shots/assets/film-output are protected), `upsertEdges`, `removeEdgeIds`, `upsertFrames`, `removeFrameIds`, `promoteDraftNodeId`, `demoteShotId`. Returns `focusNodeId`.
- **`action: 'layout'`**: Requires `expectedRevision`. Supports `layoutAction: 'arrange' | 'align' | 'group'`. Always saves with `skipPreviewRefresh: true`.

When a DSH session mutates or rearranges the canvas, `ProjectHub` records a 45-second TTL `CanvasAgentPresence` entry on `StudioSnapshot.activeAgents`. `InfiniteCanvas` renders a pulsing agent badge on the affected nodes, and `VideoCard` exposes a **定位画布节点 / Locate canvas node** button when `focusNodeId` is present.
