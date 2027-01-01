export interface ModelRoute { provider:string; model:string }
export type ProductionMode='unresolved'|'code_animation'|'model_video'|'hybrid';
export type ProductionOperation='code'|'image'|'video';
export interface HybridProductionGrant {
  id:string; projectId:string; shotIds:string[]; operations:('code'|'video')[]; confirmedAt:string;
}
/** Only a trusted host user-decision path may create or replace this policy. */
export interface ProductionPolicy {
  version:1; decisionId:string; mode:ProductionMode; allowGeneratedImages:boolean; allowImportedVideo:boolean;
  baseMode?:'code_animation'|'model_video';
  hybridGrants?:HybridProductionGrant[];
}
export interface AssetProvenance {
  origin:'user_import'|'model_generation'|'code_render'|'unknown'; usage:'reference_only'|'production';
  sourceProjectId?:string; sourceExportId?:string;
}
export interface ShotVisual { kind:'unresolved'|'code'|'model_video'|'imported_video'|'hybrid' }
export interface Asset {
  id:string; kind:'image'|'text'|'audio'|'video'; name:string; description:string;
  path?:string; originalPath?:string; text?:string; mime?:string; width?:number; height?:number;
  duration?:number; sampleRate?:number; channels?:number;
  fps?:{num:number;den:number}; frameCount?:number; hasAudio?:boolean; sha256?:string; sourceSha256?:string;
  generation?:{taskId:string;connectionId?:string;model:string;operation:string;prompt:string;inputHashes?:{assetId:string;sha256:string}[]};
  provenance?:AssetProvenance;
}
export interface ShotParams {
  text:string; subtitle:string; background:string; foreground:string; accent:string;
  imageX:number; imageY:number; imageScale:number; imageFit:'cover'|'contain';
  fontSize:number; motion:'fade'|'slide'|'zoom'|'none';
  [key:string]:string|number|boolean;
}
export interface Shot {
  id:string; title:string; intent:string; composition:string; action:string;
  durationFrames:number; assetIds:string[]; referenceIds:string[];
  transition:'cut'|'fade'; params:ShotParams; sourcePath:string;
  narration?:string;
  visual?:ShotVisual;
}
export interface GraphLayout {
  positions:Record<string,[number,number]>;
  groups:{id:string;title:string;bounds:[number,number,number,number]}[];
}
export interface VideoTarget { width:number; height:number; fps:{num:number;den:number}; audioMode:'none'|'mixed'; quality?:'standard'|'high'|'small' }
export interface SubtitleCue {
  id:string; startSeconds:number; endSeconds:number; text:string; speaker?:string; shotId?:string;
}
export interface AudioMixSettings {
  autoDucking?:boolean;
  /** Include retained video sound in the music ducking bus when autoDucking is enabled. */
  duckVideoAudio?:boolean;
  duckingDb?:number;
  targetLufs?:number;
  voiceReverb?:'none'|'room'|'hall'|'phone';
}
export interface AudioClip {
  id:string;assetId:string;role:'voice'|'music'|'sfx';shotId?:string;
  startSeconds:number;trimStart:number;trimEnd?:number;volume:number;fadeIn:number;fadeOut:number;loop?:boolean;
}
/** One deterministic source-video layer per shot; time values are source seconds. */
export interface VideoClip {
  id:string; shotId:string; assetId:string; trimStart:number; trimEnd?:number;
  speed:number; fit:'cover'|'contain'; audio:'mute'|'keep'|'extract';
}
export type SpeechResponseFormat = 'wav'|'mp3'|'opus'|'aac'|'flac';
export interface TtsSettings {endpoint:string;model:string;voice:string;apiKey?:string;speed:number;enabled:boolean;requestTimeoutMs?:number;protocol?:'speech'|'mimo-speech';instructions?:string;responseFormat?:SpeechResponseFormat}
export interface SpeechModelSummary {
  connectionId:string;connectionName:string;modelId:string;modelName:string;model:string;
  protocol:import('../models/contracts.ts').ModelProtocol;voice?:string;instructions?:string;ready:boolean;message?:string;
}
export interface VideoStyle {
  id:string;name:string;description:string;prompt:string;
  sourceFormat:'markdown'|'json'|'zip'|'folder'|'custom';sourceName:string;
  createdAt:string;updatedAt:string;
}
export interface ExportResult {
  id:string; path:string; url?:string; createdAt:string; revision:number;
  width:number; height:number; frameCount:number; duration:number; qa?:Record<string,unknown>; localQuality?:import('../workflows/local-quality.ts').LocalQualityReport;
}
export interface VideoProject {
  schemaVersion:1|2|3; id:string; title:string; topic:string; targetDuration:number;
  createdAt:string; updatedAt:string; revision:number; target:VideoTarget;
  assets:Asset[]; shots:Shot[]; shotOrder:string[]; graph:GraphLayout;
  outputs:ExportResult[]; extensions:Record<string,unknown>;
  sessionIds?:string[];audioClips?:AudioClip[];videoClips?:VideoClip[];videoStyle?:VideoStyle;
  audioMix?:AudioMixSettings;
  productionPolicy?:ProductionPolicy;
  subtitles?:SubtitleCue[];
}
export interface SpecShot extends Shot { startFrame:number; endFrame:number; assets:Asset[]; videoClip?:VideoClip }
export interface VideoSpec {
  projectId:string; title:string; topic:string; target:VideoTarget;
  durationFrames:number; durationSeconds:number; shots:SpecShot[];
  productionPolicy?:ProductionPolicy;
  subtitles?:SubtitleCue[];
}
export interface SceneSource { html:string; css:string; js:string; shotPatch?:Partial<Shot> }
export interface TimelineExchangeRecord {
  folder:string;
  formats:('otio'|'fcpxml'|'edl')[];
  notes:string[];
}
export interface TaskState {
  id:string; kind:'storyboard'|'scenes'|'modify'|'preview'|'export'|'audio'|'timeline';
  status:'running'|'complete'|'failed'|'cancelled'|'interrupted'; progress:number; message:string;
  startedAt:string; finishedAt?:string; error?:string; shotId?:string; failedShotIds?:string[]; logPath?:string;
  revision?:number; retryOf?:string; failure?:import('./task-diagnostic.ts').TaskFailureDiagnostic;
  timelineExchange?:TimelineExchangeRecord;
}
export interface TaskRecord extends TaskState { retryable:boolean }
export interface ProjectHistory {
  canUndo:boolean;canRedo:boolean;cursor:number;
  entries:{id:string;label:string;createdAt:string;revision:number}[];
}
export interface ProjectLocation {
  id:string;path:string;title:string;createdAt?:string;updatedAt?:string;
  archived?:boolean;archivedAt?:string;
}
/** Host-local conversation routing, independent of portable film content revisions. */
export interface SessionBinding {
  currentProjectId?:string;relatedProjectIds:string[];updatedAt:string;
}
export type SessionBindings=Record<string,SessionBinding>;
export interface EnvironmentSettings { browserPath:string; ffmpegPath:string; ffprobePath:string; blenderPath?:string; maxVideoBytes?:number }
export interface EnvironmentInfo extends EnvironmentSettings { browserAvailable:boolean; ffmpegAvailable:boolean; ffprobeAvailable:boolean; blenderAvailable?:boolean; platform?:string; localSpeechAvailable?:boolean }
export interface ProviderGroup { id:string; name:string; models:{id:string;name:string;inputModalities?:string[]}[]; error?:string }
export interface StudioSnapshot {
  project:VideoProject|null; root:string|null; task:TaskState|null;
  previewUrl:string|null; previewRevision:number|null; assetBaseUrl?:string|null; providers:ProviderGroup[];
  /** Revision of the published preview bytes, which may remain valid across newer spatial-only saves. */
  previewContentRevision?:number|null;
  environment:EnvironmentInfo; recent:{path:string;title:string;id:string}[];
  sessionId?:string;focus?:{shotId?:string;frame?:number;nodeId?:string};audioUrl?:string|null;tts?:TtsSettings;ttsConfigured?:boolean;speechModel?:SpeechModelSummary;
  projects?:ProjectLocation[];history?:ProjectHistory;
  bindings?:SessionBindings;relatedSessionIds?:string[];currentSessionIds?:string[];
  routing?:{callerSessionId?:string;ownerSessionId?:string;routingSource:string};
  styles?:VideoStyle[];
  activeAgents?:import('./canvas-types.ts').CanvasAgentPresence[];
}
export type RpcResult<T=unknown>={ok:true;value:T}|{ok:false;error:{code:string;message:string}};
export interface ClientRpc { call(channel:string,endpoint:string,payload:unknown,signal?:AbortSignal):Promise<RpcResult> }
export interface StudioApi { call<T=unknown>(endpoint:string,payload?:unknown):Promise<T> }

/** Keep third-party graph formats behind this interface. */
export interface GraphEditorAdapter {
  setProject(project:VideoProject,assetUrl:(asset:Asset)=>string):void;
  resize():void; dispose():void;
}
export interface SceneGenerator {
  storyboard(project:VideoProject,route:ModelRoute,signal:AbortSignal):Promise<Shot[]>;
  scene(project:VideoProject,shot:Shot,route:ModelRoute,signal:AbortSignal,current?:SceneSource,instruction?:string):Promise<SceneSource>;
}
export interface FrameRenderer {
  ready():Promise<void>;
  renderFrame(input:{frame:number;fps:{num:number;den:number}}):Promise<{frame:number;sceneId:string;declaredTexts:string[]}>;
}
export interface Exporter {
  export(root:string,project:VideoProject,settings:EnvironmentSettings,signal:AbortSignal,onProgress:(progress:number,message:string)=>void):Promise<ExportResult>;
}
