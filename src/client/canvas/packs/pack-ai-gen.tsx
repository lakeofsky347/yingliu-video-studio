import { useEffect, useMemo, useRef, useState } from 'react';
import { resolveCanvasOutputAsset } from '../../../core/canvas.ts';
import { assertProductionOperation } from '../../../core/production-policy.ts';
import { hasImageInputs, mediaOutput, mediaUploadDestination, type MediaOperation, type MediaTask } from '../../../jobs/contracts.ts';
import { getMediaCapabilities, validateMediaRequest } from '../../../models/capabilities.ts';
import type { ModelDefinition, RegistrySnapshot } from '../../../models/contracts.ts';
import { protocolKind } from '../../../models/protocols.ts';
import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasEdgeRecord, CanvasNodePlugin, CanvasPluginPack, CanvasRuntimeContext } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';
import { canvasMediaRequest, findCanvasMediaTask, canStartCanvasMediaRound, canResumeCanvasMediaTask, sameCanvasMediaInput, type CanvasMediaInput, type CanvasMediaRequest } from './media-request.ts';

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

function collectIncomingPrompt(ctx: CanvasRuntimeContext, incomingEdges: CanvasEdgeRecord[], visited = new Set<string>()): string {
  const parts: string[] = [];
  for (const edge of incomingEdges) {
    if (edge.toPort !== 'prompt' && edge.toPort !== 'text-in') continue;
    const src = ctx.canvas.nodes.find(n => n.id === edge.fromNode);
    if (!src || visited.has(src.id)) continue;
    const nextVisited = new Set(visited).add(src.id);
    if (src.type === CANVAS_NODE_TYPES.aiPrompt) {
      const upstream = collectIncomingPrompt(ctx, ctx.canvas.edges.filter(e => e.toNode === src.id), nextVisited);
      if (upstream) parts.push(upstream);
    }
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

function collectIncomingAssetIds(ctx: CanvasRuntimeContext, incomingEdges: CanvasEdgeRecord[], kind: 'image' | 'video' | 'audio', port: string): string[] {
  const ids: string[] = [];
  for (const edge of incomingEdges) {
    if (edge.toPort !== port) continue;
    const src = ctx.canvas.nodes.find(n => n.id === edge.fromNode);
    const asset = src && resolveCanvasOutputAsset(ctx.project, src);
    if (asset?.kind === kind && !ids.includes(asset.id)) ids.push(asset.id);
  }
  return ids;
}

function useMediaCatalog(ctx: CanvasRuntimeContext) {
  const [catalog, setCatalog] = useState<RegistrySnapshot>({ version: 1, connections: [], models: [], roles: [] });
  useEffect(() => {
    let active = true;
    setCatalog({ version: 1, connections: [], models: [], roles: [] });
    ctx.apiCall<RegistrySnapshot>('models.list')
      .then(value => { if (active && value) setCatalog(value); })
      .catch(() => { /* keep empty catalog until configured */ });
    return () => { active = false; };
  }, [ctx.project.id]);
  return catalog;
}

function useCanvasMediaReceipt(ctx: CanvasRuntimeContext, request: CanvasMediaRequest | undefined) {
  const [receipt, setReceipt] = useState<{ requestId: string; task?: MediaTask; checked: boolean; error?: string }>();
  const requestId = request?.requestId;
  useEffect(() => {
    if (!request || !requestId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let taskId: string | undefined;
    let refreshedRevision: number | undefined;
    const poll = async () => {
      let delay = 2000;
      try {
        const task = taskId
          ? await ctx.apiCall<MediaTask>('media.get', { projectId: ctx.project.id, taskId })
          : findCanvasMediaTask((await ctx.apiCall<{ tasks: MediaTask[] }>('media.list', { projectId: ctx.project.id, clientRequestId: requestId })).tasks, request);
        if (!active) return;
        if (task && (task.clientRequestId !== requestId || task.projectId !== ctx.project.id)) throw new Error(t('任务回执不匹配'));
        taskId = task?.id;
        setReceipt({ requestId, task, checked: true });
        if (task?.applied && task.applied.revision !== refreshedRevision && await ctx.refreshProject()) refreshedRevision = task.applied.revision;
        if (task && (task.phase === 'cancelled' || task.phase === 'failed' || (task.phase === 'complete' && (!task.applied || task.applied.revision === refreshedRevision)))) return;
        if (!task || task.phase === 'ready') delay = 5000;
      } catch (error) {
        taskId = undefined;
        if (active) setReceipt(previous => ({ requestId, task: previous?.requestId === requestId ? previous.task : undefined, checked: false, error: error instanceof Error ? error.message : String(error) }));
      }
      if (active) timer = setTimeout(() => void poll(), delay);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [ctx.project.id, requestId]);
  return receipt?.requestId === requestId ? receipt : undefined;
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
    const upstream = collectIncomingPrompt(ctx, incomingEdges, new Set([node.id]));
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
  const submitting = useRef(false);
  const reservation = canvasMediaRequest(node, ctx.project.id);
  const receipt = useCanvasMediaReceipt(ctx, reservation);
  const task = receipt?.task;
  const canStart = !reservation || !!receipt?.checked && (!task || canStartCanvasMediaRound(task) || canResumeCanvasMediaTask(task));
  const firstId = collectIncomingAssetIds(ctx, incomingEdges, 'image', 'first-frame')[0];
  const lastId = collectIncomingAssetIds(ctx, incomingEdges, 'image', 'last-frame')[0];
  const imageIds = kind === 'video' ? [firstId, lastId].filter((id): id is string => !!id) : collectIncomingAssetIds(ctx, incomingEdges, 'image', 'ref-in');
  const videoIds = collectIncomingAssetIds(ctx, incomingEdges, 'video', 'video-in');
  const audioIds = collectIncomingAssetIds(ctx, incomingEdges, 'audio', 'audio-in');
  const upstreamPrompt = collectIncomingPrompt(ctx, incomingEdges, new Set([node.id]));
  const localPrompt = typeof node.data.prompt === 'string' ? node.data.prompt : '';
  const mergedPrompt = [upstreamPrompt, localPrompt].filter(Boolean).join('\n').trim();
  const durationSeconds = typeof node.data.durationSeconds === 'number' && Number.isFinite(node.data.durationSeconds) ? node.data.durationSeconds : undefined;
  const targetShotId = typeof node.data.shotId === 'string' ? node.data.shotId : '';

  const operation: MediaOperation = kind === 'lip-sync'
    ? 'lip-sync-video'
    : kind === 'image'
      ? (imageIds.length >= 2 ? 'image-compose' : 'text-to-image')
      : (imageIds.length >= 2 ? 'first-last-frame-video' : imageIds.length === 1 ? 'image-to-video' : 'text-to-video');

  const models = useMemo(() => filterModels(catalog, operation), [catalog, operation]);
  const selectedModelId = typeof node.data.modelId === 'string'
    ? (models.some(m => m.id === node.data.modelId) ? node.data.modelId : '')
    : models[0]?.id || '';
  const selectedModel = models.find(m => m.id === selectedModelId);
  const selectedConnection = catalog.connections.find(c => c.id === selectedModel?.connectionId);
  const selectedCapabilities = selectedModel && selectedConnection ? getMediaCapabilities({ connection: selectedConnection, model: selectedModel }) : null;
  const aspectRatio = typeof node.data.aspectRatio === 'string' ? node.data.aspectRatio : '';
  const resolution = typeof node.data.resolution === 'string' ? node.data.resolution : '';
  const hideAspect = selectedCapabilities?.protocol === 'kling-video' && !/omni/i.test(selectedCapabilities.model) && hasImageInputs(operation);
  const aspectOptions = hideAspect ? [] : (selectedCapabilities?.protocol === 'volc-video' && hasImageInputs(operation) && /seedance-2-[056]/i.test(selectedCapabilities.model) ? ['adaptive'] : selectedCapabilities?.aspectRatios ?? []);
  const resolutionOptions = selectedCapabilities?.resolutions ?? [];
  const selectedOutput = resolveCanvasOutputAsset(ctx.project, node);
  const generatedAssets = ctx.project.assets.filter(asset => asset.kind === mediaOutput(operation) &&
    (asset.id === selectedOutput?.id || asset.generation?.taskId === task?.id && !!task?.applied?.assetIds.includes(asset.id)) &&
    resolveCanvasOutputAsset(ctx.project, { ...node, data: { ...node.data, outputAssetId: asset.id } })?.id === asset.id);

  const discardRequest = async () => {
    if (!reservation || !receipt?.checked || task || submitting.current || ctx.locked) return;
    submitting.current = true;
    setBusy(true);
    try {
      if (!await ctx.confirmAction({title:t('放弃未受理的请求？'),body:t('宿主确认请求尚未受理后，你可以修改设置并重新生成。'),confirmLabel:t('放弃请求')})) return;
      await ctx.mediaCommand('media.discard-canvas-request',{projectId:ctx.project.id,nodeId:node.id,clientRequestId:reservation.requestId},true);
      setStatus('');
    } catch (error) {
      ctx.notify(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const run = async () => {
    if (submitting.current || ctx.locked || !canStart) return;
    if (task && canResumeCanvasMediaTask(task)) {
      submitting.current = true;
      setBusy(true);
      try {
        await ctx.mediaCommand('media.retry', { projectId: ctx.project.id, taskId: task.id });
        setStatus(t('已恢复查询或结果获取'));
      } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
      finally { submitting.current = false; setBusy(false); }
      return;
    }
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
    const unresolvedReference = incomingEdges.some(edge =>
      (kind === 'image' && edge.toPort === 'ref-in' || kind === 'video' && ['first-frame', 'last-frame'].includes(edge.toPort)) &&
      !collectIncomingAssetIds(ctx, [edge], 'image', edge.toPort).length,
    );
    if (unresolvedReference || kind === 'image' && imageIds.length === 1 || kind === 'video' && lastId && !firstId || new Set(imageIds).size !== imageIds.length) {
      ctx.notify(t('请选择参考图片'), 'warning');
      return;
    }
    if (targetShotId && !ctx.project.shots.some(shot => shot.id === targetShotId)) {
      ctx.notify(t('镜头已移除'), 'warning');
      return;
    }
    const parameters: Record<string, string | number | boolean> = {
      ...(kind === 'video' && durationSeconds !== undefined ? { durationSeconds } : {}),
      ...(selectedCapabilities?.parameters.includes('aspectRatio') && aspectRatio && !hideAspect ? { aspectRatio } : {}),
      ...(selectedCapabilities?.parameters.includes('resolution') && resolution ? { resolution } : {}),
    };
    const effectiveParameters = Object.fromEntries(Object.entries({ ...selectedModel.parameters, ...parameters }).filter(([name]) => !['maxDurationSeconds', 'maxWidth', 'maxHeight', 'maxFps', 'supportsCancel'].includes(name))) as Record<string, string | number | boolean>;
    const referenceRoles = operation === 'first-last-frame-video' ? ['first_frame', 'last_frame'] : undefined;
    try {
      validateMediaRequest({ connection: selectedConnection, model: selectedModel }, { operation, parameters: effectiveParameters, imageAssetIds: imageIds, referenceRoles, ...(kind === 'lip-sync' ? { videoAssetId: videoIds[0], audioAssetId: audioIds[0] } : {}) });
      assertProductionOperation(ctx.project, mediaOutput(operation), targetShotId ? [targetShotId] : undefined);
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'warning');
      return;
    }

    const needsConsent = hasImageInputs(operation) && imageIds.length > 0 || operation === 'lip-sync-video';
    const destination = needsConsent
      ? mediaUploadDestination({ connection: selectedConnection, model: selectedModel })
      : undefined;

    submitting.current = true;
    setBusy(true);
    setStatus('');
    try {
      const input: CanvasMediaInput = {
        projectId: ctx.project.id,
        operation,
        prompt: kind === 'lip-sync' ? t('驱动口型同步') : mergedPrompt,
        modelId: selectedModel.id,
        shotId: targetShotId || undefined,
        connectionId: selectedConnection.id,
        parameters: effectiveParameters,
        ...(hasImageInputs(operation) && imageIds.length ? { imageAssetIds: imageIds, allowImageUpload: true } : {}),
        ...(referenceRoles ? { referenceRoles } : {}),
        ...(kind === 'lip-sync' ? { videoAssetId: videoIds[0], audioAssetId: audioIds[0] } : {}),
      };
      const recovering = !!reservation && !task;
      if (recovering && !sameCanvasMediaInput(reservation.input, input)) {
        ctx.notify(t('待确认请求的输入已变化，请恢复原生成设置后重试'), 'warning');
        return;
      }
      if (task && !await ctx.confirmAction({ title: t('开始新一轮生成？'), body: t('将新建生成任务，可能产生新的费用。'), confirmLabel: t('新一轮生成') })) return;
      if (recovering && !needsConsent && !await ctx.confirmAction({ title: t('恢复原生成请求？'), body: t('尚未查到任务回执。将使用同一请求 ID 重试，若此前未受理可能产生费用。'), confirmLabel: t('重试原请求') })) return;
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

      setStatus(t('正在提交'));
      await ctx.mediaCommand<MediaTask>('canvas.media.generate', {
        projectId: ctx.project.id,
        nodeId: node.id,
        previousRequestId: reservation?.requestId,
        requestId: recovering ? reservation.requestId : crypto.randomUUID(),
        input,
        destination,
      });
      setStatus(t('已提交队列'));
      ctx.notify(t('AI 生成任务已提交'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus(msg);
      ctx.notify(msg, 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="vs-ic-ai-card" data-ic-scroll="" onPointerDown={e => e.stopPropagation()}>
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
          {!selectedModelId && <option value="">{t('未配置可用模型')}</option>}
          {models.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
        </select>
        {kind === 'video' && (
          <input
            type="number"
            min={1}
            max={120}
            step="any"
            className="vs-ic-num-input"
            aria-label={t('时长秒')}
            value={durationSeconds ?? ''}
            placeholder={String(selectedModel?.parameters.durationSeconds ?? '')}
            disabled={ctx.locked || busy}
            onChange={e => ctx.updateNodeData(node.id, { durationSeconds: e.target.value === '' ? null : Number(e.target.value) })}
          />
        )}
      </div>
      <select aria-label={t('关联镜头')} value={targetShotId} disabled={ctx.locked || busy} onChange={e => ctx.updateNodeData(node.id, { shotId: e.target.value })}>
        <option value="">{t('加入素材库')}</option>
        {ctx.project.shots.map(shot => <option key={shot.id} value={shot.id}>{shot.title}</option>)}
      </select>
      {kind !== 'lip-sync' && (aspectOptions.length > 0 || resolutionOptions.length > 0) && (
        <div className="vs-ic-field-row">
          {aspectOptions.length > 0 && selectedCapabilities?.parameters.includes('aspectRatio') && (
            <select aria-label={t('生成画面比例')} value={aspectRatio} disabled={ctx.locked || busy} onChange={e => ctx.updateNodeData(node.id, { aspectRatio: e.target.value || null })}>
              <option value="">{t('服务默认')}</option>
              {aspectOptions.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          )}
          {resolutionOptions.length > 0 && selectedCapabilities?.parameters.includes('resolution') && (
            <select aria-label={t('生成视频分辨率')} value={resolution} disabled={ctx.locked || busy} onChange={e => ctx.updateNodeData(node.id, { resolution: e.target.value || null })}>
              <option value="">{t('服务默认')}</option>
              {resolutionOptions.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          )}
        </div>
      )}
      {kind !== 'lip-sync' && (
        <textarea
          className="vs-ic-note-input"
          value={localPrompt}
          disabled={ctx.locked || busy}
          placeholder={upstreamPrompt ? t('补充提示词（已串联上游）') : t('输入画面提示词…')}
          onChange={e => ctx.updateNodeData(node.id, { prompt: e.target.value })}
        />
      )}
      {generatedAssets.length > 0 && <select aria-label={t('选择节点输出素材')} value={selectedOutput?.id ?? ''} disabled={ctx.locked || busy} onChange={e => ctx.updateNodeData(node.id, { outputAssetId: e.target.value || null })}>
        <option value="">{t('未选')}</option>
        {generatedAssets.map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
      </select>}
      {reservation && <input aria-label={task ? t('任务 ID') : t('请求 ID')} title={task ? t('任务 ID') : t('请求 ID')} readOnly value={task?.id ?? reservation.requestId} onFocus={event => event.target.select()} />}
      <div className="vs-ic-card-actions">
        <span className="vs-ic-status-text" title={receipt?.error || task?.error || status}>{receipt?.error || task?.message || status || (reservation && (receipt?.checked ? t('尚未查到任务回执，可重试原请求') : t('正在查询任务回执'))) || t('引用: {count}', { count: kind === 'lip-sync' ? videoIds.length + audioIds.length : imageIds.length })}</span>
        {reservation && <button type="button" className="vs-ic-pill-btn" onClick={() => ctx.openPanel('media')}>{t('生成任务')}</button>}
        {reservation && receipt?.checked && !task && <button type="button" className="vs-ic-pill-btn" disabled={ctx.locked || busy} onClick={() => void discardRequest()}>{t('放弃请求')}</button>}
        <button type="button" className="vs-ic-action-primary" disabled={ctx.locked || busy || !canStart} onClick={() => void run()}>
          <Icon name="spark" size={12} /> {busy ? t('提交中') : task ? (canResumeCanvasMediaTask(task) ? t('恢复查询') : canStartCanvasMediaRound(task) ? t('新一轮生成') : t('任务进行中')) : reservation ? t('重试原请求') : t('生成')}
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
  defaultSize: { width: 268, height: 240 },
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
  defaultData: () => ({ prompt: '' }),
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
  const submitting = useRef(false);
  const mode = node.data.mode === 'tts' ? 'tts' : 'sfx';
  const kind = typeof node.data.kind === 'string' && ['whoosh', 'sweep', 'chime', 'click', 'tone', 'noise'].includes(node.data.kind)
    ? node.data.kind
    : 'whoosh';
  const name = typeof node.data.name === 'string' ? node.data.name : t('画布音效');
  const selectedOutput = resolveCanvasOutputAsset(ctx.project, node);
  const audioAssets = ctx.project.assets.filter(asset => asset.kind === 'audio' &&
    resolveCanvasOutputAsset(ctx.project, { ...node, data: { ...node.data, outputAssetId: asset.id } })?.id === asset.id);

  const run = async () => {
    if (submitting.current || ctx.locked) return;
    submitting.current = true;
    setBusy(true);
    try {
      if (mode === 'sfx') {
        await ctx.mediaCommand('audio.sfx', {
          projectId: ctx.project.id,
          name,
          spec: { kind, durationSeconds: 1.2 },
          assetOnly: true,
        }, true);
        ctx.notify(t('本地音效已生成并加入资产库'), 'success');
      } else {
        ctx.openPanel('audio');
      }
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="vs-ic-ai-card" data-ic-scroll="" onPointerDown={e => e.stopPropagation()}>
      <div className="vs-ic-card-meta">
        <strong className="vs-ic-card-name"><Icon name="music" size={12} /> {t('音频生成')}</strong>
        <select
          aria-label={t('音频模式')}
          value={mode}
          disabled={ctx.locked || busy}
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
            disabled={ctx.locked || busy}
            placeholder={t('音效名称')}
            onChange={e => ctx.updateNodeData(node.id, { name: e.target.value })}
          />
          <select aria-label={t('音效类型')} value={kind} disabled={ctx.locked || busy} onChange={e => ctx.updateNodeData(node.id, { kind: e.target.value })}>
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
      {audioAssets.length > 0 && <select aria-label={t('选择节点输出素材')} value={selectedOutput?.id ?? ''} disabled={ctx.locked || busy} onChange={e => ctx.updateNodeData(node.id, { outputAssetId: e.target.value || null })}>
        <option value="">{t('未选')}</option>
        {audioAssets.map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
      </select>}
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
