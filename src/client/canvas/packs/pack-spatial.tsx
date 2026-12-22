import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasNodePlugin, CanvasPluginPack } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';

const NOTE_TINTS = ['neutral', 'blue', 'violet', 'amber', 'green'] as const;
type NoteTint = (typeof NOTE_TINTS)[number];

const notePlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.note,
  category: 'spatial',
  title: () => t('便签'),
  description: () => t('记录创意想法、分镜备注或修改清单'),
  icon: 'doc',
  defaultSize: { width: 224, height: 156 },
  minSize: { width: 168, height: 112 },
  resizable: true,
  creatable: true,
  searchKeywords: ['note', 'sticky', 'memo', '便签', '备注'],
  defaultData: () => ({ text: '', tint: 'neutral' as NoteTint }),
  ports: () => [
    { id: 'text-out', label: t('文本输出'), direction: 'output', kind: 'text', multiple: true, role: 'data' },
  ],
  renderCard: ({ node, ctx }) => {
    const tint = (typeof node.data.tint === 'string' && NOTE_TINTS.includes(node.data.tint as NoteTint)
      ? node.data.tint
      : 'neutral') as NoteTint;
    const text = typeof node.data.text === 'string' ? node.data.text : '';
    return (
      <div className="vs-ic-note" data-tint={tint}>
        <div className="vs-ic-note-bar">
          <div className="vs-ic-note-swatches" role="group" aria-label={t('便签配色')}>
            {NOTE_TINTS.map(swatch => (
              <button
                key={swatch}
                type="button"
                className={`vs-ic-swatch ${tint === swatch ? 'is-active' : ''}`}
                data-tint={swatch}
                aria-label={swatch}
                disabled={ctx.locked}
                onPointerDown={e => e.stopPropagation()}
                onClick={() => ctx.updateNodeData(node.id, { tint: swatch })}
              />
            ))}
          </div>
          <span className="vs-ic-muted-tag">{t('便签')}</span>
        </div>
        <textarea
          className="vs-ic-note-input"
          value={text}
          disabled={ctx.locked}
          placeholder={t('写下镜头想法、台词或修改备注…')}
          onPointerDown={e => e.stopPropagation()}
          onChange={e => ctx.updateNodeData(node.id, { text: e.target.value })}
        />
      </div>
    );
  },
};

const commentPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.comment,
  category: 'spatial',
  title: () => t('批注'),
  description: () => t('审片图钉评论与解决状态'),
  icon: 'comment',
  defaultSize: { width: 220, height: 124 },
  minSize: { width: 172, height: 96 },
  resizable: true,
  creatable: true,
  searchKeywords: ['comment', 'pin', 'review', '批注', '评论'],
  defaultData: () => ({ text: '', author: t('审片'), resolved: false }),
  ports: () => [],
  renderCard: ({ node, ctx }) => {
    const text = typeof node.data.text === 'string' ? node.data.text : '';
    const author = typeof node.data.author === 'string' && node.data.author ? node.data.author : t('审片');
    const resolved = node.data.resolved === true;
    return (
      <div className={`vs-ic-comment ${resolved ? 'is-resolved' : ''}`}>
        <div className="vs-ic-comment-head">
          <span className="vs-ic-comment-author">
            <Icon name="pin" size={12} />
            {author}
          </span>
          <button
            type="button"
            className={`vs-ic-pill-btn ${resolved ? 'is-active' : ''}`}
            disabled={ctx.locked}
            onPointerDown={e => e.stopPropagation()}
            onClick={() => ctx.updateNodeData(node.id, { resolved: !resolved })}
          >
            {resolved ? t('已解决') : t('标记解决')}
          </button>
        </div>
        <textarea
          className="vs-ic-note-input"
          value={text}
          disabled={ctx.locked}
          placeholder={t('输入审片批注…')}
          onPointerDown={e => e.stopPropagation()}
          onChange={e => ctx.updateNodeData(node.id, { text: e.target.value })}
        />
      </div>
    );
  },
};

function CompareCard({ node, ctx, incomingEdges }: Parameters<CanvasNodePlugin['renderCard']>[0]) {
  const split = typeof node.data.split === 'number' && Number.isFinite(node.data.split) ? Math.max(0, Math.min(100, node.data.split)) : 50;
  const edgeA = incomingEdges.find(e => e.toPort === 'a');
  const edgeB = incomingEdges.find(e => e.toPort === 'b');
  const resolveImage = (edge?: typeof edgeA): string | undefined => {
    if (!edge) return undefined;
    const src = ctx.canvas.nodes.find(n => n.id === edge.fromNode);
    if (!src) return undefined;
    if (src.refId) {
      const asset = ctx.project.assets.find(a => a.id === src.refId && a.kind === 'image');
      if (asset) return ctx.assetUrl(asset);
      if (ctx.shotThumbs[src.refId]) return ctx.shotThumbs[src.refId];
    }
    return undefined;
  };
  const fallbackA = typeof node.data.assetA === 'string' ? ctx.project.assets.find(a => a.id === node.data.assetA && a.kind === 'image') : undefined;
  const fallbackB = typeof node.data.assetB === 'string' ? ctx.project.assets.find(a => a.id === node.data.assetB && a.kind === 'image') : undefined;
  const urlA = edgeA ? resolveImage(edgeA) : fallbackA ? ctx.assetUrl(fallbackA) : undefined;
  const urlB = edgeB ? resolveImage(edgeB) : fallbackB ? ctx.assetUrl(fallbackB) : undefined;
  const images = ctx.project.assets.filter(a => a.kind === 'image');

  return (
    <div className="vs-ic-compare">
      {urlA && urlB ? (
        <div
          className="vs-ic-compare-stage"
          onPointerDown={e => e.stopPropagation()}
        >
          <img className="vs-ic-compare-img" src={urlB} alt="B" draggable={false} />
          <div className="vs-ic-compare-clip" style={{ width: `${split}%` }}>
            <img className="vs-ic-compare-img" src={urlA} alt="A" draggable={false} />
          </div>
          <div className="vs-ic-compare-line" style={{ left: `${split}%` }} />
          <input
            type="range"
            className="vs-ic-compare-range"
            aria-label={t('对比滑杆')}
            min={0}
            max={100}
            value={split}
            disabled={ctx.locked}
            onChange={e => {
              const next = Number(e.target.value);
              ctx.updateNodeData(node.id, { split: next });
            }}
          />
          <span className="vs-ic-compare-badge is-a">A</span>
          <span className="vs-ic-compare-badge is-b">B</span>
        </div>
      ) : (
        <div className="vs-ic-empty-media">
          <Icon name="compare" size={20} />
          <span>{t('连接或选择两张图片进行 A/B 对比')}</span>
        </div>
      )}
      <div className="vs-ic-compare-pickers" onPointerDown={e => e.stopPropagation()}>
        <select
          aria-label={t('对比图 A')}
          value={(edgeA ? ctx.canvas.nodes.find(n => n.id === edgeA.fromNode)?.refId : fallbackA?.id) || ''}
          disabled={ctx.locked || !!edgeA}
          onChange={e => ctx.updateNodeData(node.id, { assetA: e.target.value })}
        >
          <option value="">A: {t('未选')}</option>
          {images.map(img => <option key={img.id} value={img.id}>{img.name}</option>)}
        </select>
        <select
          aria-label={t('对比图 B')}
          value={(edgeB ? ctx.canvas.nodes.find(n => n.id === edgeB.fromNode)?.refId : fallbackB?.id) || ''}
          disabled={ctx.locked || !!edgeB}
          onChange={e => ctx.updateNodeData(node.id, { assetB: e.target.value })}
        >
          <option value="">B: {t('未选')}</option>
          {images.map(img => <option key={img.id} value={img.id}>{img.name}</option>)}
        </select>
      </div>
    </div>
  );
}

const comparePlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.compare,
  category: 'spatial',
  title: () => t('A/B 对比'),
  description: () => t('拖拽滑杆对比两版画面或关键帧'),
  icon: 'compare',
  defaultSize: { width: 312, height: 224 },
  minSize: { width: 220, height: 170 },
  resizable: true,
  creatable: true,
  searchKeywords: ['compare', 'wipe', 'ab', '对比'],
  defaultData: () => ({ split: 50 }),
  ports: () => [
    { id: 'a', label: 'A', direction: 'input', kind: 'image', role: 'data' },
    { id: 'b', label: 'B', direction: 'input', kind: 'image', role: 'data' },
  ],
  renderCard: props => <CompareCard {...props} />,
};

const subgraphPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.subgraph,
  category: 'spatial',
  title: () => t('子流程宏'),
  description: () => t('折叠多节点步骤为可复用宏容器'),
  icon: 'group',
  defaultSize: { width: 264, height: 132 },
  minSize: { width: 200, height: 96 },
  resizable: true,
  creatable: true,
  searchKeywords: ['subgraph', 'macro', 'group', '子流程', '宏'],
  defaultData: () => ({ title: t('未命名子流程'), nodeIds: [] as string[], summary: '' }),
  ports: () => [
    { id: 'in', label: t('输入'), direction: 'input', kind: 'any', multiple: true, role: 'data' },
    { id: 'out', label: t('输出'), direction: 'output', kind: 'any', multiple: true, role: 'data' },
  ],
  renderCard: ({ node, ctx }) => {
    const title = typeof node.data.title === 'string' && node.data.title ? node.data.title : t('未命名子流程');
    const count = Array.isArray(node.data.nodeIds) ? node.data.nodeIds.length : 0;
    const summary = typeof node.data.summary === 'string' ? node.data.summary : '';
    return (
      <div className="vs-ic-subgraph">
        <div className="vs-ic-subgraph-head">
          <Icon name="group" size={14} />
          <input
            className="vs-ic-inline-title"
            value={title}
            disabled={ctx.locked}
            onPointerDown={e => e.stopPropagation()}
            onChange={e => ctx.updateNodeData(node.id, { title: e.target.value })}
          />
          <span className="vs-ic-badge">{t('{count} 节点', { count })}</span>
        </div>
        <p className="vs-ic-card-desc">{summary || t('双击或连线串联上下游步骤')}</p>
      </div>
    );
  },
};

export const spatialPack: CanvasPluginPack = {
  id: 'builtin.spatial',
  name: () => t('空间协作'),
  nodes: [notePlugin, commentPlugin, comparePlugin, subgraphPlugin],
};
