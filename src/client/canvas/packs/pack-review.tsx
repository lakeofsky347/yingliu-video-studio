import { useRef, useState } from 'react';
import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasNodePlugin, CanvasPluginPack } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';

interface ReviewFrame { frame: number; shotId: string; url: string }
interface FrameReview { revision: number; frames: ReviewFrame[] }
interface CutReview { revision: number; cuts: { seconds: number; score?: number }[] }

function ContactSheetCard({ node, ctx, incomingEdges }: Parameters<CanvasNodePlugin['renderCard']>[0]) {
  const connectedEdge = incomingEdges.find(e => e.toPort === 'shot-in');
  const source = ctx.canvas.nodes.find(n => n.id === connectedEdge?.fromNode);
  const connectedShot = source?.refId ?? (typeof source?.data.shotId === 'string' ? source.data.shotId : undefined);
  const shotId = connectedEdge ? (connectedShot && ctx.project.shots.some(s => s.id === connectedShot) ? connectedShot : '') : (typeof node.data.shotId === 'string' && ctx.project.shots.some(s => s.id === node.data.shotId) ? node.data.shotId : ctx.project.shotOrder[0] || ctx.project.shots[0]?.id || '');
  const [sheetResult, setSheet] = useState<{key: string; value: FrameReview} | null>(null);
  const key = `${ctx.project.id}:${shotId}:${ctx.project.revision}`;
  const sheet = sheetResult?.key === key ? sheetResult.value : null;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const run = async () => {
    if (!shotId || running.current || ctx.locked) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await ctx.mediaCommand<FrameReview>('review.frames', { projectId: ctx.project.id, shotId });
      setSheet({ key: `${ctx.project.id}:${shotId}:${result.revision}`, value: result });
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="vs-ic-review-card" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name"><Icon name="grid" size={12} /> {t('五帧审片表')}</strong>
        <span className="vs-ic-badge">{sheet ? t('{count} 帧', { count: sheet.frames.length }) : t('审片')}</span>
      </div>
      <div className="vs-ic-field-row">
        <select
          aria-label={t('审片镜头')}
          value={shotId}
          disabled={ctx.locked || busy || !!connectedEdge}
          onChange={e => { setSheet(null); ctx.updateNodeData(node.id, { shotId: e.target.value }); }}
        >
          {ctx.project.shots.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <button type="button" className="vs-ic-pill-btn" disabled={ctx.locked || busy || !shotId} onClick={() => void run()}>
          {busy ? t('生成中') : t('抽帧')}
        </button>
      </div>
      {sheet && sheet.frames.length > 0 ? (
        <div className="vs-ic-contact-grid">
          {sheet.frames.map(f => (
            <figure key={f.frame}>
              <img src={f.url} alt={String(f.frame)} className="vs-blur-reveal" draggable={false} />
              <figcaption>{f.frame}</figcaption>
            </figure>
          ))}
        </div>
      ) : (
        <p className="vs-ic-card-desc">{t('抽取镜头 5 个关键帧进行画面审阅。')}</p>
      )}
    </div>
  );
}

const contactSheetPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.reviewContactSheet,
  category: 'review',
  title: () => t('五帧审片表'),
  description: () => t('为镜头抽取 5 帧接触表便于审片对照'),
  icon: 'grid',
  defaultSize: { width: 320, height: 196 },
  minSize: { width: 248, height: 164 },
  resizable: true,
  creatable: true,
  searchKeywords: ['review', 'frames', 'contact', 'sheet', '审片', '抽帧', '宫格'],
  defaultData: () => ({}),
  ports: () => [
    { id: 'shot-in', label: t('镜头'), direction: 'input', kind: 'shot', role: 'data' },
  ],
  renderCard: props => <ContactSheetCard {...props} />,
};

function CutDetectCard({ node, ctx, incomingEdges }: Parameters<CanvasNodePlugin['renderCard']>[0]) {
  const videos = ctx.project.assets.filter(a => a.kind === 'video');
  const connectedVideo = incomingEdges
    .filter(e => e.toPort === 'video-in')
    .map(e => ctx.canvas.nodes.find(n => n.id === e.fromNode)?.refId)
    .find(id => id && videos.some(v => v.id === id));
  const hasVideoEdge = incomingEdges.some(e => e.toPort === 'video-in');
  const assetId = hasVideoEdge ? connectedVideo || '' : (typeof node.data.assetId === 'string' && videos.some(v => v.id === node.data.assetId)
    ? node.data.assetId
    : videos[0]?.id || '');
  const [cutResult, setCuts] = useState<{key: string; value: CutReview} | null>(null);
  const key = `${ctx.project.id}:${assetId}:${ctx.project.revision}`;
  const cuts = cutResult?.key === key ? cutResult.value : null;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const run = async () => {
    if (!assetId || running.current || ctx.locked) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await ctx.mediaCommand<CutReview>('review.cuts', { projectId: ctx.project.id, assetId });
      setCuts({ key: `${ctx.project.id}:${assetId}:${result.revision}`, value: result });
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const spawnCutCards = () => {
    if (ctx.locked || !cuts?.cuts.length) return;
    const spawned = cuts.cuts.slice(0, 12).map((cut, idx) => ({
      id: `cut-${crypto.randomUUID()}`,
      type: CANVAS_NODE_TYPES.note,
      x: node.x + node.width + 44 + (idx % 3) * 196,
      y: node.y + Math.floor(idx / 3) * 124,
      width: 180,
      height: 108,
      data: {
        tint: 'amber',
        text: `${t('切镜 #{index}', { index: idx + 1 })} · ${cut.seconds.toFixed(2)}s${typeof cut.score === 'number' ? `\nΔ ${cut.score.toFixed(2)}` : ''}`,
      },
    }));
    ctx.spawnNodes(spawned);
    ctx.notify(t('已生成 {count} 张切镜卡片', { count: spawned.length }), 'success');
  };

  return (
    <div className="vs-ic-review-card" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name"><Icon name="scissors" size={12} /> {t('切镜检测')}</strong>
        <span className="vs-ic-badge">{cuts ? t('{count} 处', { count: cuts.cuts.length }) : t('分析')}</span>
      </div>
      {videos.length ? (
        <div className="vs-ic-field-row">
          <select
            aria-label={t('参考视频')}
            value={assetId}
            disabled={ctx.locked || busy || hasVideoEdge}
            onChange={e => { setCuts(null); ctx.updateNodeData(node.id, { assetId: e.target.value }); }}
          >
            {videos.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <button type="button" className="vs-ic-pill-btn" disabled={ctx.locked || busy || !assetId} onClick={() => void run()}>
            {busy ? t('检测中') : t('检测')}
          </button>
        </div>
      ) : (
        <p className="vs-ic-card-desc">{t('请先导入视频素材后再检测切镜。')}</p>
      )}
      {cuts && (
        <div className="vs-ic-cut-list">
          {cuts.cuts.length ? (
            <>
              <p className="vs-ic-card-desc">{cuts.cuts.map(c => `${c.seconds.toFixed(2)}s`).join(' · ')}</p>
              <button type="button" className="vs-ic-action-primary" disabled={ctx.locked} onClick={spawnCutCards}>
                <Icon name="plus" size={12} /> {t('生成切镜卡片')}
              </button>
            </>
          ) : (
            <p className="vs-ic-card-desc">{t('未检测到明显切镜')}</p>
          )}
        </div>
      )}
    </div>
  );
}

const cutDetectPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.reviewCutDetect,
  category: 'review',
  title: () => t('切镜检测'),
  description: () => t('分析参考视频切镜点并一键生成画布卡片'),
  icon: 'scissors',
  defaultSize: { width: 268, height: 168 },
  creatable: true,
  searchKeywords: ['cut', 'detect', 'review', '切镜', '拉片'],
  defaultData: () => ({}),
  ports: () => [
    { id: 'video-in', label: t('视频'), direction: 'input', kind: 'video', role: 'data' },
  ],
  renderCard: props => <CutDetectCard {...props} />,
};

export const reviewPack: CanvasPluginPack = {
  id: 'builtin.review',
  name: () => t('审片与质检'),
  nodes: [contactSheetPlugin, cutDetectPlugin],
};
