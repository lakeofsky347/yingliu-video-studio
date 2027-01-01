import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SpeechSynthesizer} from '../src/host/audio.ts';
import type {ProjectStore} from '../src/host/store.ts';
import {getSpeechModelProfile} from '../src/models/capabilities.ts';
import type {ModelDefinition,ProviderConnection} from '../src/models/contracts.ts';
import {ModelRegistry} from '../src/models/registry.ts';
import {speechSettingsForBinding,validateTtsSettings} from '../src/shared/tts-capability.ts';
import type {TtsSettings} from '../src/shared/types.ts';

const settings:TtsSettings={endpoint:'https://speech.invalid/v1',model:'gpt-4o-mini-tts',voice:'alloy',speed:1,enabled:true};
const connection:ProviderConnection={id:'test',name:'test',protocol:'speech',baseUrl:settings.endpoint,auth:'none',credentialRef:'test',enabled:true,revision:1,requestTimeoutMs:90000,concurrency:1};
const model:ModelDefinition={id:'model',connectionId:connection.id,model:settings.model,name:'test',enabled:true,inputModalities:['text'],outputModalities:['audio'],parameters:{voice:'alloy'}};

test('speech binding validates every parameter and refuses reference audio in model parameters',()=>{
  assert.equal(speechSettingsForBinding(connection,{...model,parameters:{voice:'alloy',response_format:'flac'}}).responseFormat,'flac');
  assert.equal(speechSettingsForBinding(connection,{...model,model:'mimo-v2.5-tts',parameters:{}}).protocol,'mimo-speech');
  assert.throws(()=>speechSettingsForBinding(connection,{...model,inputModalities:['audio']}),/文本输入/);
  for(const [parameter,error] of [
    [{speed:'1'},/速度须为数字/],
    [{instructions:true},/指令须为文本/],
    [{responseFormat:'wav',response_format:'mp3'},/冲突/],
    [{response_format:'pcm'},/输出格式/],
    [{stream:true},/不支持的参数/],
  ] as const){
    assert.throws(()=>speechSettingsForBinding(connection,{...model,parameters:{...model.parameters,...parameter}}),error);
  }
  const clone='data:audio/wav;base64,YWJj';
  assert.throws(()=>speechSettingsForBinding(connection,{...model,parameters:{voice:clone}}),error=>error instanceof Error&&/不可包含参考音频/.test(error.message)&&!error.message.includes(clone));
  assert.throws(()=>speechSettingsForBinding(connection,{...model,model:'mimo-v2.5-tts-voiceclone',parameters:{voice:clone}}),error=>error instanceof Error&&/专用的参考音频存储/.test(error.message)&&!error.message.includes(clone));
});

test('legacy inline clone audio is hidden in returned catalogs without editing the registry',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'speech-catalog-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const registry=new ModelRegistry(directory,{async get(){return undefined;},async set(){},async delete(){}});
  const voice='data:audio/wav;base64,YWJj';
  await registry.initialize({connections:[connection],models:[{...model,parameters:{voice,speed:1}}],roles:[]});
  assert.deepEqual((await registry.list()).models[0].parameters,{speed:1});
  assert.equal(registry.snapshot().models[0].parameters.voice,voice);
});

test('speech model saves do not persist raw samples',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'provider-speech-registry-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const registry=new ModelRegistry(directory,{async get(){return undefined;},async set(){},async delete(){}});
  await registry.initialize({connections:[connection],models:[model],roles:[]});
  const file=join(directory,'model-registry.json');
  const original=await readFile(file,'utf8');
  for(const voice of ['data:audio/wav;base64,YWJj','data:audio/wav;base64,'+'YWJj'.repeat(1000)]){
    await assert.rejects(registry.saveModel({id:model.id,connectionId:connection.id,model:model.model,parameters:{voice}}),/不可保存参考音频/);
  }
  assert.equal(await readFile(file,'utf8'),original);
});

test('speech synthesis sends documented OpenAI and MiMo payloads and rejects invalid input before fetch',async t=>{
  const root=await mkdtemp(join(tmpdir(),'provider-speech-'));
  const requests:{url:string;body:Record<string,unknown>;headers:Headers}[]=[];
  const formats:(string|undefined)[]=[];
  const audio=Buffer.from('mock-audio');
  const store={async importAudio(_root:string,input:{path:string;mime?:string}){
    assert.deepEqual(await readFile(input.path),audio);
    formats.push(input.mime);
    return {id:'audio',kind:'audio',name:'fixture',description:'',path:'assets/audio.wav'};
  }} as ProjectStore;
  const speech=new SpeechSynthesizer(store);
  t.after(async()=>{await speech.close();await rm(root,{recursive:true,force:true});});
  t.mock.method(globalThis,'fetch',async(url:URL,options:RequestInit)=>{
    const body=JSON.parse(String(options.body));
    requests.push({url:String(url),body,headers:new Headers(options.headers)});
    if(url.pathname.endsWith('/chat/completions'))return Response.json({choices:[{message:{audio:{data:audio.toString('base64')}}}]});
    return new Response(audio,{headers:{'content-type':'application/octet-stream'}});
  });
  const text='Test narration';
  assert.equal(getSpeechModelProfile('speech','tts-1').supportsInstructions,false);
  assert.equal(getSpeechModelProfile('speech','tts-1-hd').supportsInstructions,false);
  await speech.synthesize(root,{text},{...settings,endpoint:'https://speech.invalid/v1/audio/speech/?route=mock',apiKey:'test-token',voice:'marin',speed:1.25,instructions:'Speak calmly',responseFormat:'flac'});
  assert.equal(requests[0]?.url,'https://speech.invalid/v1/audio/speech?route=mock');
  assert.equal(requests[0]?.headers.get('Authorization'),'Bearer test-token');
  assert.deepEqual(requests[0]?.body,{model:'gpt-4o-mini-tts',voice:'marin',input:text,speed:1.25,instructions:'Speak calmly',response_format:'flac'});
  await speech.synthesize(root,{text},{...settings,model:'tts-1-hd',responseFormat:'opus'});
  assert.deepEqual(requests[1]?.body,{model:'tts-1-hd',voice:'alloy',input:text,speed:1,response_format:'opus'});

  const mimo={...settings,model:'mimo-v2.5-tts',voice:'Mia',instructions:'自然说话',responseFormat:'mp3'} as const;
  const assistant={role:'assistant',content:text};
  const cloneVoice='data:audio/wav;base64,YWJj';
  await speech.synthesize(root,{text},mimo);
  await speech.synthesize(root,{text},{...mimo,model:'mimo-v2.5-tts-voicedesign',voice:'风格描述',instructions:undefined});
  await speech.synthesize(root,{text},{...mimo,model:'mimo-v2.5-tts-voiceclone',voice:cloneVoice});
  await speech.synthesize(root,{text},{...mimo,model:'mimo-proxy-tts',voice:'proxy-voice',instructions:undefined});
  assert.deepEqual(requests.slice(2).map(r=>r.url),Array(4).fill('https://speech.invalid/v1/chat/completions'));
  assert.deepEqual(requests.slice(2).map(r=>r.body),[
    {model:mimo.model,messages:[{role:'user',content:'自然说话'},assistant],audio:{format:'mp3',voice:'Mia'},stream:false},
    {model:'mimo-v2.5-tts-voicedesign',messages:[{role:'user',content:'风格描述'},assistant],audio:{format:'mp3'},stream:false},
    {model:'mimo-v2.5-tts-voiceclone',messages:[{role:'user',content:'自然说话'},assistant],audio:{format:'mp3',voice:cloneVoice},stream:false},
    {model:'mimo-proxy-tts',messages:[assistant],audio:{format:'mp3',voice:'proxy-voice'},stream:false},
  ]);
  assert.deepEqual(formats,['audio/flac','audio/ogg','audio/mpeg','audio/mpeg','audio/mpeg','audio/mpeg']);
  const invalid:[TtsSettings,string,RegExp][]=[
    [{...settings,model:'tts-1',instructions:'Speak calmly'},text,/不支持风格指令/],
    [{...settings,instructions:'😃'.repeat(4097)},text,/风格指令不能超过/],
    [settings,'😃'.repeat(4097),/文本不能超过/],
    [{...mimo,speed:1.25},text,/不支持独立语速/],
    [{...mimo,voice:'alloy'},text,/预置音色无效/],
    [{...mimo,responseFormat:'aac'},text,/输出格式/],
    [{...mimo,model:'mimo-v2.5-tts-voicedesign'},text,/只填写/],
    [{...mimo,model:'mimo-v2.5-tts-voicedesign',instructions:undefined,voice:''},text,/需要填写/],
    [{...mimo,model:'mimo-v2.5-tts-voiceclone',voice:'data:audio/wav;base64,AA='},text,/Data URI/],
    [{...mimo,endpoint:'https://speech.invalid/v1/audio/speech'},text,/协议不匹配/],
  ];
  for(const [invalidSettings,invalidText,message] of invalid){
    await assert.rejects(speech.synthesize(root,{text:invalidText},invalidSettings),error=>error instanceof Error&&message.test(error.message)&&Reflect.get(error,'submissionUncertain')===false);
  }
  assert.throws(()=>validateTtsSettings({...settings,voice:' '},{localSpeechAvailable:false}),/模型和声音/);
  assert.equal(requests.length,6);
  assert.equal(formats.length,6);
  assert.deepEqual(await readdir(join(root,'runtime')),[]);
});
