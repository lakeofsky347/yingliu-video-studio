import { validateGraph } from '../../../core/index.ts';
import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasNodePlugin, CanvasPluginPack } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';

const shotPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.shot,
  category: 'storyboard',
  title: () => t('分镜镜头'),
  description: () => t('成片主序列中的单个镜头'),
  icon: 'film',
  defaultSize: { width: 256, height: 196 },
  creatable: false,
  searchKeywords: ['shot', 'scene', 'storyboard', '镜头', '分镜'],
  ports: () => [
    { id: 'seq-in', label: t('上一镜'), direction: 'input', kind: 'shot', role: 'sequence' },
    { id: 'image-in', label: t('图片'), direction: 'input', kind: 'image', multiple: true, role: 'asset' },
    { id: 'reference-in', label: t('参考图'), direction: 'input', kind: 'image', multiple: true, role: 'reference' },
    { id: 'video-in', label: t('视频'), direction: 'input', kind: 'video', role: 'asset' },
    { id: 'audio-in', label: t('音频'), direction: 'input', kind: 'audio', multiple: true, role: 'asset' },
    { id: 'text-in', label: t('文本'), direction: 'input', kind: 'text', multiple: true, role: 'data' },
    { id: 'seq-out', label: t('下一镜'), direction: 'output', kind: 'shot', role: 'sequence' },
  ],
  quickActions: (node, ctx) => {
    const shotId = node.refId || '';
    if (!shotId) return [];
    return [
      { id: 'word', label: t('文字修改'), icon: 'spark', onSelect: () => ctx.openWordEdit(shotId) },
      { id: 'source', label: t('编辑源码'), icon: 'code', onSelect: () => ctx.openShotSource(shotId) },
      { id: 'demote', label: t('移至草稿'), icon: 'unlink', disabled: ctx.locked, onSelect: () => ctx.demoteShotToDraft(shotId) },
    ];
  },
  renderCard: ({ node, ctx, shot, playing, lod }) => {
    if (!shot) return <div className="vs-ic-empty-media">{t('镜头已移除')}</div>;
    const order = ctx.project.shotOrder.indexOf(shot.id);
    const dur = (shot.durationFrames / ctx.fps).toFixed(1);
    const thumb = ctx.shotThumbs[shot.id];
    const modeLabel = shot.visual?.kind === 'model_video' || shot.visual?.kind === 'imported_video' ? t('视频') : shot.visual?.kind === 'hybrid' ? 'Hybrid' : 'Code';
    const hasVideo = (ctx.project.videoClips ?? []).some(c => c.shotId === shot.id);
    const firstAsset = shot.assetIds.map(id => ctx.project.assets.find(a => a.id === id && a.kind === 'image')).find(Boolean);
    const preview = thumb || (firstAsset ? ctx.assetUrl(firstAsset) : '');
    return (
      <div className={`vs-ic-shot-card ${playing ? 'is-playing' : ''}`}>
        <div className="vs-ic-shot-thumb">
          {preview ? (
            <img src={preview} alt={shot.title} className="vs-blur-reveal" draggable={false} />
          ) : (
            <div className="vs-ic-shot-fallback" data-transition={shot.transition}>
              <span>{shot.params.text || shot.title}</span>
            </div>
          )}
          <span className="vs-ic-shot-order">{order >= 0 ? String(order + 1).padStart(2, '0') : '--'}</span>
          <span className="vs-ic-shot-dur">{dur}s</span>
        </div>
        {lod !== 'micro' && (
          <div className="vs-ic-shot-body">
            <div className="vs-ic-card-meta">
              <strong className="vs-ic-card-name" title={shot.title}>{shot.title}</strong>
              <span className="vs-ic-badge">{hasVideo ? t('片段') : modeLabel}</span>
            </div>
            {lod === 'full' && (shot.params.subtitle || shot.intent) && (
              <p className="vs-ic-card-desc">{shot.params.subtitle || shot.intent}</p>
            )}
          </div>
        )}
      </div>
    );
  },
};

const draftShotPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.draftShot,
  category: 'storyboard',
  title: () => t('备选草稿镜头'),
  description: () => t('不进入主成片序列的备选方案，可随时提升或交换'),
  icon: 'layers',
  defaultSize: { width: 244, height: 156 },
  minSize: { width: 200, height: 128 },
  resizable: true,
  creatable: true,
  searchKeywords: ['draft', 'variant', 'alt', '草稿', '备选'],
  defaultData: () => ({ title: t('备选镜头'), intent: '', text: '', durationSeconds: 3 }),
  ports: () => [
    { id: 'image-in', label: t('图片'), direction: 'input', kind: 'image', multiple: true, role: 'reference' },
    { id: 'text-in', label: t('文本'), direction: 'input', kind: 'text', multiple: true, role: 'data' },
  ],
  quickActions: (node, ctx) => [
    { id: 'promote', label: t('加入主线'), icon: 'plus', disabled: ctx.locked, onSelect: () => ctx.promoteDraftShot(node.id) },
  ],
  renderCard: ({ node, ctx }) => {
    const title = typeof node.data.title === 'string' ? node.data.title : t('备选镜头');
    const text = typeof node.data.text === 'string' ? node.data.text : '';
    const activeShotId = ctx.project.shots.find(s => ctx.selectedIds.includes(s.id))?.id || ctx.project.shotOrder[0];
    return (
      <div className="vs-ic-draft-card">
        <div className="vs-ic-card-meta">
          <input
            className="vs-ic-inline-title"
            value={title}
            disabled={ctx.locked}
            onPointerDown={e => e.stopPropagation()}
            onChange={e => ctx.updateNodeData(node.id, { title: e.target.value })}
          />
          <span className="vs-ic-badge">{t('草稿')}</span>
        </div>
        <textarea
          className="vs-ic-note-input"
          value={text}
          disabled={ctx.locked}
          placeholder={t('备选画面描述或台词…')}
          onPointerDown={e => e.stopPropagation()}
          onChange={e => ctx.updateNodeData(node.id, { text: e.target.value })}
        />
        <div className="vs-ic-card-actions" onPointerDown={e => e.stopPropagation()}>
          <button type="button" className="vs-ic-pill-btn" disabled={ctx.locked} onClick={() => ctx.promoteDraftShot(node.id)}>
            <Icon name="plus" size={12} /> {t('加入主线')}
          </button>
          {activeShotId && (
            <button type="button" className="vs-ic-pill-btn" disabled={ctx.locked} onClick={() => ctx.swapDraftIntoShot(node.id, activeShotId)}>
              <Icon name="compare" size={12} /> {t('交换')}
            </button>
          )}
        </div>
      </div>
    );
  },
};

const filmOutputPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.filmOutput,
  category: 'storyboard',
  title: () => t('成片输出'),
  description: () => t('汇聚主线镜头序列并导出最终成片'),
  icon: 'download',
  defaultSize: { width: 248, height: 156 },
  creatable: false,
  searchKeywords: ['output', 'export', 'render', '成片', '导出'],
  ports: () => [
    { id: 'seq-in', label: t('序列'), direction: 'input', kind: 'shot', role: 'sequence' },
  ],
  renderCard: ({ ctx }) => {
    const check = validateGraph(ctx.project);
    const totalFrames = ctx.project.shots.reduce((sum, s) => sum + s.durationFrames, 0);
    const duration = totalFrames / Math.max(1, ctx.fps);
    return (
      <div className="vs-ic-output-card">
        <div className="vs-ic-card-meta">
          <strong className="vs-ic-card-name"><Icon name="film" size={13} /> {t('成片输出')}</strong>
          <span className={`vs-ic-badge ${check.ok ? 'is-ok' : 'is-warn'}`}>{check.ok ? t('主链就绪') : t('待连接')}</span>
        </div>
        <div className="vs-ic-output-stats">
          <span>{t('{count} 个镜头', { count: ctx.project.shotOrder.length })}</span>
          <span>{duration.toFixed(1)}s</span>
          <span>{ctx.project.target.width}×{ctx.project.target.height}</span>
        </div>
        <button
          type="button"
          className="vs-ic-action-primary"
          disabled={ctx.locked || !check.ok}
          onPointerDown={e => e.stopPropagation()}
          onClick={() => ctx.requestExport()}
        >
          <Icon name="download" size={13} /> {t('导出成片')}
        </button>
      </div>
    );
  },
};

export const storyboardPack: CanvasPluginPack = {
  id: 'builtin.storyboard',
  name: () => t('分镜与成片'),
  nodes: [shotPlugin, draftShotPlugin, filmOutputPlugin],
};
