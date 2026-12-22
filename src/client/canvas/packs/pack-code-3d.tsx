import { useEffect, useRef, useState } from 'react';
import type { PrevizSceneSpec, PrevizStatus } from '../../../shared/previz.ts';
import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasNodePlugin, CanvasPluginPack } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';

const DEFAULT_PREVIZ_SCENE: PrevizSceneSpec = {
  camera: { lensMm: 35, startPos: [-4, -7, 2.8], endPos: [-2, -6, 2.4], startTarget: [0, 0, 1.1] },
  objects: [
    { id: 'actor', kind: 'character', position: [-1, 0, 0], endPos: [1, 0, 0], pose: 'walk' },
    { id: 'set', kind: 'box', position: [1.5, 2.5, 0], scale: [3, 1, 2.5] },
  ],
  width: 640,
  height: 360,
  fps: 12,
  durationSeconds: 2,
  lighting: 'three_point',
  emitDepth: true,
};

function CodeSceneCard({ node, ctx }: Parameters<CanvasNodePlugin['renderCard']>[0]) {
  const shotId = (typeof node.data.shotId === 'string' && ctx.project.shots.some(s => s.id === node.data.shotId))
    ? node.data.shotId
    : ctx.project.shotOrder[0] || ctx.project.shots[0]?.id || '';
  const shot = ctx.project.shots.find(s => s.id === shotId);
  return (
    <div className="vs-ic-code-card" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name"><Icon name="code" size={12} /> {t('代码场景')}</strong>
        <span className="vs-ic-badge">{shot?.sourcePath ? 'HTML/JS' : 'Spec'}</span>
      </div>
      <select
        aria-label={t('关联镜头')}
        value={shotId}
        disabled={ctx.locked}
        onChange={e => ctx.updateNodeData(node.id, { shotId: e.target.value })}
      >
        {ctx.project.shots.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
      </select>
      <p className="vs-ic-card-desc">
        {shot
          ? (shot.params.text || shot.intent || shot.sourcePath || t('双击或点击下方按钮打开源码编辑器'))
          : t('请先添加一个镜头')}
      </p>
      <div className="vs-ic-card-actions">
        <button
          type="button"
          className="vs-ic-pill-btn"
          disabled={!shotId}
          onClick={() => ctx.openShotSource(shotId)}
        >
          <Icon name="code" size={12} /> {t('编辑源码')}
        </button>
        <button
          type="button"
          className="vs-ic-pill-btn"
          onClick={() => ctx.openPanel('source')}
        >
          {t('源码面板')}
        </button>
      </div>
    </div>
  );
}

const codeScenePlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.codeScene,
  category: 'code3d',
  title: () => t('代码场景'),
  description: () => t('连接镜头并快速进入源码场景编辑器'),
  icon: 'code',
  defaultSize: { width: 248, height: 164 },
  creatable: true,
  searchKeywords: ['code', 'tsx', 'scene', 'remotion', '代码', '源码'],
  defaultData: () => ({}),
  ports: () => [
    { id: 'shot-out', label: t('镜头'), direction: 'output', kind: 'shot', multiple: true, role: 'data' },
    { id: 'image-out', label: t('帧画面'), direction: 'output', kind: 'image', multiple: true, role: 'reference' },
  ],
  renderCard: props => <CodeSceneCard {...props} />,
};

function BlenderPrevizCard({ node, ctx }: Parameters<CanvasNodePlugin['renderCard']>[0]) {
  const shotId = (typeof node.data.shotId === 'string' && ctx.project.shots.some(s => s.id === node.data.shotId))
    ? node.data.shotId
    : ctx.project.shotOrder[0] || ctx.project.shots[0]?.id || '';
  const [result, setStatus] = useState<{ key: string; status: PrevizStatus } | null>(null);
  const key = `${ctx.project.id}:${shotId}:${ctx.project.revision}`;
  const status = result?.key === key ? result.status : null;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    if (!shotId) return;
    let active = true;
    ctx.apiCall<PrevizStatus>('previz.get', { projectId: ctx.project.id, shotId })
      .then(res => { if (active) setStatus({ key, status: res }); })
      .catch(() => { if (active) setStatus(null); });
    return () => { active = false; };
  }, [ctx.project.id, ctx.project.revision, shotId]);

  const keyframeAsset = status?.record?.imageAssetId
    ? ctx.project.assets.find(a => a.id === status.record!.imageAssetId)
    : undefined;

  const render = async () => {
    if (!status?.scope || status.rendering || running.current || ctx.locked) return;
    running.current = true;
    setBusy(true);
    try {
      await ctx.mediaCommand('previz.render', {
        projectId: ctx.project.id,
        ...status.scope,
        spec: { ...DEFAULT_PREVIZ_SCENE, output: 'image' },
      }, true);
      ctx.notify(t('Blender 白模预演已提交'), 'success');
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="vs-ic-code-card" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name"><Icon name="cube" size={12} /> {t('Blender 预演')}</strong>
        <span className="vs-ic-badge">{status?.record ? t('已渲染') : t('白模')}</span>
      </div>
      <select
        aria-label={t('预演镜头')}
        value={shotId}
        disabled={ctx.locked || busy}
        onChange={e => ctx.updateNodeData(node.id, { shotId: e.target.value })}
      >
        {ctx.project.shots.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
      </select>
      {keyframeAsset ? (
        <div className="vs-ic-asset-thumb">
          <img src={ctx.assetUrl(keyframeAsset)} alt={keyframeAsset.name} className="vs-blur-reveal" draggable={false} />
        </div>
      ) : (
        <p className="vs-ic-card-desc">{t('渲染白模关键帧、深度参考与预演视频。')}</p>
      )}
      <div className="vs-ic-card-actions">
        <button type="button" className="vs-ic-action-primary" disabled={ctx.locked || busy || status?.rendering || !status?.scope} onClick={() => void render()}>
          <Icon name="cube" size={12} /> {busy ? t('渲染中') : t('渲染白模')}
        </button>
        <button type="button" className="vs-ic-pill-btn" onClick={() => ctx.openPanel('previz')}>
          {t('详情')}
        </button>
      </div>
    </div>
  );
}

const previzBlenderPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.previzBlender,
  category: 'code3d',
  title: () => t('Blender 预演'),
  description: () => t('触发镜头白模预演并输出关键帧与深度图'),
  icon: 'cube',
  defaultSize: { width: 256, height: 196 },
  creatable: true,
  searchKeywords: ['blender', '3d', 'previz', 'depth', '白模', '预演', '深度'],
  defaultData: () => ({}),
  ports: () => [
    { id: 'keyframe', label: t('关键帧'), direction: 'output', kind: 'image', multiple: true, role: 'reference' },
    { id: 'depth', label: t('深度图'), direction: 'output', kind: 'depth', multiple: true, role: 'reference' },
    { id: 'preview', label: t('预演视频'), direction: 'output', kind: 'video', multiple: true, role: 'reference' },
  ],
  renderCard: props => <BlenderPrevizCard {...props} />,
};

export const code3dPack: CanvasPluginPack = {
  id: 'builtin.code3d',
  name: () => t('代码与 3D'),
  nodes: [codeScenePlugin, previzBlenderPlugin],
};
