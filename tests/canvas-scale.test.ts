import assert from 'node:assert/strict';
import test from 'node:test';
import { CanvasSpatialIndex, viewportBounds } from '../src/client/canvas/spatial-index.ts';
import type { CanvasDocumentV1, CanvasNodeRecord } from '../src/shared/canvas-types.ts';

function graph(size: number): CanvasDocumentV1 {
  const nodes: CanvasNodeRecord[] = Array.from({ length: size }, (_, index) => ({
    id: `node-${index}`, type: 'spatial/note', x: index * 350 - 350, y: 0, width: 200, height: 100, data: {},
  }));
  const edges = nodes.slice(1).map((node, index) => ({
    id: `edge-${index}`, fromNode: nodes[index]!.id, fromPort: 'out', toNode: node.id, toPort: 'in', kind: 'any' as const,
  }));
  edges.push({ id: 'crossing', fromNode: nodes[0]!.id, fromPort: 'out', toNode: nodes.at(-1)!.id, toPort: 'in', kind: 'any' });
  return { version: 1, sequenceNodeId: 'film-output', nodes, edges, frames: [] };
}

for (const size of [100, 1000]) {
  test(`${size} nodes preserve crossing wires while keeping viewport work local`, () => {
    const document = graph(size);
    const index = new CanvasSpatialIndex(document, new Map());
    const initial = viewportBounds({ x: 0, y: 0, zoom: 1 }, 600, 160);
    assert.deepEqual(index.queryNodes(initial).map(node => node.id), ['node-1', 'node-2']);
    const visible = index.queryEdges(initial).map(({ edge }) => edge.id);
    assert.ok(visible.includes('crossing'));
    assert.ok(visible.length <= 5, `Found ${visible.length} visible wires in a graph with ${size} wires`);

    const far = viewportBounds({ x: -(size - 3) * 350, y: 0, zoom: 1 }, 600, 160);
    assert.ok(index.queryNodes(far).every(node => node.x >= (size - 3) * 350));
    assert.ok(index.queryEdges(far).some(({ edge }) => edge.id === 'crossing'));

    const moved = index.withDraft(new Map([['node-1', { x: 700, y: 80, width: 260 }]]));
    assert.deepEqual(moved.queryNodes(initial).map(node => node.id), ['node-2']);
    assert.ok(moved.queryEdges(initial).some(({ edge, d }) => edge.id === 'edge-0' && d.includes('700')));
    assert.equal(index.queryNodes(initial)[0]?.id, 'node-1');
  });
}
