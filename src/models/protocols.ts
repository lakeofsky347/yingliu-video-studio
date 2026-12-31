import type { ModelProtocol, ModelRole, Modality } from './contracts.ts';
import { MODEL_PROTOCOLS } from './contracts.ts';

export type MediaKind = 'text' | 'image' | 'video' | 'speech';

export interface ProtocolInfo {
  id: ModelProtocol;
  kind: MediaKind;
  label: string;
  vendor: string;
  summary: string;
  baseUrl: string;
  modelDiscovery?: 'openai' | 'gemini' | 'volc' | 'dashscope';
}

/** Official request shapes live in the adapters. This catalog is the management list. */
export const PROTOCOL_CATALOG: readonly ProtocolInfo[] = [
  {id:'chat-completions', kind:'text', label:'Chat Completions', vendor:'OpenAI 兼容', summary:'文本与视觉理解。沿用 OpenAI Chat Completions JSON / SSE。', baseUrl:'https://api.openai.com/v1', modelDiscovery:'openai'},
  {id:'images', kind:'image', label:'OpenAI Images', vendor:'OpenAI 兼容', summary:'文生图与多图融合（gpt-image-1* 走 POST /images/edits）。POST /images/generations，返回 url 或 b64_json。', baseUrl:'https://api.openai.com/v1', modelDiscovery:'openai'},
  {id:'gemini-image', kind:'image', label:'Gemini 图像', vendor:'Google', summary:'文生图与多图融合。POST /models/{model}:generateContent，responseModalities 含 IMAGE，支持 imageConfig。', baseUrl:'https://generativelanguage.googleapis.com/v1beta', modelDiscovery:'gemini'},
  {id:'volc-image', kind:'image', label:'火山方舟 Seedream', vendor:'火山引擎', summary:'文生图与多图融合。POST /images/generations，Base URL 含 /api/v3。', baseUrl:'https://ark.cn-beijing.volces.com/api/v3', modelDiscovery:'volc'},
  {id:'dashscope-image', kind:'image', label:'百炼万相 / 千问图像', vendor:'阿里云', summary:'文生图与多图融合。POST /services/aigc/multimodal-generation/generation，支持工作空间域名。', baseUrl:'https://dashscope.aliyuncs.com/api/v1', modelDiscovery:'dashscope'},
  {id:'video-gateway', kind:'video', label:'映流媒体网关 v1', vendor:'映流', summary:'插件既有视频任务协议：POST /v1/media/jobs。', baseUrl:''},
  {id:'openai-videos', kind:'video', label:'OpenAI Videos', vendor:'OpenAI', summary:'文生视频 / 参考图生视频。POST /videos，完成后从 /videos/{id}/content 下载。', baseUrl:'https://api.openai.com/v1', modelDiscovery:'openai'},
  {id:'kling-video', kind:'video', label:'可灵 Kling', vendor:'快手可灵', summary:'POST /v1/videos/text2video、image2video 或 omni-video。密钥填 Bearer Token，或 accessKey:secretKey。', baseUrl:'https://api.klingai.com'},
  {id:'minimax-video', kind:'video', label:'MiniMax 视频', vendor:'MiniMax', summary:'POST /v1/video_generation，再用 /v1/query/video_generation 查询。支持首尾帧与 S2V-01 主体参考。', baseUrl:'https://api.minimaxi.com'},
  {id:'volc-video', kind:'video', label:'火山方舟 Seedance', vendor:'火山引擎', summary:'POST /contents/generations/tasks。Base URL 含 /api/v3。', baseUrl:'https://ark.cn-beijing.volces.com/api/v3', modelDiscovery:'volc'},
  {id:'dashscope-video', kind:'video', label:'百炼万相', vendor:'阿里云', summary:'异步 video-synthesis。HappyWan 需用工作空间域名 https://{WorkspaceId}.{region}.maas.aliyuncs.com/api/v1。', baseUrl:'https://dashscope.aliyuncs.com/api/v1', modelDiscovery:'dashscope'},
  {id:'gemini-video', kind:'video', label:'Gemini 视频（Veo / Omni）', vendor:'Google', summary:'Veo 使用 :predictLongRunning；Gemini Omni Flash 使用 /interactions（文生、图生、首尾帧）。', baseUrl:'https://generativelanguage.googleapis.com/v1beta', modelDiscovery:'gemini'},
  {id:'replicate-lipsync',kind:'video',label:'Replicate 口型同步',vendor:'Replicate',summary:'视频与配音口型同步。模型 ID 使用 sync/lipsync-2。',baseUrl:'https://api.replicate.com/v1'},
  {id:'speech', kind:'speech', label:'OpenAI Speech', vendor:'OpenAI 兼容', summary:'配音。POST /audio/speech。', baseUrl:'https://api.openai.com/v1', modelDiscovery:'openai'},
  {id:'mimo-speech', kind:'speech', label:'小米 MiMo 语音', vendor:'小米', summary:'配音 / 音色设计 / 音色克隆。POST /chat/completions + audio。', baseUrl:'https://api.xiaomimimo.com/v1', modelDiscovery:'openai'},
];

const byId = new Map(PROTOCOL_CATALOG.map(item => [item.id, item]));

export function protocolInfo(id: ModelProtocol): ProtocolInfo {
  const info = byId.get(id);
  if (!info) throw new Error('未知模型协议');
  return info;
}
export function protocolKind(id: ModelProtocol): MediaKind { return protocolInfo(id).kind; }
export function protocolsOf(kind: MediaKind): ProtocolInfo[] { return PROTOCOL_CATALOG.filter(item => item.kind === kind); }
export function roleKind(role: ModelRole): MediaKind {
  if (role === 'image') return 'image';
  if (role === 'video') return 'video';
  if (role === 'speech') return 'speech';
  return 'text';
}
export function protocolMatchesRole(protocol: ModelProtocol, role: ModelRole): boolean { return protocolKind(protocol) === roleKind(role); }
export function protocolOutput(protocol: ModelProtocol): Modality {
  const kind = protocolKind(protocol);
  return kind === 'image' ? 'image' : kind === 'video' ? 'video' : kind === 'speech' ? 'audio' : 'text';
}
export function catalogCoversProtocols(): boolean {
  const ids = PROTOCOL_CATALOG.map(item => item.id).sort();
  return ids.length === MODEL_PROTOCOLS.length && ids.every((id, index) => id === [...MODEL_PROTOCOLS].sort()[index]);
}
