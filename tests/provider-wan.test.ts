import assert from 'node:assert/strict';
import test from 'node:test';
import { getMediaCapabilities, MediaCapabilityError } from '../src/models/capabilities.ts';
import { pollGeneration, submitGeneration } from '../src/models/adapters/official.ts';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';

const first = { type: 'image' as const, dataUrl: 'data:image/png;base64,YWJj' };
const last = { type: 'image' as const, dataUrl: 'data:image/png;base64,ZGVm' };
const imageResponse = { output: { choices: [{ message: { content: [
  { text: 'caption' }, { image: 'https://fixture.invalid/generated.png' },
  { image: 'data:image/png;base64,YWJj' },
] } }] } };
const videoResponse = { output: { task_id: 'wan-task', task_status: 'PENDING' } };

function fixture(modelId: string, protocol: 'dashscope-image' | 'dashscope-video', response: unknown) {
  const connection: AdapterContext['connection'] = {
    id: 'connection', name: 'fixture', protocol, baseUrl: 'https://fixture.invalid/api/v1',
    auth: 'none', credentialRef: 'none', enabled: true, revision: 1, requestTimeoutMs: 5000, concurrency: 1,
  };
  const model: AdapterInput['model'] = {
    id: 'model', connectionId: connection.id, model: modelId, name: modelId, enabled: true,
    inputModalities: ['text', 'image'], outputModalities: [protocol === 'dashscope-image' ? 'image' : 'video'], parameters: {},
  };
  const calls: { url: string; init?: RequestInit }[] = [];
  const context: AdapterContext = {
    connection, signal: new AbortController().signal,
    fetch: async (url, init) => { calls.push({ url: String(url), init }); return Response.json(response); },
  };
  const submit = (operation: AdapterInput['operation'], parameters: AdapterInput['parameters'] = {}, inputs: AdapterInput['inputs'] = []) =>
    submitGeneration(context, { model, clientRequestId: 'request', operation, prompt: '纸船', inputs, parameters });
  return { calls, context, capabilities: getMediaCapabilities({ connection, model }), submit, body: () => JSON.parse(String(calls.at(-1)?.init?.body)) };
}

async function rejectBeforeRequest(f: ReturnType<typeof fixture>, request: Promise<unknown>) {
  const count = f.calls.length;
  await assert.rejects(request, (error: unknown) => error instanceof MediaCapabilityError && error.submissionUncertain === false);
  assert.equal(f.calls.length, count);
}

test('Wan 2.7 Image Pro supports 4K text-to-image and rejects 4K edits before HTTP', async () => {
  const pro = fixture('wan2.7-image-pro', 'dashscope-image', imageResponse);
  const basic = fixture('wan2.7-image', 'dashscope-image', imageResponse);
  await rejectBeforeRequest(pro, pro.submit('image-compose', { size: '4K' }, [first, last]));
  await rejectBeforeRequest(pro, pro.submit('image-compose', { size: '4096x4096' }, [first, last]));
  await rejectBeforeRequest(pro, pro.submit('text-to-image', { promptExtend: true }));
  await rejectBeforeRequest(basic, basic.submit('text-to-image', { size: '4K' }));
  const output = await pro.submit('text-to-image', { size: '4K', n: 4, watermark: false });
  assert.deepEqual(pro.body().parameters, { size: '4K', n: 4, watermark: false });
  assert.equal(new Headers(pro.calls[0]?.init?.headers).has('X-DashScope-Async'), false);
  assert.deepEqual(output.artifacts?.map(item => item.url ?? item.base64), ['https://fixture.invalid/generated.png', 'YWJj']);
});

test('Wan 2.6 image editing and text-to-image use their own modes and sizes', async () => {
  const edit = fixture('wan2.6-image', 'dashscope-image', imageResponse);
  const text = fixture('wan2.6-t2i', 'dashscope-image', imageResponse);
  await rejectBeforeRequest(edit, edit.submit('text-to-image'));
  await rejectBeforeRequest(edit, edit.submit('image-compose', { size: '4096*512' }, [first, last]));
  await rejectBeforeRequest(text, text.submit('image-compose', {}, [first, last]));
  await rejectBeforeRequest(text, text.submit('text-to-image', { size: '2K' }));
  await edit.submit('image-compose', { size: '1280x960', n: 2, promptExtend: false }, [first, last]);
  assert.deepEqual(edit.body().input.messages[0].content, [{ image: first.dataUrl }, { image: last.dataUrl }, { text: '纸船' }]);
  assert.deepEqual(edit.body().parameters, { enable_interleave: false, size: '1280*960', n: 2, prompt_extend: false });
  await text.submit('text-to-image', { size: '1696x960' });
  assert.equal(text.body().parameters.size, '1696*960');
});

test('Qwen uses pixel sizes and per-family negative prompt support', async () => {
  const qwen = fixture('qwen-image-3.0-pro', 'dashscope-image', imageResponse);
  await rejectBeforeRequest(qwen, qwen.submit('text-to-image', { size: '2K' }));
  await rejectBeforeRequest(qwen, qwen.submit('text-to-image', { n: 7 }));
  await rejectBeforeRequest(qwen, qwen.submit('text-to-image', { size: '4096x256' }));
  await qwen.submit('text-to-image', { size: '2688x1536', n: 6, negativePrompt: 'blur' });
  assert.deepEqual(qwen.body().parameters, { size: '2688*1536', n: 6, negative_prompt: 'blur' });
  const qwen35 = fixture('qwen-image-3.5', 'dashscope-image', imageResponse);
  await rejectBeforeRequest(qwen35, qwen35.submit('text-to-image', { negativePrompt: 'blur' }));
  const qwen20 = fixture('qwen-image-2.0-pro', 'dashscope-image', imageResponse);
  await qwen20.submit('image-compose', { size: '1033*1032', n: 5 }, [first, last]);
  assert.equal(qwen20.body().parameters.n, 5);
});

test('Only Wan 2.6 I2V Flash accepts the audio switch among legacy Wan variants', async () => {
  const standard = fixture('wan2.6-i2v', 'dashscope-video', videoResponse);
  const flash = fixture('wan2.6-i2v-flash', 'dashscope-video', videoResponse);
  const text = fixture('wan2.6-t2v', 'dashscope-video', videoResponse);
  await rejectBeforeRequest(standard, standard.submit('image-to-video', { generateAudio: false }, [first]));
  await rejectBeforeRequest(text, text.submit('text-to-video', { generateAudio: false }));
  assert.equal(standard.capabilities.audio.output, 'native');
  assert.equal(text.capabilities.audio.output, 'native');
  await flash.submit('image-to-video', { generateAudio: false }, [first]);
  assert.deepEqual(flash.body().parameters, { audio: false });
  assert.equal(flash.body().input.img_url, first.dataUrl);
  assert.equal(new Headers(flash.calls[0]?.init?.headers).get('X-DashScope-Async'), 'enable');
});

test('Legacy first-frame variants reject undocumented resolution and duration values', async () => {
  const plus22 = fixture('wan2.2-i2v-plus', 'dashscope-video', videoResponse);
  const turbo21 = fixture('wanx2.1-i2v-turbo', 'dashscope-video', videoResponse);
  const plus21 = fixture('wan2.1-i2v-plus', 'dashscope-video', videoResponse);
  await rejectBeforeRequest(plus22, plus22.submit('image-to-video', { resolution: '720P' }, [first]));
  await rejectBeforeRequest(turbo21, turbo21.submit('image-to-video', { resolution: '1080P' }, [first]));
  await rejectBeforeRequest(plus21, plus21.submit('image-to-video', { durationSeconds: 3 }, [first]));
  await plus21.submit('image-to-video', { durationSeconds: 5, resolution: '720P' }, [first]);
  assert.equal(plus21.body().model, 'wan2.1-i2v-plus');
  assert.deepEqual(plus21.body().parameters, { duration: 5, resolution: '720P' });
});

test('Wan 2.1 bookends use the legacy endpoint, 720P and a fixed five seconds', async () => {
  const f = fixture('wanx2.1-kf2v-plus', 'dashscope-video', videoResponse);
  const frames = [first, { ...last, role: 'last_frame' }];
  await rejectBeforeRequest(f, f.submit('first-last-frame-video', { resolution: '1080P' }, frames));
  await rejectBeforeRequest(f, f.submit('first-last-frame-video', { durationSeconds: 6 }, frames));
  await f.submit('first-last-frame-video', { durationSeconds: 5, resolution: '720P' }, frames);
  assert.match(f.calls[0]!.url, /\/services\/aigc\/image2video\/video-synthesis$/);
  assert.equal(f.body().input.first_frame_url, first.dataUrl);
  assert.equal(f.body().input.last_frame_url, last.dataUrl);
  assert.deepEqual(f.body().parameters, { duration: 5, resolution: '720P' });
});

test('Wan video status is polled by task ID, with the provider video URL and usage', async () => {
  const legacy = fixture('wan2.5-t2v-preview', 'dashscope-video', {
    output: { task_id: 'wan-task', task_status: 'SUCCEEDED', video_url: 'https://fixture.invalid/video.mp4' },
    usage: { video_count: 1, duration: 5 },
  });
  const output = await pollGeneration(legacy.context, 'dashscope-video', 'text-to-video', 'wan-task', 'request');
  assert.equal(legacy.calls[0]?.url, 'https://fixture.invalid/api/v1/tasks/wan-task');
  assert.equal(legacy.calls[0]?.init?.method, 'GET');
  assert.equal(output?.status, 'succeeded');
  assert.equal(output?.artifacts?.[0]?.url, 'https://fixture.invalid/video.mp4');
  assert.deepEqual(output?.usage, { video_count: 1, duration: 5 });
});
