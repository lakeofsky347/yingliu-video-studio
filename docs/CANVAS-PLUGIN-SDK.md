# Infinite Canvas Plugin SDK

`yingliu-video-studio` exposes an infinite canvas with a Canvas2D grid, SVG connections and guides, and a virtualized React node layer.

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

## Tools and commands

Register a tool with `onPointerDown(ctx, { x, y })` to add it to the canvas toolbar. The callback receives world coordinates from a primary pointer action on empty canvas. An optional `onActivate(ctx)` returns cleanup for switching tools, project changes, unmounting, or unregistering. The five built-in tool IDs are reserved.

Register a command with `run(ctx)` and a group to make it available in the command palette. Commands and tools can use canvas-local letter or digit shortcuts such as `J` or `Alt+J`. The workbench keeps its built-in and clipboard shortcuts.

Each pack is validated before registration. IDs must be unique within each entry list. A later registration can override a previous entry and disposing it restores that entry. Port callbacks must return unique IDs, compatible directions and valid kinds. If a callback returns invalid ports, the card keeps its other functions and those ports are unavailable. Card render errors stay on the affected card. Tool and command errors appear in workbench feedback.

Dynamic third-party port definitions are evaluated in the client. The host validates the document, its references, sequence constraints and revision, and controls which bindings can enter production. SDK callbacks run as trusted client plugin code.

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

AI media nodes reserve a stable request ID in their project before dispatch, then recover the original receipt through the host task APIs. Undo and redo preserve the current request association. A retry of an unconfirmed submission reuses that ID. A new generation is an explicit action. The workbench can discard a reservation after the host verifies in its submission queue that no task was accepted for it. Reference uploads require project-scoped consent from the workbench and the current production policy.

Select an adopted project asset as a media node's `data.outputAssetId`. A generation candidate or a task ID has no output asset until the task has been adopted. Image, text and reference wires update shot bindings. Audio and video wires to shot inputs update shot-anchored clips under the current production policy. Existing clip timing and properties survive reconciliation. Disconnecting the final wire for a binding removes that binding while retaining the asset.

## Persistence & Layout Decoupling

The canvas state is persisted at `project.extensions.canvas` (`CanvasDocumentV1`).
- Layout-only mutations (node positions, sizes, frames, notes, comments, viewport) pass `isLayoutOnlyProjectDiff(prev, next) === true`.
- `StudioService` saves layout changes under `'canvas-layout'`. A fresh preview remains valid for the new project revision, and its `previewContentRevision` identifies the existing player and thumbnails.

## Agent Spatial Tool (`video_canvas`) & Live Presence

Registered in `src/host/session-tools.ts`, backed by RPC endpoints `canvas.inspect`, `canvas.mutate`, and `canvas.layout`:

- **`action: 'inspect'`**: Paginated read (`offset >= 0`, `limit` 1–60, default 30). Returns `nodes`, `edges`, `frames`, `totalNodes`, `nextOffset`, `sequenceNodeId`, `viewport`.
- **`action: 'mutate'`**: Requires `expectedRevision`. Supports `upsertNodes`, `removeNodeIds` (plugin/note/draft nodes only; main shots/assets/film-output are protected), `upsertEdges`, `removeEdgeIds`, `upsertFrames`, `removeFrameIds`, `promoteDraftNodeId`, `demoteShotId`. Returns `focusNodeId`.
- **`action: 'layout'`**: Requires `expectedRevision`. Supports `layoutAction: 'arrange' | 'align' | 'group'`. Always saves with `skipPreviewRefresh: true`.

When a DSH session mutates or rearranges the canvas, `ProjectHub` records a 45-second TTL `CanvasAgentPresence` entry on `StudioSnapshot.activeAgents`. `InfiniteCanvas` renders a pulsing agent badge on the affected nodes, and `VideoCard` exposes a **定位画布节点 / Locate canvas node** button when `focusNodeId` is present.
