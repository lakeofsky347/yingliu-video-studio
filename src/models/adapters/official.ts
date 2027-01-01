import { createHmac } from 'node:crypto';
import type { ModelDiscoveryResult, ProviderConnection, ProviderModelOption } from '../contracts.ts';
import {mediaOutput,type MediaArtifact,type MediaOperation,type RemoteJob,type RemoteStatus} from '../../jobs/contracts.ts';
import { cancelVideo, generateImage, getVideo, lookupVideo, submitVideo, type AdapterContext, type AdapterInput } from './media.ts';
import { isDashScopeHappyWan, isDashScopeKf2v, isDashScopeWan27I2v, isDashScopeWan27T2v, isGeminiOmniVideo, isKlingOmni, klingNeedsPro, seedreamDefaultsToJpeg, validateMediaRequest } from '../capabilities.ts';
import { protocolInfo } from '../protocols.ts';

type Json = Record<string, unknown>;
const record = (value: unknown, label: string): Json => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label);
  return value as Json;
};
const text = (value: unknown): string => typeof value === 'string' ? value : '';
function endpoint(connection: ProviderConnection, path: string): string {
  const base = connection.baseUrl.replace(/\/+$/, '');
  return base + (path.startsWith('/') ? path : '/' + path);
}
function v1Path(connection: ProviderConnection, path: string): string {
  const normalized = path.startsWith('/') ? path : '/' + path;
  return /\/v1$/.test(connection.baseUrl.replace(/\/+$/, '')) && normalized.startsWith('/v1/') ? normalized.slice(3) : normalized;
}
function bearer(connection: ProviderConnection, key?: string): string {
  if (connection.auth === 'none') return '';
  if (!key) throw Object.assign(new Error('媒体服务凭据不可用，请配置或解锁后重试'), { code: 'NEEDS_CREDENTIALS' });
  if (connection.protocol === 'kling-video' && key.includes(':')) {
    const split = key.indexOf(':');
    const ak = key.slice(0, split).trim(), sk = key.slice(split + 1).trim();
    if (!ak || !sk) throw new Error('可灵密钥须为 Bearer Token，或 accessKey:secretKey');
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: ak, exp: now + 1800, nbf: now - 5 })).toString('base64url');
    const body = header + '.' + payload;
    return body + '.' + createHmac('sha256', sk).update(body).digest('base64url');
  }
  return key;
}
function headers(connection: ProviderConnection, key: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  const token = bearer(connection, key);
  const result: Record<string, string> = { Accept: 'application/json', ...extra };
  if (connection.auth === 'bearer' && token) result[connection.protocol.startsWith('gemini-') ? 'x-goog-api-key' : 'Authorization'] = connection.protocol.startsWith('gemini-') ? token : 'Bearer ' + token;
  return result;
}
async function readJson(response: Response, label: string, maxMiB = 48, allowEmpty = false): Promise<unknown> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(label + '失败（HTTP ' + response.status + '）'), { httpStatus: response.status });
  }
  if (allowEmpty && (response.status === 204 || response.headers.get('content-length') === '0')) {
    void response.body?.cancel().catch(() => {});
    return {};
  }
  if (!response.body) {
    if (allowEmpty) return {};
    throw new Error(label + '响应为空');
  }
  const reader = response.body.getReader();
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > maxMiB * 1024 * 1024) throw new Error(`${label} JSON 超过 ${maxMiB} MiB`);
      parts.push(next.value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const raw = Buffer.concat(parts).toString('utf8');
  if (allowEmpty && !raw.trim()) return {};
  try { return JSON.parse(raw); } catch { throw new Error(label + '返回无效 JSON'); }
}
async function call(context: AdapterContext, path: string, body?: unknown, options: {extraHeaders?:Record<string,string>;label?:string;maxMiB?:number;method?:'GET'|'POST'|'DELETE';allowEmpty?:boolean} = {}): Promise<unknown> {
  const response = await (context.fetch ?? fetch)(endpoint(context.connection, path), {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    redirect: 'error',
    headers: headers(context.connection, context.key, body === undefined ? options.extraHeaders : { 'Content-Type': 'application/json', ...options.extraHeaders }),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.any([context.signal, AbortSignal.timeout(context.connection.requestTimeoutMs)]),
  });
  return readJson(response, options.label ?? '媒体接口', options.maxMiB, options.allowEmpty);
}

export class ModelDiscoveryError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const maxCatalogPages = 10;
const maxCatalogModels = 1000;
const dashscopePageSize = 50;

/** The untrusted directory supplies suggestions only; never copy capabilities or parameters into the registry. */
function catalogOption(value: unknown, connection: ProviderConnection, key: string | undefined): ProviderModelOption | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const row = value as Json;
  const source = protocolInfo(connection.protocol).modelDiscovery;
  if (source === 'volc' && row.domain) {
    const expectedDomain = connection.protocol === 'volc-image' ? 'ImageGeneration' : 'VideoGeneration';
    if (row.domain !== expectedDomain) return;
  }
  if (source === 'gemini' && Array.isArray(row.supportedGenerationMethods)) {
    const rawCandidate = text(row.name).replace(/^models\//, '').trim();
    const isOmni = connection.protocol === 'gemini-video' && isGeminiOmniVideo(rawCandidate);
    const method = connection.protocol === 'gemini-video' ? 'predictLongRunning' : 'generateContent';
    if (!isOmni && !row.supportedGenerationMethods.includes(method)) return;
  }
  if (source === 'dashscope' && Array.isArray(row.capabilities)) {
    const expectedCap = connection.protocol === 'dashscope-image' ? 'IG' : 'VG';
    if (!row.capabilities.includes(expectedCap)) return;
  }
  const rawId = source === 'gemini' ? text(row.name).replace(/^models\//, '') : text(source === 'dashscope' ? row.model : row.id);
  const id = rawId.trim();
  const safe = (value: string) => value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value) && (!key || !value.includes(key));
  if (!safe(id)) return;
  if (source === 'openai') {
    // Exclude known cross-modality IDs. Keep private deployment names selectable.
    const protocol = connection.protocol;
    if (/^(?:gpt-image-|chatgpt-image-latest$|dall-e-[23]$)/i.test(id) && protocol !== 'images') return;
    if (/^sora-2(?:-|$)/i.test(id) && protocol !== 'openai-videos') return;
    if (/^(?:tts-1|gpt-4o-mini-tts)(?:-|$)/i.test(id) && protocol !== 'speech') return;
    if (/^mimo-v[0-9.]+-tts(?:-|$)/i.test(id) && protocol !== 'speech' && protocol !== 'mimo-speech') return;
    if (/^(?:whisper-1$|text-embedding-|omni-moderation-|gpt-4o(?:-mini)?-transcribe(?:-|$))/i.test(id)) return;
    if (/^(?:gpt-(?:4o|4[.]1|5(?:[.][0-9]+)?)(?:-mini|-nano)?|o[134](?:-mini)?)(?:-[0-9]{4}-[0-9]{2}-[0-9]{2})?$/i.test(id) && protocol !== 'chat-completions') return;
  }
  if (source === 'gemini' && connection.protocol === 'gemini-image') {
    if (/^(?:imagen|veo|lyria|gemma|aqa|text-embedding|gemini-embedding|gemini-omni|gemini-live|gemini-transcribe|genie)-/i.test(id)) return;
    if (/(?:^|-)(?:tts|embedding|live|transcribe)(?:-|$)/i.test(id)) return;
    if (/^gemini-/i.test(id) && !/image|nano-banana/i.test(id)) return;
  }
  if (source === 'gemini' && connection.protocol === 'gemini-video' && /^(?:gemini|imagen|lyria|gemma|text-embedding|genie)-/i.test(id) && !isGeminiOmniVideo(id)) return;
  const name = text(source === 'gemini' ? row.displayName : row.name).trim();
  return { id, name: safe(name) ? name : id };
}

export async function discoverProviderModels(context: AdapterContext): Promise<ModelDiscoveryResult> {
  const source = protocolInfo(context.connection.protocol).modelDiscovery;
  if (!source) throw new ModelDiscoveryError('MODEL_DISCOVERY_UNSUPPORTED', '此协议暂不支持查询模型目录，可手动填写模型 ID。');
  const timeout = AbortSignal.timeout(Math.min(context.connection.requestTimeoutMs, 15_000));
  const signal = AbortSignal.any([context.signal, timeout]);
  const models = new Map<string, ProviderModelOption>();
  const seenTokens = new Set<string>();
  let token = '';
  let truncated = false;
  try {
    for (let page = 1; page <= maxCatalogPages; page++) {
      const query = new URLSearchParams();
      if (source === 'openai' && token) query.set('after', token);
      if (source === 'gemini') {
        query.set('pageSize', '100');
        if (token) query.set('pageToken', token);
      } else if (source === 'dashscope') {
        query.set('capabilities', context.connection.protocol === 'dashscope-image' ? 'IG' : 'VG');
        query.set('page_no', String(page));
        query.set('page_size', String(dashscopePageSize));
      }
      const payload = record(await call({ ...context, signal }, `/models${query.size ? '?' + query : ''}`, undefined, { label: '模型目录', maxMiB: 4 }), '模型目录返回无效对象');
      const output = source === 'dashscope' ? record(payload.output, '模型目录缺少分页数据') : payload;
      const entries = source === 'gemini' || source === 'dashscope' ? output.models : output.data;
      if (payload.success === false || !Array.isArray(entries)) throw new Error('模型目录响应无效');
      for (const entry of entries) {
        const model = catalogOption(entry, context.connection, context.key);
        if (!model || models.has(model.id)) continue;
        if (models.size >= maxCatalogModels) { truncated = true; break; }
        models.set(model.id, model);
      }
      const nextToken = text(source === 'openai' ? output.last_id : output.nextPageToken);
      const pageSize = typeof output.page_size === 'number' && output.page_size > 0 ? output.page_size : dashscopePageSize;
      const hasNext = source === 'openai' ? output.has_more === true : source === 'gemini' ? Boolean(nextToken) : source === 'dashscope' && typeof output.total === 'number' && page * pageSize < output.total;
      if (truncated || !hasNext) {
        truncated ||= output.has_more === true;
        break;
      }
      const unsafeToken = (source === 'gemini' || source === 'openai') && (!nextToken.trim() || /[\u0000-\u001f\u007f]/.test(nextToken) || nextToken.length > 2048 || seenTokens.has(nextToken) || Boolean(context.key && nextToken.includes(context.key)));
      if (page === maxCatalogPages || models.size >= maxCatalogModels || unsafeToken) {
        truncated = true;
        break;
      }
      if (source === 'gemini' || source === 'openai') { seenTokens.add(nextToken); token = nextToken; }
    }
  } catch (error) {
    if (timeout.aborted) throw new ModelDiscoveryError('MODEL_DISCOVERY_TIMEOUT', '模型目录请求超时，请重试。');
    const status = error && typeof error === 'object' && 'httpStatus' in error ? error.httpStatus : undefined;
    if (status === 401 || status === 403) throw new ModelDiscoveryError('MODEL_DISCOVERY_AUTH', `模型目录鉴权失败（HTTP ${status}），请检查 API Key 和权限。`);
    if (status === 404 || status === 405 || status === 501) throw new ModelDiscoveryError('MODEL_DISCOVERY_UNSUPPORTED', `此服务地址未提供可用的模型目录（HTTP ${status}），可手动填写模型 ID。`);
    const detail = typeof status === 'number' ? `（HTTP ${status}）` : '';
    throw new ModelDiscoveryError('MODEL_DISCOVERY_FAILED', `无法读取模型目录${detail}，请检查服务地址后重试，或手动填写模型 ID。`);
  }
  return { models: [...models.values()].sort((a,b) => a.id.localeCompare(b.id)), truncated };
}
function dataImage(dataUrl: string): { mime: string; base64: string } {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match?.[1] || !match[2]) throw new Error('参考图片必须是 PNG、JPEG 或 WebP');
  return { mime: match[1], base64: match[2] };
}
function firstImage(input: AdapterInput): { mime: string; base64: string; dataUrl: string } | undefined {
  const image = input.inputs[0];
  if (!image) return undefined;
  const parsed = dataImage(image.dataUrl);
  return { ...parsed, dataUrl: image.dataUrl };
}
function artifact(connection: ProviderConnection, url: string, mimeType: string): MediaArtifact {
  let sameOrigin = false;
  try { sameOrigin = new URL(url).origin === new URL(connection.baseUrl).origin; } catch { sameOrigin = false; }
  return { url, mimeType, ...(sameOrigin ? { sameOriginAuth: true } : {}) };
}
function job(jobId: string, status: RemoteStatus, extra: Partial<RemoteJob> = {}): RemoteJob {
  if (!jobId) throw new Error('媒体接口没有返回任务 ID');
  return { jobId, status, ...extra };
}
const videoStatus = (value: string): RemoteStatus => {
  const status = value.toLowerCase();
  if (['queued', 'submitted', 'pending', 'preparing', 'queueing', 'starting'].includes(status)) return 'queued';
  if (['running', 'processing', 'in_progress'].includes(status)) return 'running';
  if (['succeeded', 'succeed', 'success', 'completed'].includes(status)) return 'succeeded';
  if (['cancelled', 'canceled', 'aborted'].includes(status)) return 'cancelled';
  if (['failed', 'fail', 'error', 'expired'].includes(status)) return 'failed';
  throw new Error('媒体接口返回了无法识别的任务状态');
};
function numberParam(input: AdapterInput, key: string): number | undefined {
  const value = input.parameters[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function stringParam(input: AdapterInput, key: string): string | undefined {
  const value = input.parameters[key];
  return typeof value === 'string' && value ? value : undefined;
}
function booleanParam(input: AdapterInput, key: string): boolean | undefined {
  const value = input.parameters[key];
  return typeof value === 'boolean' ? value : undefined;
}

async function geminiImage(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const images=input.inputs.map(image=>{
    const {mime,base64}=dataImage(image.dataUrl);
    return {inlineData:{mimeType:mime,data:base64}};
  });
  const aspectRatio = stringParam(input, 'aspectRatio');
  const imageSize = stringParam(input, 'imageSize');
  const imageConfig = aspectRatio || imageSize ? { ...(aspectRatio ? { aspectRatio } : {}), ...(imageSize ? { imageSize } : {}) } : undefined;
  const data = record(await call(context, '/models/' + encodeURIComponent(input.model.model) + ':generateContent', {
    contents: [{ role: 'user', parts: [{ text: input.prompt },...images] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(imageConfig ? { imageConfig } : {}) },
  }), 'Gemini 图像接口返回无效对象');
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const artifacts: MediaArtifact[] = [];
  for (const candidate of candidates) {
    const content = record(candidate, 'Gemini 候选结果无效').content;
    const parts = Array.isArray(record(content ?? {}, 'Gemini 候选结果无效').parts) ? record(content ?? {}, 'Gemini 候选结果无效').parts as unknown[] : [];
    for (const part of parts) {
      const partObj = record(part, 'Gemini 分片无效');
      if (partObj.thought === true) continue;
      const inline = partObj.inlineData ?? partObj.inline_data;
      if (!inline || typeof inline !== 'object') continue;
      const body = inline as Json;
      const mimeType = text(body.mimeType) || text(body.mime_type);
      if (typeof body.data === 'string' && body.data && mimeType.startsWith('image/')) artifacts.push({ base64: body.data, mimeType });
    }
  }
  if (!artifacts.length) throw new Error('Gemini 没有返回图像');
  return job(input.clientRequestId, 'succeeded', { artifacts });
}

async function volcImageSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const size = stringParam(input, 'size');
  const responseFormat = stringParam(input, 'response_format');
  const watermark = booleanParam(input, 'watermark');
  const outputFormat = stringParam(input, 'output_format');
  const seed = numberParam(input, 'seed');
  const body = record(await call(context, '/images/generations', {
    model: input.model.model,
    prompt: input.prompt,
    ...(input.inputs.length ? { image: input.inputs.length === 1 ? input.inputs[0]!.dataUrl : input.inputs.map(item => item.dataUrl) } : {}),
    ...(size ? { size } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(outputFormat ? { output_format: outputFormat } : {}),
    ...(watermark !== undefined ? { watermark } : {}),
    ...(seed !== undefined ? { seed } : {}),
  }), '火山方舟图像接口返回无效对象');
  const items = Array.isArray(body.data) ? body.data : [];
  const artifacts: MediaArtifact[] = items.map(raw => {
    const item = record(raw, '火山方舟图像产物无效');
    const format = text(item.output_format) || outputFormat || (seedreamDefaultsToJpeg(input.model.model) ? 'jpeg' : 'png');
    const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    if (typeof item.b64_json === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(item.b64_json)) return { base64: item.b64_json, mimeType };
    const url = text(item.url);
    if (url) return artifact(context.connection, url, mimeType);
    throw new Error('生图产物缺少 URL 或 Base64');
  });
  if (!artifacts.length) throw new Error('火山方舟没有返回图像');
  return job(input.clientRequestId, 'succeeded', { artifacts });
}

async function dashscopeImageSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const content: Json[] = [...input.inputs.map(item => ({ image: item.dataUrl })), { text: input.prompt }];
  const rawSize = stringParam(input, 'size');
  const size = rawSize ? rawSize.replace(/^(\d+)x(\d+)$/i, '$1*$2') : undefined;
  const n = numberParam(input, 'n');
  const negativePrompt = stringParam(input, 'negativePrompt');
  const watermark = booleanParam(input, 'watermark');
  const promptExtend = booleanParam(input, 'promptExtend');
  const seed = numberParam(input, 'seed');
  const parameters: Json = {
    ...(size ? { size } : {}),
    ...(n !== undefined ? { n } : {}),
    ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
    ...(watermark !== undefined ? { watermark } : {}),
    ...(promptExtend !== undefined ? { prompt_extend: promptExtend } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(input.model.model === 'wan2.6-image' ? { enable_interleave: false } : {}),
  };
  const body = record(await call(context, '/services/aigc/multimodal-generation/generation', {
    model: input.model.model,
    input: { messages: [{ role: 'user', content }] },
    ...(Object.keys(parameters).length ? { parameters } : {}),
  }), '百炼图像接口返回无效对象');
  const output = record(body.output ?? {}, '百炼图像接口没有返回结果');
  const choices = Array.isArray(output.choices) ? output.choices : [];
  const artifacts: MediaArtifact[] = [];
  for (const choice of choices) {
    const msg = record(record(choice, '百炼图像候选无效').message ?? {}, '百炼图像候选无效');
    const parts = Array.isArray(msg.content) ? msg.content : [];
    for (const part of parts) {
      const value = text(record(part, '百炼图像产物无效').image);
      if (!value) continue;
      const dataMatch = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
      if (dataMatch?.[1] && dataMatch[2]) artifacts.push({ base64: dataMatch[2], mimeType: dataMatch[1] });
      else artifacts.push(artifact(context.connection, value, 'image/png'));
    }
  }
  if (!artifacts.length) throw new Error('百炼没有返回图像');
  return job(input.clientRequestId, 'succeeded', { artifacts });
}

function openaiVideoProgress(value: unknown, status: RemoteStatus): number | undefined {
  if (status === 'succeeded') return 1;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  // The official API returns an integer percentage. Some compatible endpoints use fractions.
  const fraction = value > 1 || Number.isInteger(value) ? value / 100 : value;
  return Math.max(0, Math.min(1, fraction));
}

async function openaiVideoSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const seconds = numberParam(input, 'durationSeconds');
  const width = numberParam(input, 'width'), height = numberParam(input, 'height');
  const ratio=stringParam(input,'aspectRatio');
  const size = width && height ? width + 'x' + height : ratio==='16:9'?'1280x720':ratio==='9:16'?'720x1280':undefined;
  const image = firstImage(input);
  let data: unknown;
  if (!image) {
    data = await call(context, '/videos', { model: input.model.model, prompt: input.prompt, ...(seconds ? { seconds: String(seconds) } : {}), ...(size ? { size } : {}) });
  } else {
    const form = new FormData();
    form.set('model', input.model.model);
    form.set('prompt', input.prompt);
    if (seconds) form.set('seconds', String(seconds));
    if (size) form.set('size', size);
    const bytes = Buffer.from(image.base64, 'base64');
    form.set('input_reference', new Blob([bytes], { type: image.mime }), 'reference.' + (image.mime === 'image/jpeg' ? 'jpg' : image.mime === 'image/webp' ? 'webp' : 'png'));
    const response = await (context.fetch ?? fetch)(endpoint(context.connection, '/videos'), {
      method: 'POST', redirect: 'error', headers: headers(context.connection, context.key), body: form,
      signal: AbortSignal.any([context.signal, AbortSignal.timeout(context.connection.requestTimeoutMs)]),
    });
    data = await readJson(response, 'OpenAI Videos');
  }
  const body = record(data, 'OpenAI Videos 返回无效对象');
  const id = text(body.id);
  const status = videoStatus(text(body.status) || 'queued');
  const progress = openaiVideoProgress(body.progress, status);
  const error = body.error && typeof body.error === 'object' ? text((body.error as Json).message) : text(body.error);
  return job(id, status, { ...(progress !== undefined ? { progress } : {}), ...(error ? { error } : {}), ...(status === 'succeeded' ? { artifacts: [artifact(context.connection, endpoint(context.connection, '/videos/' + encodeURIComponent(id) + '/content'), 'video/mp4')] } : {}) });
}

async function openaiVideoPoll(context: AdapterContext, jobId: string): Promise<RemoteJob> {
  const body = record(await call(context, '/videos/' + encodeURIComponent(jobId)), 'OpenAI Videos 返回无效对象');
  const status = videoStatus(text(body.status) || 'running');
  const progress = openaiVideoProgress(body.progress, status);
  const error = body.error && typeof body.error === 'object' ? text((body.error as Json).message) : text(body.error);
  return job(text(body.id) || jobId, status, { ...(progress !== undefined ? { progress } : {}), ...(error ? { error } : {}), ...(status === 'succeeded' ? { artifacts: [artifact(context.connection, endpoint(context.connection, '/videos/' + encodeURIComponent(jobId) + '/content'), 'video/mp4')] } : {}) });
}

async function klingSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const image = firstImage(input);
  const tail = input.operation === 'first-last-frame-video' ? dataImage(input.inputs[1]!.dataUrl) : undefined;
  const duration = numberParam(input, 'durationSeconds');
  const mode = stringParam(input, 'mode');
  const aspectRatio = stringParam(input, 'aspectRatio');
  const generateAudio = input.requiresAudio ? true : booleanParam(input, 'generateAudio');
  const cfgScale = numberParam(input, 'cfgScale');
  if (isKlingOmni(input.model.model)) {
    const imageList: Json[] = [];
    if (image) imageList.push({ image_url: image.base64, type: 'first_frame' });
    if (tail) imageList.push({ image_url: tail.base64, type: 'end_frame' });
    const body = record(await call(context, v1Path(context.connection, '/v1/videos/omni-video'), {
      model_name: input.model.model,
      prompt: input.prompt,
      ...(imageList.length ? { image_list: imageList } : {}),
      ...(mode ? { mode } : {}),
      ...(aspectRatio || !image ? { aspect_ratio: aspectRatio ?? '16:9' } : {}),
      ...(duration ? { duration: String(duration) } : {}),
      ...(generateAudio !== undefined ? { sound: generateAudio ? 'on' : 'off' } : {}),
    }), '可灵接口返回无效对象');
    if (typeof body.code === 'number' && body.code !== 0) throw new Error(text(body.message) || '可灵拒绝了请求');
    const data = record(body.data ?? body, '可灵接口没有返回任务');
    const id = text(data.task_id);
    if (!id) throw new Error('可灵接口没有返回任务 ID');
    return job('omni-video:' + id, videoStatus(text(data.task_status) || 'submitted'));
  }
  const path = v1Path(context.connection, image ? '/v1/videos/image2video' : '/v1/videos/text2video');
  const resolvedMode = mode ?? (klingNeedsPro(input.model.model, input.operation, generateAudio === true) ? 'pro' : undefined);
  const body = record(await call(context, path, {
    model_name: input.model.model,
    prompt: input.prompt,
    ...(stringParam(input, 'negativePrompt') ? { negative_prompt: stringParam(input, 'negativePrompt') } : {}),
    ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    ...(duration ? { duration: String(duration) } : {}),
    ...(image ? { image: image.base64 } : {}),
    ...(tail ? { image_tail: tail.base64 } : {}),
    ...(resolvedMode ? { mode: resolvedMode } : {}),
    ...(generateAudio !== undefined ? { sound: generateAudio ? 'on' : 'off' } : {}),
    ...(cfgScale !== undefined ? { cfg_scale: cfgScale } : {}),
  }), '可灵接口返回无效对象');
  if (typeof body.code === 'number' && body.code !== 0) throw new Error(text(body.message) || '可灵拒绝了请求');
  const data = record(body.data ?? body, '可灵接口没有返回任务');
  const id = text(data.task_id);
  if(!id)throw new Error('可灵接口没有返回任务 ID');
  return job((image ? 'image2video:' : 'text2video:') + id, videoStatus(text(data.task_status) || 'submitted'));
}
async function klingPoll(context: AdapterContext, jobId: string): Promise<RemoteJob> {
  const split = jobId.indexOf(':');
  const kind = split > 0 ? jobId.slice(0, split) : 'text2video';
  const id = split > 0 ? jobId.slice(split + 1) : jobId;
  const body = record(await call(context, v1Path(context.connection, '/v1/videos/' + kind + '/' + encodeURIComponent(id))), '可灵接口返回无效对象');
  if (typeof body.code === 'number' && body.code !== 0) throw new Error(text(body.message) || '可灵拒绝了请求');
  const data = record(body.data ?? body, '可灵任务无效');
  const status = videoStatus(text(data.task_status) || 'processing');
  const result = data.task_result && typeof data.task_result === 'object' ? data.task_result as Json : {};
  const videos = Array.isArray(result.videos) ? result.videos : [];
  const artifacts = videos.flatMap(item => { const url = text(record(item, '可灵产物无效').url); return url ? [artifact(context.connection, url, 'video/mp4')] : []; });
  if (status === 'succeeded' && !artifacts.length) throw new Error('可灵成功状态缺少视频地址');
  return job(jobId, status, { ...(text(data.task_status_msg) ? { error: text(data.task_status_msg) } : {}), ...(artifacts.length ? { artifacts } : {}) });
}

async function minimaxSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const image = firstImage(input);
  const lastFrame = input.operation === 'first-last-frame-video' ? input.inputs[1]!.dataUrl : undefined;
  const duration = numberParam(input, 'durationSeconds');
  const resolution = stringParam(input, 'resolution');
  const promptOptimizer = booleanParam(input, 'promptOptimizer');
  const fastPretreatment = booleanParam(input, 'fastPretreatment');
  const isSubjectRef = input.model.model === 'S2V-01';
  const body = record(await call(context, v1Path(context.connection, '/v1/video_generation'), {
    model: input.model.model, prompt: input.prompt,
    ...(duration ? { duration } : {}),
    ...(resolution ? { resolution } : {}),
    ...(promptOptimizer !== undefined ? { prompt_optimizer: promptOptimizer } : {}),
    ...(fastPretreatment !== undefined ? { fast_pretreatment: fastPretreatment } : {}),
    ...(isSubjectRef && image
      ? { subject_reference: [{ type: 'character', image: [image.dataUrl] }] }
      : image ? { first_frame_image: image.dataUrl } : {}),
    ...(lastFrame && !isSubjectRef ? { last_frame_image: lastFrame } : {}),
  }), 'MiniMax 接口返回无效对象');
  const base = body.base_resp && typeof body.base_resp === 'object' ? body.base_resp as Json : {};
  if (typeof base.status_code === 'number' && base.status_code !== 0) throw new Error(text(base.status_msg) || 'MiniMax 拒绝了生成请求');
  return job(text(body.task_id), 'queued');
}
async function minimaxPoll(context: AdapterContext, jobId: string): Promise<RemoteJob> {
  const body = record(await call(context, v1Path(context.connection, '/v1/query/video_generation?task_id=' + encodeURIComponent(jobId))), 'MiniMax 查询返回无效对象');
  const base = body.base_resp && typeof body.base_resp === 'object' ? body.base_resp as Json : {};
  if (base.status_code === 1026 || base.status_code === 1027) {
    return job(jobId, 'failed', { error: text(base.status_msg) || 'MiniMax 视频内容审核失败' });
  }
  if (typeof base.status_code === 'number' && base.status_code !== 0) throw new Error(text(base.status_msg) || 'MiniMax 查询失败');
  const status = videoStatus(text(body.status) || 'processing');
  if (status === 'failed') {
    const message = text(base.status_msg);
    return job(jobId, status, { error: message && message.toLowerCase() !== 'success' ? message : 'MiniMax 视频生成失败' });
  }
  if (status !== 'succeeded') return job(jobId, status);
  const fileId = text(body.file_id);
  if (!fileId) throw new Error('MiniMax 成功状态缺少文件 ID');
  const file = record(await call(context, v1Path(context.connection, '/v1/files/retrieve?file_id=' + encodeURIComponent(fileId))), 'MiniMax 文件接口无效');
  const fileBase = file.base_resp && typeof file.base_resp === 'object' ? file.base_resp as Json : {};
  if (typeof fileBase.status_code === 'number' && fileBase.status_code !== 0) throw new Error(text(fileBase.status_msg) || 'MiniMax 文件接口无效');
  const download = text(record(file.file ?? file, 'MiniMax 文件接口无效').download_url);
  if (!download) throw new Error('MiniMax 没有返回视频地址');
  return job(jobId, 'succeeded', { artifacts: [artifact(context.connection, download, 'video/mp4')] });
}

async function volcSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const content: Json[] = [{ type: 'text', text: input.prompt }];
  for (const [index, image] of input.inputs.entries()) {
    const role = input.referenceRoles?.[index] === 'reference' ? 'reference_image' : index === 0 ? 'first_frame' : 'last_frame';
    content.push({ type: 'image_url', image_url: { url: image.dataUrl }, role });
  }
  const duration=numberParam(input,'durationSeconds'),ratio=stringParam(input,'aspectRatio'),resolution=stringParam(input,'resolution'),seed=numberParam(input,'seed');
  const generateAudio=booleanParam(input,'generateAudio'),watermark=booleanParam(input,'watermark'),cameraFixed=booleanParam(input,'cameraFixed');
  const returnLastFrame=booleanParam(input,'returnLastFrame');
  const body = record(await call(context, '/contents/generations/tasks', {
    model: input.model.model, content,
    ...(duration!==undefined?{duration}:{}),
    ...(ratio!==undefined?{ratio}:{}),
    ...(resolution!==undefined?{resolution}:{}),
    ...(seed!==undefined?{seed}:{}),
    ...(generateAudio!==undefined?{generate_audio:generateAudio}:{}),
    ...(watermark!==undefined?{watermark}:{}),
    ...(cameraFixed!==undefined?{camera_fixed:cameraFixed}:{}),
    ...(returnLastFrame!==undefined?{return_last_frame:returnLastFrame}:{}),
  }), '火山方舟接口返回无效对象');
  return job(text(body.id), 'queued');
}
async function volcPoll(context: AdapterContext, jobId: string): Promise<RemoteJob> {
  const body = record(await call(context, '/contents/generations/tasks/' + encodeURIComponent(jobId)), '火山方舟查询返回无效对象');
  const rawStatus = text(body.status).toLowerCase();
  const status = videoStatus(rawStatus || 'running');
  const content = body.content && typeof body.content === 'object' ? body.content as Json : {};
  const url = text(content.video_url);
  if (status === 'succeeded' && !url) throw new Error('火山方舟成功状态缺少视频地址');
  const error = body.error && typeof body.error === 'object'
    ? text((body.error as Json).message) || text((body.error as Json).code)
    : rawStatus === 'expired' ? '火山方舟任务已过期' : '';
  const artifacts = url ? [artifact(context.connection, url, 'video/mp4')] : [];
  const lastFrame = text(content.last_frame_url);
  if (status === 'succeeded' && lastFrame) {
    artifacts.push({ ...artifact(context.connection, lastFrame, 'image/jpeg'), role: 'last_frame', name: '视频尾帧.jpg' });
  }
  return job(text(body.id) || jobId, status, { ...(artifacts.length ? { artifacts } : {}), ...(error ? { error } : {}) });
}

async function dashscopeSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const image = firstImage(input);
  const duration = numberParam(input, 'durationSeconds');
  const negativePrompt = stringParam(input, 'negativePrompt');
  const seed = numberParam(input, 'seed');
  const ratio = stringParam(input, 'aspectRatio');
  const resolution = stringParam(input, 'resolution');
  const promptExtend = booleanParam(input, 'promptExtend');
  const watermark = booleanParam(input, 'watermark');
  const generateAudio = booleanParam(input, 'generateAudio');
  const model = input.model.model;
  const outputFlags: Json = {
    ...(resolution ? { resolution } : {}),
    ...(watermark !== undefined ? { watermark } : {}),
    ...(generateAudio !== undefined ? { audio: generateAudio } : {}),
  };
  const commonFlags: Json = {
    ...outputFlags,
    ...(seed !== undefined ? { seed } : {}),
    ...(promptExtend !== undefined ? { prompt_extend: promptExtend } : {}),
  };
  let path = '/services/aigc/video-generation/video-synthesis';
  let payload: Json;
  if (isDashScopeHappyWan(model)) {
    const returnLastFrame = booleanParam(input, 'returnLastFrame');
    const media = input.inputs.map(({ dataUrl, role }, index) => {
      const type = input.referenceRoles?.[index] ?? role ?? 'first_frame';
      return { type: type === 'reference' ? 'reference_image' : type, url: dataUrl };
    });
    payload = {
      model,
      input: {
        prompt: input.prompt,
        ...(media.length ? { media } : {}),
      },
      parameters: {
        reference_task_type: media[0]?.type === 'reference_image' ? 'reference' : 'auto',
        ...(duration !== undefined ? { duration } : {}),
        ...(ratio ? { ratio } : {}),
        ...(returnLastFrame !== undefined ? { return_last_frame: returnLastFrame } : {}),
        ...outputFlags,
      },
    };
  } else if (isDashScopeKf2v(model)) {
    path = '/services/aigc/image2video/video-synthesis';
    payload = {
      model,
      input: {
        prompt: input.prompt,
        first_frame_url: image!.dataUrl,
        last_frame_url: input.inputs[1]!.dataUrl,
        ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
      },
      parameters: { ...(duration !== undefined ? { duration } : {}), ...commonFlags },
    };
  } else if (isDashScopeWan27I2v(model)) {
    const media: Json[] = [{ type: 'first_frame', url: image!.dataUrl }];
    if (input.operation === 'first-last-frame-video') media.push({ type: 'last_frame', url: input.inputs[1]!.dataUrl });
    payload = {
      model,
      input: { prompt: input.prompt, media, ...(negativePrompt ? { negative_prompt: negativePrompt } : {}) },
      parameters: { ...(duration !== undefined ? { duration } : {}), ...commonFlags },
    };
  } else if (isDashScopeWan27T2v(model)) {
    payload = {
      model,
      input: { prompt: input.prompt, ...(negativePrompt ? { negative_prompt: negativePrompt } : {}) },
      parameters: { ...(duration !== undefined ? { duration } : {}), ...(ratio ? { ratio } : {}), ...commonFlags },
    };
  } else {
    payload = {
      model,
      input: { prompt: input.prompt, ...(image ? { img_url: image.dataUrl } : {}), ...(negativePrompt ? { negative_prompt: negativePrompt } : {}) },
      parameters: { ...(duration !== undefined ? { duration } : {}), ...(numberParam(input, 'width') !== undefined ? { size: numberParam(input, 'width') + '*' + numberParam(input, 'height') } : {}), ...commonFlags },
    };
  }
  const body = record(await call(context, path, payload, { extraHeaders: { 'X-DashScope-Async': 'enable' } }), '百炼接口返回无效对象');
  const output = record(body.output, '百炼接口没有返回任务');
  return job(text(output.task_id), videoStatus(text(output.task_status) || 'pending'));
}
function dashscopeVideoUsage(value: unknown): RemoteJob['usage'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const raw = value as Json;
  const usage: Json = {};
  for (const key of ['video_count', 'duration', 'input_video_duration', 'output_video_duration', 'fps', 'SR', 'inputTokens', 'outputTokens', 'cost']) {
    const n = raw[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) usage[key] = n;
  }
  if (raw.dynamic_range === 'sdr' || raw.dynamic_range === 'hdr') usage.dynamic_range = raw.dynamic_range;
  if (/^[1-9]\d{0,5}:[1-9]\d{0,5}$/.test(text(raw.ratio))) usage.ratio = raw.ratio;
  if (/^[A-Z]{3}$/.test(text(raw.currency))) usage.currency = raw.currency;
  return Object.keys(usage).length ? usage : undefined;
}
async function dashscopePoll(context: AdapterContext, jobId: string): Promise<RemoteJob> {
  const body = record(await call(context, '/tasks/' + encodeURIComponent(jobId)), '百炼查询返回无效对象');
  const output = record(body.output ?? body, '百炼任务无效');
  const rawStatus = text(output.task_status).toLowerCase();
  if (rawStatus === 'unknown') {
    return job(text(output.task_id) || jobId, 'failed', { error: text(output.message) || text(output.code) || '百炼任务不存在或已过期' });
  }
  const status = videoStatus(rawStatus || 'running');
  const url = text(output.video_url);
  if (status === 'succeeded' && !url) throw new Error('百炼成功状态缺少视频地址');
  const artifacts = url ? [artifact(context.connection, url, 'video/mp4')] : [];
  const lastFrame = text(output.last_frame_url);
  if (status === 'succeeded' && lastFrame) {
    artifacts.push({ ...artifact(context.connection, lastFrame, 'image/jpeg'), role: 'last_frame', name: '视频尾帧.jpg' });
  }
  const usage = dashscopeVideoUsage(body.usage);
  const error = text(output.message) || text(output.code);
  return job(text(output.task_id) || jobId, status, { ...(artifacts.length ? { artifacts } : {}), ...(usage ? { usage } : {}), ...(error ? { error } : {}) });
}

async function geminiOmniSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  const aspectRatio = stringParam(input, 'aspectRatio');
  const resolution = stringParam(input, 'resolution');
  const duration = numberParam(input, 'durationSeconds');
  const responseFormat: Json = {
    type: 'video',
    ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    ...(resolution ? { resolution } : {}),
    ...(duration !== undefined ? { duration: `${duration}s` } : {}),
  };
  const parts: Json[] = input.inputs.map(item => {
    const parsed = dataImage(item.dataUrl);
    return { type: 'image', data: parsed.base64, mime_type: parsed.mime };
  });
  const body = record(await call(context, '/interactions', {
    model: input.model.model,
    input: parts.length ? [...parts, { type: 'text', text: input.prompt }] : input.prompt,
    ...(Object.keys(responseFormat).length > 1 ? { response_format: responseFormat } : {}),
  }), 'Gemini Omni 返回无效对象');
  return geminiOmniResult(context, body, input.clientRequestId);
}
function geminiOmniResult(context: AdapterContext, body: Json, fallbackId: string): RemoteJob {
  const id = text(body.id);
  const status = text(body.status);
  if (status === 'in_progress') return job(id, 'running');
  if (status === 'cancelled') return job(id || fallbackId, 'cancelled');
  if (['failed', 'incomplete', 'requires_action', 'requires_continuation'].includes(status)) {
    const diagnostic = Array.isArray(body.errors) ? body.errors.find(item => item && typeof item === 'object' && text(item.message)) : undefined;
    return job(id || fallbackId, 'failed', { error: text(diagnostic?.message) || `Gemini Omni 生成未完成（${status}）` });
  }
  if (status && status !== 'completed') throw new Error('Gemini Omni 返回了无法识别的任务状态');
  const steps = Array.isArray(body.steps) ? body.steps : [];
  const artifacts: MediaArtifact[] = [];
  for (const step of steps) {
    const stepObj = record(step, 'Gemini Omni 步骤无效');
    if (stepObj.type !== 'model_output') continue;
    const content = Array.isArray(stepObj.content) ? stepObj.content : [];
    for (const part of content) {
      const partObj = record(part, 'Gemini Omni 分片无效');
      if (partObj.type !== 'video') continue;
      const mimeType = text(partObj.mime_type) || 'video/mp4';
      if (!mimeType.startsWith('video/')) continue;
      if (typeof partObj.data === 'string' && partObj.data) artifacts.push({ base64: partObj.data, mimeType });
      else if (typeof partObj.uri === 'string' && partObj.uri) artifacts.push(artifact(context.connection, partObj.uri, mimeType));
    }
  }
  if (!artifacts.length) throw new Error('Gemini Omni 没有返回视频');
  return job(id || fallbackId, 'succeeded', { artifacts });
}
async function geminiVideoSubmit(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  if (isGeminiOmniVideo(input.model.model)) return geminiOmniSubmit(context, input);
  const image = firstImage(input);
  const last = input.operation === 'first-last-frame-video' ? dataImage(input.inputs[1]!.dataUrl) : undefined;
  const duration = numberParam(input, 'durationSeconds');
  const aspectRatio = stringParam(input, 'aspectRatio');
  const resolution = stringParam(input, 'resolution');
  const negativePrompt = stringParam(input, 'negativePrompt');
  const seed = numberParam(input, 'seed');
  const personGeneration = stringParam(input, 'personGeneration');
  const body = record(await call(context, '/models/' + encodeURIComponent(input.model.model) + ':predictLongRunning', {
    instances: [{
      prompt: input.prompt,
      ...(image ? { image: { bytesBase64Encoded: image.base64, mimeType: image.mime } } : {}),
      ...(last ? { lastFrame: { bytesBase64Encoded: last.base64, mimeType: last.mime } } : {}),
    }],
    parameters: {
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(duration ? { durationSeconds: duration } : {}),
      ...(resolution ? { resolution } : {}),
      ...(negativePrompt ? { negativePrompt } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(personGeneration ? { personGeneration } : {}),
    },
  }), 'Gemini Veo 返回无效对象');
  const name = text(body.name);
  return body.done === true ? geminiVeoResult(context, body, name) : job(name, 'queued');
}
async function geminiVideoPoll(context: AdapterContext, jobId: string): Promise<RemoteJob> {
  if (/^v1_[\w-]+$/.test(jobId)) {
    const body = record(await call(context, '/interactions/' + encodeURIComponent(jobId)), 'Gemini Omni 查询返回无效对象');
    return geminiOmniResult(context, body, jobId);
  }
  const body = record(await call(context, '/' + jobId.replace(/^\/+/, '')), 'Gemini Veo 查询返回无效对象');
  return geminiVeoResult(context, body, jobId);
}
function geminiVeoResult(context: AdapterContext, body: Json, jobId: string): RemoteJob {
  if (body.done !== true) return job(text(body.name) || jobId, 'running');
  if (body.error && typeof body.error === 'object') return job(jobId, 'failed', { error: text((body.error as Json).message) || 'Gemini Veo 生成失败' });
  const response = body.response && typeof body.response === 'object' ? body.response as Json : {};
  const generated = response.generateVideoResponse && typeof response.generateVideoResponse === 'object' ? response.generateVideoResponse as Json : response;
  const samples = Array.isArray(generated.generatedSamples) ? generated.generatedSamples : Array.isArray(generated.videos) ? generated.videos : [];
  const artifacts = samples.flatMap(item => {
    const sample = record(item, 'Gemini 视频产物无效');
    const video = sample.video && typeof sample.video === 'object' ? sample.video as Json : undefined;
    const uri = video ? text(video.uri) : text(sample.uri);
    const mimeType = text(video?.mimeType ?? sample.mimeType) || 'video/mp4';
    if (!mimeType.startsWith('video/')) return [];
    if (uri) return [artifact(context.connection, uri, mimeType)];
    const base64 = video ? text(video.bytesBase64Encoded) : text(sample.bytesBase64Encoded);
    if (base64) return [{ base64, mimeType }];
    return [];
  });
  if (!artifacts.length) {
    const reasons = Array.isArray(generated.raiMediaFilteredReasons) ? generated.raiMediaFilteredReasons.map(text).filter(Boolean) : [];
    if (reasons.length || (typeof generated.raiMediaFilteredCount === 'number' && generated.raiMediaFilteredCount > 0)) {
      return job(text(body.name) || jobId, 'failed', { error: reasons.join('; ') || 'Gemini Veo 生成结果被安全筛选拦截' });
    }
    throw new Error('Gemini Veo 成功状态缺少视频地址');
  }
  return job(text(body.name) || jobId, 'succeeded', { artifacts });
}

function replicateJob(context:AdapterContext,value:unknown,expectedJobId?:string):RemoteJob{
  const data=record(value,'Replicate 返回无效任务'),status=videoStatus(text(data.status));
  const id=text(data.id);
  if(!id||id.length>500||id==='.'||id==='..')throw new Error('Replicate 返回无效任务 ID');
  if(expectedJobId!==undefined&&id!==expectedJobId)throw new Error('Replicate 回执任务 ID 与请求不一致');
  if(status==='succeeded'){
    // The model returns one URI. Continue accepting the legacy singleton array.
    const url=text(Array.isArray(data.output)&&data.output.length===1?data.output[0]:data.output);
    if(!url||url.length>16000||!/^https?:\/\//i.test(url)||!URL.canParse(url))throw new Error('Replicate 已完成任务缺少有效视频地址');
    const address=new URL(url);
    if(address.username||address.password)throw new Error('Replicate 返回不安全的视频地址');
    return job(id,status,{artifacts:[artifact(context.connection,url,'video/mp4')]});
  }
  const error=text(data.error).slice(0,1000);
  return job(id,status,error?{error}:{});
}
function replicatePredictionPath(jobId:string):string {
  if(!jobId||jobId.length>500||jobId==='.'||jobId==='..')throw new Error('Replicate 任务 ID 无效');
  return '/predictions/'+encodeURIComponent(jobId);
}
async function replicateUpload(context:AdapterContext,dataUrl:string,filename:string){
  const separator=dataUrl.indexOf(',');
  const form=new FormData();
  form.set('content',new Blob([Buffer.from(dataUrl.slice(separator+1),'base64')],{type:dataUrl.slice(5,separator).split(';')[0]}),filename);
  const response=await (context.fetch??fetch)(endpoint(context.connection,'/files'),{method:'POST',redirect:'error',headers:headers(context.connection,context.key),body:form,
    signal:AbortSignal.any([context.signal,AbortSignal.timeout(context.connection.requestTimeoutMs)])});
  const data=record(await readJson(response,'Replicate 文件上传',1),'Replicate 文件接口返回无效对象');
  const url=new URL(text(record(data.urls,'Replicate 文件接口未返回地址').get));
  if(url.protocol!=='https:'||url.username||url.password)throw new Error('Replicate 文件接口返回不安全的地址');
  return url.href;
}
async function replicateSubmit(context:AdapterContext,input:AdapterInput){
  let video:string,audio:string;
  try{
    video=await replicateUpload(context,input.inputs[0]!.dataUrl,'video.mp4');
    audio=await replicateUpload(context,input.inputs[1]!.dataUrl,'voice.wav');
    context.signal.throwIfAborted();
  }catch(error){throw Object.assign(error instanceof Error?error:new Error(String(error)),{submissionUncertain:false});}
  const syncMode=stringParam(input,'syncMode');
  const temperature=numberParam(input,'temperature');
  const activeSpeaker=booleanParam(input,'activeSpeaker');
  return replicateJob(context,await call(context,'/models/sync/lipsync-2/predictions',{input:{
    video,audio,
    ...(syncMode!==undefined?{sync_mode:syncMode}:{}),
    ...(temperature!==undefined?{temperature}:{}),
    ...(activeSpeaker!==undefined?{active_speaker:activeSpeaker}:{}),
  }},{label:'Replicate 预测提交'}));
}

export async function submitGeneration(context: AdapterContext, input: AdapterInput): Promise<RemoteJob> {
  validateMediaRequest({connection:context.connection,model:input.model},input);
  switch (context.connection.protocol) {
    case 'images': return generateImage(context, input);
    case 'gemini-image': return geminiImage(context, input);
    case 'volc-image': return volcImageSubmit(context, input);
    case 'dashscope-image': return dashscopeImageSubmit(context, input);
    case 'video-gateway': return submitVideo(context, input);
    case 'openai-videos': return openaiVideoSubmit(context, input);
    case 'kling-video': return klingSubmit(context, input);
    case 'minimax-video': return minimaxSubmit(context, input);
    case 'volc-video': return volcSubmit(context, input);
    case 'dashscope-video': return dashscopeSubmit(context, input);
    case 'gemini-video': return geminiVideoSubmit(context, input);
    case 'replicate-lipsync': return replicateSubmit(context,input);
    default: throw new Error('此协议不能发起素材生成');
  }
}
export async function pollGeneration(context: AdapterContext, protocol: ProviderConnection['protocol'], operation: MediaOperation, jobId: string | undefined, clientRequestId: string): Promise<RemoteJob | null> {
  if (protocol === 'video-gateway') return jobId ? getVideo(context, jobId) : lookupVideo(context, clientRequestId);
  if (!jobId) return null;
  switch (protocol) {
    case 'openai-videos': return openaiVideoPoll(context, jobId);
    case 'kling-video': return klingPoll(context, jobId);
    case 'minimax-video': return minimaxPoll(context, jobId);
    case 'volc-video': return volcPoll(context, jobId);
    case 'dashscope-video': return dashscopePoll(context, jobId);
    case 'gemini-video': return geminiVideoPoll(context, jobId);
    case 'replicate-lipsync': return replicateJob(context,await call(context,replicatePredictionPath(jobId),undefined,{label:'Replicate 预测查询'}),jobId);
    default: throw new Error(mediaOutput(operation)==='image' ? '图像协议不支持任务查询' : '此协议不支持任务查询');
  }
}
export async function cancelGeneration(context: AdapterContext, protocol: ProviderConnection['protocol'], jobId: string): Promise<RemoteJob> {
  if (protocol === 'video-gateway') return cancelVideo(context, jobId);
  if(protocol==='replicate-lipsync')return replicateJob(context,await call(context,replicatePredictionPath(jobId)+'/cancel',undefined,{method:'POST',label:'Replicate 预测取消'}),jobId);
  if (protocol === 'volc-video') {
    await call(context, '/contents/generations/tasks/' + encodeURIComponent(jobId), undefined, { method: 'DELETE', allowEmpty: true, label: '火山方舟取消' });
    return job(jobId, 'cancelled');
  }
  throw new Error('此协议不能确认远端取消，本地已停止等待');
}
export function artifactAuth(connection: ProviderConnection, key?: string): { origin: string; header: string; value: string } | undefined {
  if (connection.auth !== 'bearer' || !key) return undefined;
  const token = bearer(connection, key);
  return { origin: new URL(connection.baseUrl).origin, header: connection.protocol.startsWith('gemini-') ? 'x-goog-api-key' : 'Authorization', value: connection.protocol.startsWith('gemini-') ? token : 'Bearer ' + token };
}
