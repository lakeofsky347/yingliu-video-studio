import { useEffect, useMemo, useState } from 'react';
import { assertProductionOperation } from '../../../core/production-policy.ts';
import { hasImageInputs, mediaOutput, mediaUploadDestination, type MediaOperation } from '../../../jobs/contracts.ts';
import { getMediaCapabilities } from '../../../models/capabilities.ts';
import type { ModelDefinition, RegistrySnapshot } from '../../../models/contracts.ts';
import { protocolKind } from '../../../models/protocols.ts';
import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasEdgeRecord, CanvasNodePlugin, CanvasPluginPack, CanvasRuntimeContext } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';

function filterModels(catalog: RegistrySnapshot, operation: MediaOperation): ModelDefinition[] {
  return catalog.models.filter(model =>
    model.enabled &&
    catalog.connections.some(conn =>
      conn.id === model.connectionId &&
      conn.enabled &&
      protocolKind(conn.protocol) === mediaOutput(operation) &&
      getMediaCapabilities({ connection: conn, model }).operations.includes(operation),
    ),
  );
}

function collectIncomingPrompt(ctx: CanvasRuntimeContext, incomingEdges: CanvasEdgeRecord[]): string {
  const parts: string[] = [];
  for (const edge of incomingEdges) {
    if (edge.toPort !== 'prompt' && edge.toPort !== 'text-in') continue;
    const src = ctx.canvas.nodes.find(n => n.id === edge.fromNode);
    if (!src) continue;
    const text = typeof src.data.prompt === 'string'
      ? src.data.prompt
      : typeof src.data.text === 'string'
        ? src.data.text
        : src.refId
          ? ctx.project.assets.find(a => a.id === src.refId)?.text || ''
          : '';
    if (text.trim()) parts.push(text.trim());
  }
  return parts.join('\n');
}

function collectIncomingAssetIds(ctx: CanvasRuntimeContext, incomingEdges: CanvasEdgeRecord[], kind: 'image' | 'video' | 'audio'): string[] {
  const ids: string[] = [];
  for (const edge of incomingEdges) {
    const src = ctx.canvas.nodes.find(n => n.id === edge.fromNode);
    if (!src?.refId) continue;
    const asset = ctx.project.assets.find(a => a.id === src.refId && a.kind === kind);
    if (asset && !ids.includes(asset.id)) ids.push(asset.id);
  }
  return ids;
}

function useMediaCatalog(ctx: CanvasRuntimeContext) {
  const [catalog, setCatalog] = useState<RegistrySnapshot>({ version: 1, connections: [], models: [], roles: [] });
  useEffect(() => {
    let active = true;
    ctx.apiCall<RegistrySnapshot>('models.list')
      .then(value => { if (active && value) setCatalog(value); })
      .catch(() => { /* keep empty catalog until configured */ });
    return () => { active = false; };
  }, [ctx.project.id]);
  return catalog;
}

const promptPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.aiPrompt,
  category: 'ai',
  title: () => t('提示词'),
  description: () => t('编写并拼接生成提示词，输出给 AI 生成节点'),
  icon: 'spark',
  defaultSize: { width: 256, height: 156 },
  minSize: { width: 200, height: 120 },
  resizable: true,
  creatable: true,
  searchKeywords: ['prompt', 'ai', 'text', '提示词'],
  defaultData: () => ({ text: '', style: '' }),
  ports: () => [
    { id: 'text-in', label: t('参考文本'), direction: 'input', kind: 'text', multiple: true, role: 'data' },
    { id: 'prompt-out', label: t('提示词'), direction: 'output', kind: 'prompt', multiple: true, role: 'data' },
  ],
  renderCard: ({ node, ctx, incomingEdges }) => {
    const text = typeof node.data.text === 'string' ? node.data.text : '';
    const upstream = collectIncomingPrompt(ctx, incomingEdges);
    return (
      <div className="vs-ic-ai-card">
        <div className="vs-ic-card-meta">
          <strong className="vs-ic-card-name"><Icon name="spark" size={12} /> {t('提示词')}</strong>
          {upstream && <span className="vs-ic-badge">{t('已串联上游')}</span>}
        </div>
        <textarea
          className="vs-ic-note-input"
          value={text}
          disabled={ctx.locked}
          placeholder={t('描述画面主体、光线、构图和运动…')}
          onPointerDown={e => e.stopPropagation()}
          onChange={e => ctx.updateNodeData(node.id, { text: e.target.value })}
        />
      </div>
    );
  },
};

function MediaGenNodeCard({
  kind,
  node,
  ctx,
  incomingEdges,
}: Parameters<CanvasNodePlugin['renderCard']>[0] & { kind: 'image' | 'video' | 'lip-sync' }) {
  const catalog = useMediaCatalog(ctx);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const imageIds = useMemo(() => {
    if (kind === 'video') {
      const firstEdge = incomingEdges.find(e => e.toPort === 'first-frame');
      const lastEdge = incomingEdges.find(e => e.toPort === 'last-frame');
      const assetOf = (edge?: CanvasEdgeRecord) => {
        if (!edge) return undefined;
        const src = ctx.canvas.nodes.find(n => n.id === edge.fromNode);
        if (!src?.refId) return undefined;
        return ctx.project.assets.find(a => a.id === src.refId && a.kind === 'image')?.id;
      };
      const firstId = assetOf(firstEdge);
      const lastId = assetOf(lastEdge);
      if (firstId && lastId && firstId !== lastId) return [firstId, lastId];
      if (firstId) return [firstId];
      if (lastId) return [lastId];
    }
    return collectIncomingAssetIds(ctx, incomingEdges, 'image');
  }, [ctx, incomingEdges, kind]);
  const videoIds = collectIncomingAssetIds(ctx, incomingEdges, 'video');
  const audioIds = collectIncomingAssetIds(ctx, incomingEdges, 'audio');
  const upstreamPrompt = collectIncomingPrompt(ctx, incomingEdges);
  const localPrompt = typeof node.data.prompt === 'string' ? node.data.prompt : '';
  const mergedPrompt = [upstreamPrompt, localPrompt].filter(Boolean).join('\n').trim();
  const durationSeconds = typeof node.data.durationSeconds === 'number' ? node.data.durationSeconds : 5;
  const targetShotId = typeof node.data.shotId === 'string' ? node.data.shotId : ctx.project.shotOrder[0] || '';

  const operation: MediaOperation = kind === 'lip-sync'
    ? 'lip-sync-video'
    : kind === 'image'
      ? (imageIds.length >= 2 ? 'image-compose' : 'text-to-image')
      : (imageIds.length >= 2 ? 'first-last-frame-video' : imageIds.length === 1 ? 'image-to-video' : 'text-to-video');

  const models = useMemo(() => filterModels(catalog, operation), [catalog, operation]);
  const selectedModelId = typeof node.data.modelId === 'string' && models.some(m => m.id === node.data.modelId)
    ? node.data.modelId
    : models[0]?.id || '';
  const selectedModel = models.find(m => m.id === selectedModelId);
  const selectedConnection = catalog.connections.find(c => c.id === selectedModel?.connectionId);

  const run = async () => {
    if (busy || ctx.locked) return;
    if (!selectedModel || !selectedConnection) {
      ctx.notify(t('请先在模型中心配置支持该操作的模型'), 'warning');
      ctx.openPanel('media');
      return;
    }
    if (kind === 'lip-sync' && (!videoIds[0] || !audioIds[0])) {
      ctx.notify(t('请先连接视频和音频输入端口'), 'warning');
      return;
    }
    if (kind !== 'lip-sync' && !mergedPrompt) {
      ctx.notify(t('请输入提示词或连接提示词节点'), 'warning');
      return;
    }
    try {
      assertProductionOperation(ctx.project, mediaOutput(operation), targetShotId ? [targetShotId] : undefined);
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'warning');
      return;
    }

    const needsConsent = hasImageInputs(operation) && imageIds.length > 0 || operation === 'lip-sync-video';
    let uploadConsentId: string | undefined;
    const destination = needsConsent
      ? mediaUploadDestination({ connection: selectedConnection, model: selectedModel })
      : undefined;

    if (needsConsent) {
      if (!destination) {
        ctx.notify(t('未能解析模型上传目标'), 'error');
        return;
      }
      const uploadIds = kind === 'lip-sync' ? [videoIds[0]!, audioIds[0]!] : imageIds;
      const names = uploadIds.map(id => ctx.project.assets.find(a => a.id === id)?.name ?? id);
      const ok = await ctx.confirmAction({
        title: t('确认上传参考素材？'),
        body: t('将上传 {assets} 到 {destination} 用于本次生成。', {
          assets: names.join(' · '),
          destination: `${destination.baseUrl} · ${destination.model}`,
        }),
        confirmLabel: t('确认上传并生成'),
      });
      if (!ok) return;
    }

    setBusy(true);
    setStatus(t('正在提交'));
    try {
      const request: Record<string, unknown> = {
        operation,
        prompt: kind === 'lip-sync' ? t('驱动口型同步') : mergedPrompt,
        modelId: selectedModel.id,
        shotId: targetShotId || undefined,
        ...(destination ? { connectionId: destination.connectionId } : {}),
        parameters: kind === 'video' ? { durationSeconds } : {},
        ...(hasImageInputs(operation) && imageIds.length ? { imageAssetIds: imageIds, allowImageUpload: true } : {}),
        ...(operation === 'first-last-frame-video' ? { referenceRoles: ['first_frame', 'last_frame'] } : {}),
        ...(kind === 'lip-sync' ? { videoAssetId: videoIds[0], audioAssetId: audioIds[0] } : {}),
      };
      if (needsConsent && destination) {
        const grant = await ctx.mediaCommand<{ uploadConsentId: string }>('media.authorize-upload', {
          ...request,
          destination,
        });
        uploadConsentId = grant.uploadConsentId;
      }
      await ctx.mediaCommand('media.generate', {
        ...request,
        ...(uploadConsentId ? { uploadConsentId } : {}),
      });
      setStatus(t('已提交队列'));
      ctx.notify(t('AI 生成任务已提交'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus(msg);
      ctx.notify(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vs-ic-ai-card" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name">
          <Icon name={kind === 'image' ? 'image' : 'video'} size={12} />
          {kind === 'lip-sync' ? t('口型同步') : kind === 'image' ? t('AI 生图') : t('AI 生视频')}
        </strong>
        <span className="vs-ic-badge">{operation}</span>
      </div>
      <div className="vs-ic-field-row">
        <select
          aria-label={t('选择模型')}
          value={selectedModelId}
          disabled={ctx.locked || busy}
          onChange={e => ctx.updateNodeData(node.id, { modelId: e.target.value })}
        >
          {models.length ? models.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>) : <option value="">{t('未配置可用模型')}</option>}
        </select>
        {kind === 'video' && (
          <input
            type="number"
            min={1}
            max={30}
            className="vs-ic-num-input"
            aria-label={t('时长秒')}
            value={durationSeconds}
            disabled={ctx.locked || busy}
            onChange={e => ctx.updateNodeData(node.id, { durationSeconds: Number(e.target.value) || 5 })}
          />
        )}
      </div>
      {kind !== 'lip-sync' && (
        <textarea
          className="vs-ic-note-input"
          value={localPrompt}
          disabled={ctx.locked || busy}
          placeholder={upstreamPrompt ? t('补充提示词（已串联上游）') : t('输入画面提示词…')}
          onChange={e => ctx.updateNodeData(node.id, { prompt: e.target.value })}
        />
      )}
      <div className="vs-ic-card-actions">
        <span className="vs-ic-status-text">{status || t('引用: {count}', { count: kind === 'lip-sync' ? videoIds.length + audioIds.length : imageIds.length })}</span>
        <button type="button" className="vs-ic-action-primary" disabled={ctx.locked || busy} onClick={() => void run()}>
          <Icon name="spark" size={12} /> {busy ? t('提交中') : t('生成')}
        </button>
      </div>
    </div>
  );
}

const aiImageGenPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.aiImageGen,
  category: 'ai',
  title: () => t('AI 生图'),
  description: () => t('文生图或多图融合重绘（遵循上传确认与制作策略）'),
  icon: 'image',
  defaultSize: { width: 268, height: 196 },
  minSize: { width: 224, height: 168 },
  resizable: true,
  creatable: true,
  searchKeywords: ['image', 'gen', 't2i', 'compose', '生图', 'AI'],
  defaultData: () => ({ prompt: '' }),
  ports: () => [
    { id: 'prompt', label: t('提示词'), direction: 'input', kind: 'prompt', role: 'data' },
    { id: 'ref-in', label: t('参考图'), direction: 'input', kind: 'image', multiple: true, role: 'reference' },
    { id: 'image-out', label: t('图片'), direction: 'output', kind: 'image', multiple: true, role: 'asset' },
  ],
  renderCard: props => <MediaGenNodeCard kind="image" {...props} />,
};

const aiVideoGenPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.aiVideoGen,
  category: 'ai',
  title: () => t('AI 生视频'),
  description: () => t('文生视频、图生视频或首尾帧生成'),
  icon: 'video',
  defaultSize: { width: 276, height: 204 },
  minSize: { width: 228, height: 172 },
  resizable: true,
  creatable: true,
  searchKeywords: ['video', 'gen', 't2v', 'i2v', '生视频', '首尾帧'],
  defaultData: () => ({ prompt: '', durationSeconds: 5 }),
  ports: () => [
    { id: 'prompt', label: t('提示词'), direction: 'input', kind: 'prompt', role: 'data' },
    { id: 'first-frame', label: t('首帧'), direction: 'input', kind: 'image', role: 'first_frame' },
    { id: 'last-frame', label: t('尾帧'), direction: 'input', kind: 'image', role: 'last_frame' },
    { id: 'video-out', label: t('视频'), direction: 'output', kind: 'video', multiple: true, role: 'asset' },
  ],
  renderCard: props => <MediaGenNodeCard kind="video" {...props} />,
};

const aiLipSyncPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.aiLipSync,
  category: 'ai',
  title: () => t('口型同步'),
  description: () => t('用音频驱动视频角色口型'),
  icon: 'users',
  defaultSize: { width: 256, height: 152 },
  creatable: true,
  searchKeywords: ['lip', 'sync', '口型', '对口型'],
  defaultData: () => ({}),
  ports: () => [
    { id: 'video-in', label: t('视频'), direction: 'input', kind: 'video', role: 'asset' },
    { id: 'audio-in', label: t('音频'), direction: 'input', kind: 'audio', role: 'asset' },
    { id: 'video-out', label: t('视频'), direction: 'output', kind: 'video', multiple: true, role: 'asset' },
  ],
  renderCard: props => <MediaGenNodeCard kind="lip-sync" {...props} />,
};

function AudioGenCard({ node, ctx }: Parameters<CanvasNodePlugin['renderCard']>[0]) {
  const [busy, setBusy] = useState(false);
  const mode = node.data.mode === 'tts' ? 'tts' : 'sfx';
  const kind = typeof node.data.kind === 'string' && ['whoosh', 'sweep', 'chime', 'click', 'tone', 'noise'].includes(node.data.kind)
    ? node.data.kind
    : 'whoosh';
  const name = typeof node.data.name === 'string' ? node.data.name : t('画布音效');

  const run = async () => {
    if (busy || ctx.locked) return;
    setBusy(true);
    try {
      if (mode === 'sfx') {
        await ctx.mediaCommand('audio.sfx', {
          name,
          spec: { kind, durationSeconds: 1.2 },
        }, true);
        ctx.notify(t('本地音效已生成并加入资产库'), 'success');
      } else {
        ctx.openPanel('audio');
      }
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vs-ic-ai-card" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name"><Icon name="music" size={12} /> {t('音频生成')}</strong>
        <select
          aria-label={t('音频模式')}
          value={mode}
          onChange={e => ctx.updateNodeData(node.id, { mode: e.target.value })}
        >
          <option value="sfx">{t('本地音效')}</option>
          <option value="tts">{t('旁白配音')}</option>
        </select>
      </div>
      {mode === 'sfx' ? (
        <div className="vs-ic-field-row">
          <input
            className="vs-ic-inline-title"
            value={name}
            placeholder={t('音效名称')}
            onChange={e => ctx.updateNodeData(node.id, { name: e.target.value })}
          />
          <select aria-label={t('音效类型')} value={kind} onChange={e => ctx.updateNodeData(node.id, { kind: e.target.value })}>
            <option value="whoosh">Whoosh</option>
            <option value="sweep">Sweep</option>
            <option value="chime">Chime</option>
            <option value="click">Click</option>
            <option value="tone">Tone</option>
            <option value="noise">Noise</option>
          </select>
        </div>
      ) : (
        <p className="vs-ic-card-desc">{t('打开音频面板配置 TTS 音色与逐镜配音。')}</p>
      )}
      <div className="vs-ic-card-actions">
        <button type="button" className="vs-ic-action-primary" disabled={ctx.locked || busy} onClick={() => void run()}>
          <Icon name="music" size={12} /> {mode === 'sfx' ? (busy ? t('生成中') : t('生成音效')) : t('打开配音面板')}
        </button>
      </div>
    </div>
  );
}

const aiAudioGenPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.aiAudioGen,
  category: 'ai',
  title: () => t('音频生成'),
  description: () => t('生成本地过渡音效或跳转 TTS 旁白配音'),
  icon: 'music',
  defaultSize: { width: 248, height: 156 },
  creatable: true,
  searchKeywords: ['audio', 'tts', 'sfx', 'voice', '音效', '配音'],
  defaultData: () => ({ mode: 'sfx', kind: 'whoosh', name: t('画布音效') }),
  ports: () => [
    { id: 'text-in', label: t('台词'), direction: 'input', kind: 'text', role: 'data' },
    { id: 'audio-out', label: t('音频'), direction: 'output', kind: 'audio', multiple: true, role: 'asset' },
  ],
  renderCard: props => <AudioGenCard {...props} />,
};

export const aiGenPack: CanvasPluginPack = {
  id: 'builtin.ai',
  name: () => t('AI 生成'),
  nodes: [promptPlugin, aiImageGenPlugin, aiVideoGenPlugin, aiLipSyncPlugin, aiAudioGenPlugin],
};
