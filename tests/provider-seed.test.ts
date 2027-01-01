import assert from 'node:assert/strict';
import test from 'node:test';
import { pollGeneration, submitGeneration } from '../src/models/adapters/official.ts';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';
import { getMediaCapabilities, MediaCapabilityError } from '../src/models/capabilities.ts';
import type { ResolvedModel } from '../src/models/contracts.ts';

const images = ['YQ==','Yg==','Yw==','ZA=='].map(base64 => ({ type: 'image' as const, dataUrl: `data:image/png;base64,${base64}` }));
const safeReject = (error: unknown) => error instanceof MediaCapabilityError && error.submissionUncertain === false;

function fixture(protocol: 'volc-video' | 'volc-image', model: string, response: unknown = { id: 'task' }) {
  const resolved: ResolvedModel = {
    connection: { id:'c',name:'fixture',protocol,baseUrl:'https://example.invalid/api/v3',auth:'none',credentialRef:'none',enabled:true,revision:1,requestTimeoutMs:5000,concurrency:1 },
    model: { id:'m',connectionId:'c',model,name:model,enabled:true,inputModalities:['text','image'],outputModalities:[protocol==='volc-image'?'image':'video'],parameters:{} },
  };
  const calls: { url:string; body?:Record<string,unknown> }[] = [];
  const context: AdapterContext = {
    connection: resolved.connection, signal: new AbortController().signal,
    fetch: async (url, init) => {
      calls.push({ url: String(url), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return Response.json(response);
    },
  };
  const submit = (patch: Partial<AdapterInput> = {}) => submitGeneration(context, {
    model: resolved.model, prompt: '纸船', clientRequestId: 'fixture',
    operation: protocol === 'volc-image' ? 'text-to-image' : 'text-to-video', inputs: [], parameters: {}, ...patch,
  });
  return { calls, context, resolved, submit };
}

test('Seedance sends ordered reference images and writes native audio and tail flags', async () => {
  const f = fixture('volc-video', 'dreamina-seedance-2-5-260628');
  await f.submit({ operation:'image-to-video', inputs:images.slice(0,3), referenceRoles:['reference','reference','reference'],
    parameters:{ aspectRatio:'16:9', resolution:'4k', generateAudio:false, returnLastFrame:true } });
  assert.equal(f.calls[0]?.url, 'https://example.invalid/api/v3/contents/generations/tasks');
  const parts = f.calls[0]?.body?.content;
  assert.ok(Array.isArray(parts));
  assert.deepEqual(parts.slice(1), images.slice(0,3).map(({ dataUrl }) => ({
    type:'image_url', image_url:{ url:dataUrl }, role:'reference_image',
  })));
  assert.equal(f.calls[0]?.body?.model, 'dreamina-seedance-2-5-260628');
  assert.equal(f.calls[0]?.body?.generate_audio, false);
  assert.equal(f.calls[0]?.body?.return_last_frame, true);
  const original = fixture('volc-video', 'doubao-seedance-2-0-260128');
  await original.submit({ operation:'image-to-video', inputs:images.slice(0,1), parameters:{ aspectRatio:'16:9', resolution:'4k' } });
  const originalParts = original.calls[0]?.body?.content;
  assert.ok(Array.isArray(originalParts));
  assert.equal(originalParts[1].role, 'first_frame');
});

test('Seedance rejects unsupported role combinations, resolutions, seed and audio before HTTP', async () => {
  const base = fixture('volc-video', 'doubao-seedance-2-5-260628');
  const invalid:Partial<AdapterInput>[] = [
    { inputs:images.slice(0,2) },
    { inputs:images.slice(0,2), referenceRoles:['reference','first_frame'] },
    { inputs:images, referenceRoles:['reference','reference','reference','reference'] },
    { inputs:images.slice(0,1), parameters:{ aspectRatio:'16:9' } },
    { inputs:images.slice(0,1), parameters:{ seed:-2 } },
  ];
  for (const patch of invalid) await assert.rejects(base.submit({ operation:'image-to-video', ...patch }), safeReject);
  assert.equal(base.calls.length, 0);
  for (const [id, resolution] of [['seedance-2-0-fast-260128','1080p'],['seedance-2-0-mini-260615','1080p'],['seedance-2-5-flash-261115','4k'],['dreamina-seedance-2-6-261215','480p'],['dreamina-seedance-2-6-flash-261215','4k']]) {
    const f = fixture('volc-video', id!);
    await assert.rejects(f.submit({ parameters:{ resolution:resolution! } }), safeReject);
    assert.equal(f.calls.length, 0);
  }
  const old = fixture('volc-video','seedance-1-0-pro-fast-251015');
  await assert.rejects(old.submit({ operation:'first-last-frame-video', inputs:images.slice(0,2), referenceRoles:['first_frame','last_frame'] }), safeReject);
  await assert.rejects(old.submit({ parameters:{ generateAudio:true } }), safeReject);
  assert.equal(old.calls.length, 0);
});

test('Seedance queries terminal video and optional JPEG tail as separate artifacts', async () => {
  const f = fixture('volc-video', 'seedance-2-5-260628', { id:'task', status:'succeeded', content:{
    video_url:'https://cdn.invalid/video.mp4', last_frame_url:'https://cdn.invalid/end.jpeg',
  } });
  const result = await pollGeneration(f.context, 'volc-video', 'text-to-video', 'task', 'fixture');
  assert.equal(f.calls[0]?.url, 'https://example.invalid/api/v3/contents/generations/tasks/task');
  assert.deepEqual(result?.artifacts?.map(({ mimeType, role }) => [mimeType, role]), [['video/mp4',undefined],['image/jpeg','last_frame']]);
});

test('Seedream encodes one image as a string and preserves response or default MIME', async () => {
  const flash = fixture('volc-image','seedream-5-0-flash-260628',{ data:[{ b64_json:'YWJj', output_format:'jpeg' }] });
  const output = await flash.submit({ operation:'image-compose', inputs:images.slice(0,1), parameters:{ size:'2048x1024', response_format:'b64_json', output_format:'jpeg' } });
  assert.equal(flash.calls[0]?.body?.image, images[0]?.dataUrl);
  assert.equal(flash.calls[0]?.body?.output_format, 'jpeg');
  assert.equal(output.artifacts?.[0]?.mimeType, 'image/jpeg');
  const pro = fixture('volc-image','doubao-seedream-5-0-pro-260628',{ data:[{ url:'https://cdn.invalid/out.jpg' }] });
  assert.deepEqual(getMediaCapabilities(pro.resolved).sizes, ['1K','1.5K','2K']);
  assert.equal((await pro.submit()).artifacts?.[0]?.mimeType, 'image/jpeg');
  const byteplus = fixture('volc-image','dola-seedream-5-5-261028',{ data:[{ url:'https://cdn.invalid/out.png' }] });
  assert.equal((await byteplus.submit({ parameters:{ size:'3840x2160' } })).artifacts?.[0]?.mimeType, 'image/png');
  for (const id of ['seedream-5-0-260128','seedream-5-0-lite-260128']) {
    const lite = fixture('volc-image',id,{ data:[{ url:'https://cdn.invalid/out.jpg' }] });
    assert.deepEqual(getMediaCapabilities(lite.resolved).sizes, ['2K','3K','4K']);
    assert.equal((await lite.submit({ parameters:{ size:'3K' } })).artifacts?.[0]?.mimeType, 'image/jpeg');
  }
});

test('Seedream rejects invalid dimensions, formats and model-specific parameters before HTTP', async () => {
  const pro = fixture('volc-image','doubao-seedream-5-0-pro-260628');
  const invalid:AdapterInput['parameters'][] = [{ size:'4K' },{ size:'512x512' },{ size:'16000x100' },{ size:'4096x4096' },
    { output_format:'webp' },{ response_format:'base64' },{ seed:-1 }];
  for (const parameters of invalid) {
    await assert.rejects(pro.submit({ parameters }), safeReject);
  }
  assert.equal(pro.calls.length, 0);
  const older = fixture('volc-image','doubao-seedream-4-5-251128');
  await assert.rejects(older.submit({ parameters:{ size:'1024x1024' } }), safeReject);
  await assert.rejects(older.submit({ parameters:{ output_format:'jpeg' } }), safeReject);
  assert.equal(older.calls.length, 0);
});
