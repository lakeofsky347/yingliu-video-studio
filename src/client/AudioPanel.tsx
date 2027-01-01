import {t, useLocale, systemMessage} from './i18n.ts';
import {defaultTtsSettings,ttsCapability} from '../shared/tts-capability.ts';
import { useEffect, useId, useState, type ReactNode } from 'react';
import type { Asset, AudioClip, AudioMixSettings, Shot, StudioSnapshot, TtsSettings, VideoProject } from '../shared/types.ts';
import type { StudioController } from './controller.ts';
import {LocalSfxPanel} from './LocalSfxPanel.tsx';
import {NumberField} from './NumberField.tsx';
function Field({label,children}:{label:string;children:ReactNode}){
  useLocale();return <label className="vs-field"><span>{label}</span>{children}</label>;}
function numeric(value:string):number{return Number(value)||0;}

// A null patch removes the clip. Retained video audio is independent of this list.
export function editAudioClip(project:VideoProject,id:string,patch:Partial<AudioClip>|null,updatedAt:string):VideoProject {
  const clips=project.audioClips??[];
  const audioClips=patch===null?clips.filter(c=>c.id!==id):clips.map(c=>c.id===id?{...c,...patch}:c);
  return {...project,audioClips,revision:project.revision+1,updatedAt};
}

export function AudioPanel({project,snapshot,controller,assetUrl,selectedShot,busy}:{project:VideoProject;snapshot:StudioSnapshot;controller:StudioController;assetUrl:(asset:Asset)=>string;selectedShot?:Shot;busy:boolean}){
  useLocale();
  const duckingHelpId=useId();
  const assets=project.assets.filter(a=>a.kind==='audio'),clips=project.audioClips||[];
  const [assetId,setAssetId]=useState(''),[role,setRole]=useState<AudioClip['role']>('voice'),[shotId,setShotId]=useState(selectedShot?.id||''),[settingsOpen,setSettingsOpen]=useState(false);
  useEffect(()=>{if(selectedShot)setShotId(selectedShot.id);},[selectedShot?.id]);
  useEffect(()=>{if(!assets.some(a=>a.id===assetId))setAssetId(assets[0]?.id||'');},[assets.map(a=>a.id).join(','),assetId]);
  function patch(id:string,value:Partial<AudioClip>|null){controller.edit(editAudioClip(project,id,value,new Date().toISOString()));}
  function editMix(patch:Partial<AudioMixSettings>){controller.edit({...project,audioMix:{...project.audioMix,...patch},revision:project.revision+1,updatedAt:new Date().toISOString()});}
  function add(){if(!assetId)return;const clip:AudioClip={id:`audio-${crypto.randomUUID()}`,assetId,role,startSeconds:0,trimStart:0,volume:role==='music'?.25:1,fadeIn:role==='music'?.5:0,fadeOut:role==='music'?.5:0,...(shotId?{shotId}:{}),...(role==='music'?{loop:true}:{})};void controller.audio({operation:'add',...clip,fitDuration:project.extensions.lockDuration!==true});}
  const tts=snapshot.tts,capability=ttsCapability(tts,snapshot.environment),speechModel=snapshot.speechModel;
  const speechReady=speechModel?speechModel.ready:!!tts?.enabled&&capability.available;
  return <div className="vs-audio-panel">
    <div className="vs-audio-heading"><div><h3>{t("配音、音乐与音效")}</h3><p>{t("导入音频后绑定镜头；全片音乐可循环。刷新预览会生成与成片相同的混音。")}</p></div><button onClick={()=>setSettingsOpen(!settingsOpen)}>{t("配音模型设置")}</button></div>
    {settingsOpen&&<TtsConfig snapshot={snapshot} controller={controller} busy={busy}/>}
    <LocalSfxPanel key={project.id} controller={controller} busy={busy}/>
    <div className="vs-audio-add"><Field label={t("音频资产")}><select aria-label={t("音频资产")} value={assetId} onChange={e=>setAssetId(e.target.value)}><option value="">{t("选择音频")}</option>{assets.map(a=><option key={a.id} value={a.id}>{a.name} · {(a.duration||0).toFixed(1)}s</option>)}</select></Field><Field label={t("用途")}><select aria-label={t("音频用途")} value={role} onChange={e=>{const next=e.target.value as AudioClip['role'];setRole(next);if(next==='music')setShotId('');}}><option value="voice">{t("配音")}</option><option value="music">{t("背景音乐")}</option><option value="sfx">{t("音效")}</option></select></Field><Field label={t("绑定范围")}><select aria-label={t("音频绑定范围")} value={shotId} onChange={e=>setShotId(e.target.value)}><option value="">{t("整部影片")}</option>{project.shots.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></Field><button disabled={busy||!assetId} onClick={add}>{t("添加声音片段")}</button></div>
    {assets.length===0&&<p className="vs-audio-empty">{t("先在资产库导入 WAV、MP3、M4A、AAC、FLAC 或 OGG；也可以填写镜头旁白并生成配音。")}</p>}
    <label className="vs-audio-duration-lock"><input type="checkbox" checked={project.extensions.lockDuration===true} onChange={e=>controller.edit({...project,extensions:{...project.extensions,lockDuration:e.target.checked},revision:project.revision+1,updatedAt:new Date().toISOString()})}/>{t("锁定镜头时长")}<small>{t("解除锁定时，较长旁白可自动延长对应镜头。")}</small></label>
    <div className="vs-audio-narration"><Field label={selectedShot?t("「{title}」旁白", {title: selectedShot.title}):t("镜头旁白")}><textarea aria-label={t("镜头旁白")} rows={2} value={selectedShot?.narration||''} disabled={!selectedShot||busy} placeholder={t("选中镜头后填写配音文案…")} onChange={e=>{if(selectedShot)controller.edit({...project,shots:project.shots.map(s=>s.id===selectedShot.id?{...s,narration:e.target.value}:s),revision:project.revision+1,updatedAt:new Date().toISOString()});}}/></Field><button disabled={busy||!selectedShot?.narration?.trim()||!speechReady} onClick={()=>selectedShot&&void controller.action('audio',{operation:'synthesize',shotId:selectedShot.id,text:selectedShot.narration,fitDuration:project.extensions.lockDuration!==true,replaceVoice:true})}>{t("生成镜头配音")}</button>{speechModel?<small>{t("当前使用模型中心配音：{value}",{value:`${speechModel.connectionName} · ${speechModel.modelName}`})}{speechModel.message?` · ${systemMessage(speechModel.message)}`:''}</small>:!capability.available?<small>{systemMessage(capability.message)}</small>:!tts?.enabled&&<small>{t("在配音模型设置中启用配音服务。")}</small>}</div>
    <div className="vs-audio-clips">{clips.map(c=>{const asset=assets.find(a=>a.id===c.assetId),shot=project.shots.find(s=>s.id===c.shotId);return <article className="vs-audio-clip" key={c.id}>
      <div className="vs-audio-clip-heading"><span className="vs-audio-role">{({voice:t("配音"),music:t("音乐"),sfx:t("音效")})[c.role]}</span><strong>{asset?.name||t("音频素材已移除")}</strong><span>{shot?shot.title:t("全片")}</span><button aria-label={t("删除声音片段 {value}", {value: asset?.name||c.id})} onClick={()=>patch(c.id,null)}>{t("删除")}</button></div>
      {asset&&assetUrl(asset)&&<audio controls preload="metadata" src={assetUrl(asset)}/>}
      <div className="vs-audio-fields"><Field label={t("片段起点（秒）")}><input aria-label={t("片段起点 {id}", {id: c.id})} type="number" min="0" step="0.05" value={c.startSeconds} onChange={e=>patch(c.id,{startSeconds:Math.max(0,numeric(e.target.value))})}/></Field><Field label={t("裁入（秒）")}><input aria-label={t("裁入 {id}", {id: c.id})} type="number" min="0" step="0.05" value={c.trimStart} onChange={e=>patch(c.id,{trimStart:Math.max(0,numeric(e.target.value))})}/></Field><Field label={t("裁出（源文件秒）")}><input aria-label={t("裁出 {id}", {id: c.id})} type="number" min="0" step="0.05" placeholder={String(asset?.duration||t("直到结尾"))} value={c.trimEnd??''} onChange={e=>patch(c.id,{trimEnd:e.target.value===''?undefined:Math.max(0,numeric(e.target.value))})}/></Field><Field label={t("音量")}><input aria-label={t("音量 {id}", {id: c.id})} type="number" min="0" max="4" step="0.05" value={c.volume} onChange={e=>patch(c.id,{volume:Math.max(0,numeric(e.target.value))})}/></Field><Field label={t("淡入（秒）")}><input aria-label={t("淡入 {id}", {id: c.id})} type="number" min="0" step="0.05" value={c.fadeIn} onChange={e=>patch(c.id,{fadeIn:Math.max(0,numeric(e.target.value))})}/></Field><Field label={t("淡出（秒）")}><input aria-label={t("淡出 {id}", {id: c.id})} type="number" min="0" step="0.05" value={c.fadeOut} onChange={e=>patch(c.id,{fadeOut:Math.max(0,numeric(e.target.value))})}/></Field></div>
      <div className="vs-audio-clip-foot"><label><input type="checkbox" checked={!!c.loop} onChange={e=>patch(c.id,{loop:e.target.checked})}/>{t("循环播放到绑定范围结束")}</label><small>{c.shotId?t("片段起点相对镜头首帧"):t("片段起点相对全片首帧")} {t(" · 裁出留空使用源文件结尾")}</small></div>
    </article>;})}</div>
    <label className="vs-audio-enabled"><input type="checkbox" checked={project.target.audioMode==='mixed'} onChange={e=>controller.edit({...project,target:{...project.target,audioMode:e.target.checked?'mixed':'none'},revision:project.revision+1,updatedAt:new Date().toISOString()})}/>{t("预览和导出包含声音")}</label>
    <details className="vs-media-advanced" data-audio-master><summary>{t("总混音设置")}</summary>
      <label className="vs-audio-enabled"><input type="checkbox" aria-describedby={duckingHelpId} disabled={busy} checked={project.audioMix?.autoDucking===true} onChange={event=>editMix({autoDucking:event.target.checked})}/>{t("配音播放时自动压低背景声")}</label>
      <p className="vs-media-help" id={duckingHelpId}>{t("默认只压低背景音乐，也可压低保留的视频原声。独立音效不受影响。")}</p>
      <label className="vs-audio-enabled"><input type="checkbox" disabled={busy||!project.audioMix?.autoDucking} checked={project.audioMix?.autoDucking===true&&project.audioMix.duckVideoAudio===true} onChange={event=>editMix({duckVideoAudio:event.target.checked})}/>{t("同时压低视频原声（无需背景音乐）")}</label>
      <div className="vs-field-pair">
        {project.audioMix?.autoDucking&&<Field label={project.audioMix.duckVideoAudio?t("压低强度"):t("背景音乐压低强度")}><NumberField value={project.audioMix.duckingDb??8} min={0} max={30} step={1} disabled={busy} onCommit={duckingDb=>editMix({duckingDb})}/></Field>}
        <Field label={t("人声效果")}><select value={project.audioMix?.voiceReverb??'none'} disabled={busy} onChange={event=>editMix({voiceReverb:event.target.value as AudioMixSettings['voiceReverb']})}>
          <option value="none">{t("原声")}</option><option value="room">{t("室内混响")}</option><option value="hall">{t("大厅混响")}</option><option value="phone">{t("电话音质")}</option>
        </select></Field>
      </div>
      <label className="vs-audio-enabled"><input type="checkbox" disabled={busy} checked={project.audioMix?.targetLufs!==undefined} onChange={event=>editMix({targetLufs:event.target.checked?-14:undefined})}/>{t("统一总混音响度")}</label>
      {project.audioMix?.targetLufs!==undefined&&<Field label={t("目标响度（LUFS）")}><NumberField value={project.audioMix.targetLufs} min={-36} max={-8} step={0.5} disabled={busy} onCommit={targetLufs=>editMix({targetLufs})}/></Field>}
    </details>
  </div>;
}
export function TtsConfig({snapshot,controller,busy}:{snapshot:StudioSnapshot;controller:StudioController;busy:boolean}){
  useLocale();
  const defaults=defaultTtsSettings(snapshot.environment);
  const [settings,setSettings]=useState<TtsSettings>({...defaults,...snapshot.tts}),[apiKey,setApiKey]=useState('');
  useEffect(()=>setSettings({...defaults,...snapshot.tts}),[JSON.stringify(snapshot.tts),snapshot.environment.localSpeechAvailable]);
  const local=settings.endpoint==='local:say',capability=ttsCapability(settings,snapshot.environment),localUnavailable=local&&!capability.available;
  return <div className="vs-tts-settings"><div className="vs-audio-heading"><div><h4>{t("配音服务")}</h4><p>{local?t("本机 macOS 语音，不调用外部 API；声音名称留空使用系统默认。"):t("兼容 OpenAI Speech 的自有语音端点，按填写地址调用。")}</p></div><label><input aria-label={t("启用配音服务")} type="checkbox" disabled={busy||(localUnavailable&&!settings.enabled)} checked={settings.enabled} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/>{t("启用")}</label></div>
    {!capability.available&&<p role="status">{systemMessage(capability.message)}</p>}
    <Field label={t("语音端点")}><input aria-label={t("语音端点")} value={settings.endpoint} placeholder={t("local:say 或 https://…/audio/speech")} onChange={e=>setSettings({...settings,endpoint:e.target.value})}/></Field>
    <div className="vs-field-pair"><Field label={t("配音模型")}><input aria-label={t("配音模型")} value={settings.model} placeholder={local?t("本机无需模型"):t("填写模型 ID")} onChange={e=>setSettings({...settings,model:e.target.value})}/></Field><Field label={t("声音")}><input aria-label={t("配音声音")} value={settings.voice} placeholder={local?t("系统声音名称（可留空）"):t("声音 ID")} onChange={e=>setSettings({...settings,voice:e.target.value})}/></Field></div>
    {!local&&<Field label={t("语音 API Key")}><input aria-label={t("语音 API Key")} type="password" autoComplete="new-password" value={apiKey} placeholder={snapshot.ttsConfigured?t("已配置；留空保留原值"):t("填写服务密钥")} onChange={e=>setApiKey(e.target.value)}/></Field>}
    <Field label={t("语速")}><input aria-label={t("配音语速")} type="number" min="0.5" max="2" step="0.05" value={settings.speed} onChange={e=>setSettings({...settings,speed:Number(e.target.value)||1})}/></Field>
    <div className="vs-tts-actions"><button disabled={busy||(settings.enabled&&!capability.available)} onClick={()=>void controller.action('tts',{...settings,...(apiKey?{apiKey}:{})},"配音服务配置已保存。").then(()=>setApiKey(''))}>{t("保存配音配置")}</button>{snapshot.ttsConfigured&&<button disabled={busy||(settings.enabled&&!capability.available)} onClick={()=>void controller.action('tts',{apiKey:''},"语音密钥已清除。")}>{t("清除密钥")}</button>}</div>
  </div>;
}
