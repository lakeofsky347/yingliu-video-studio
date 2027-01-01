import assert from 'node:assert/strict';
import test from 'node:test';
import { getMediaCapabilities, MediaCapabilityError } from '../src/models/capabilities.ts';
import type { ResolvedModel } from '../src/models/contracts.ts';
import { pollGeneration, submitGeneration } from '../src/models/adapters/official.ts';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';

const firstImage = { type: 'image' as const, dataUrl: 'data:image/png;base64,YWJj' };
const secondImage = { type: 'image' as const, dataUrl: 'data:image/jpeg;base64,ZGVm' };
const safelyRejected = (error: unknown) => error instanceof MediaCapabilityError && error.submissionUncertain === false;

function fixture(protocol: 'images' | 'openai-videos', model: string, responses: unknown[]) {
  const resolved: ResolvedModel = {
    connection: { id: 'connection', name: 'mock', protocol, baseUrl: 'https://fixture.invalid/v1', auth: 'none', credentialRef: 'none', enabled: true, revision: 1, requestTimeoutMs: 5000, concurrency: 1 },
    model: { id: 'model', connectionId: 'connection', name: model, model, enabled: true, inputModalities: ['text', 'image'], outputModalities: [protocol === 'images' ? 'image' : 'video'], parameters: {} },
  };
  const calls: { url: string; init?: RequestInit }[] = [];
  const context: AdapterContext = {
    connection: resolved.connection,
    signal: new AbortController().signal,
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      assert.ok(responses.length, 'unexpected HTTP request');
      return Response.json(responses.shift());
    },
  };
  const submit = (overrides: Partial<AdapterInput> = {}) => submitGeneration(context, {
    clientRequestId: 'example-request', model: resolved.model, prompt: 'Paper boat',
    operation: protocol === 'images' ? 'text-to-image' : 'text-to-video', inputs: [], parameters: {}, ...overrides,
  });
  return { resolved, context, calls, submit };
}

test('GPT Image exact model IDs preserve old edits and enable documented single-image edits', async () => {
  for (const model of ['gpt-image-1', 'gpt-image-1-mini', 'gpt-image-1.5', 'gpt-image-1.5-2025-12-16', 'chatgpt-image-latest',
    'gpt-image-2', 'gpt-image-2-2026-04-21', 'gpt-image-2.5-flare', 'gpt-image-2.5-flare-2026-09-08',
    'gpt-image-2.5-sunburst', 'gpt-image-2.5-sunburst-2026-09-08', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
    const f = fixture('images', model, [{ data: [{ b64_json: 'YWJj' }] }]);
    assert.equal(getMediaCapabilities(f.resolved).references.min, 1);
    assert.equal((await f.submit({ operation: 'image-compose', inputs: [firstImage] })).status, 'succeeded');
    assert.equal(f.calls[0]?.url, 'https://fixture.invalid/v1/images/edits');
    const form = f.calls[0]?.init?.body as FormData;
    assert.equal(form.get('model'), model);
    assert.deepEqual(form.getAll('image[]').map(file => (file as File).type), ['image/png']);
  }
});

test('GPT Image sends explicit custom size, output controls and ordered multipart references', async () => {
  const f = fixture('images', 'gpt-image-2.6-sunburst', [
    { data: [{ b64_json: 'YWJj' }] },
    { data: [{ b64_json: 'YWJj' }], output_format: 'jpeg' },
  ]);
  const parameters = { size: '1536x864', quality: 'xhigh', output_format: 'webp' };
  const edited = await f.submit({ operation: 'image-compose', inputs: [firstImage, secondImage], parameters });
  const form = f.calls[0]?.init?.body as FormData;
  assert.deepEqual(await Promise.all(form.getAll('image[]').map(file => (file as File).text())), ['abc', 'def']);
  for (const [key, value] of Object.entries(parameters)) assert.equal(form.get(key), value);
  assert.equal(edited.artifacts?.[0]?.mimeType, 'image/webp');
  const generated = await f.submit({ parameters: { size: '3840x2160' } });
  assert.equal(f.calls[1]?.url, 'https://fixture.invalid/v1/images/generations');
  assert.deepEqual(JSON.parse(String(f.calls[1]?.init?.body)), { model: 'gpt-image-2.6-sunburst', prompt: 'Paper boat', size: '3840x2160' });
  assert.equal(generated.artifacts?.[0]?.mimeType, 'image/jpeg');
});

test('OpenAI Images rejects invalid model parameters and reference counts before HTTP', async () => {
  const gpt = fixture('images', 'gpt-image-2.6-flare', []);
  for (const parameters of [{ size: '1537x864' }, { size: '4096x2048' }, { size: '512x512' }, { size: '3840x2304' },
    { size: '3840x1024' }, { quality: 'hd' }, { background: 'solid' }, { output_format: 'svg' }, { response_format: 'url' },
    { background: 'transparent', output_format: 'jpeg' }] as AdapterInput['parameters'][]) {
    await assert.rejects(gpt.submit({ parameters }), safelyRejected);
  }
  await assert.rejects(gpt.submit({ operation: 'image-compose', inputs: [] }), safelyRejected);
  await assert.rejects(gpt.submit({ operation: 'image-compose', inputs: [firstImage, secondImage, firstImage, secondImage] }), safelyRejected);
  const original = fixture('images', 'gpt-image-2', []);
  await assert.rejects(original.submit({ parameters: { quality: 'xhigh' } }), safelyRejected);
  const legacy = fixture('images', 'gpt-image-1', []);
  await assert.rejects(legacy.submit({ parameters: { size: '1536x864' } }), safelyRejected);
  const unknown = fixture('images', 'gpt-image-compatible-unknown', []);
  await assert.rejects(unknown.submit({ operation: 'image-compose', inputs: [firstImage] }), safelyRejected);
  assert.equal(gpt.calls.length + original.calls.length + legacy.calls.length + unknown.calls.length, 0);
});

test('retired DALL-E and unknown compatible model IDs retain documented wire behavior', async () => {
  const legacy = fixture('images', 'dall-e-3', [{ data: [{ url: 'https://fixture.invalid/image.png' }] }]);
  for (const parameters of [{ response_format: 'jpeg' }, { quality: 'high' }, { style: 'photo' }] as AdapterInput['parameters'][]) {
    await assert.rejects(legacy.submit({ parameters }), safelyRejected);
  }
  assert.equal(legacy.calls.length, 0);
  const parameters = { response_format: 'url', quality: 'hd', style: 'natural' };
  assert.equal((await legacy.submit({ parameters })).artifacts?.[0]?.mimeType, 'image/png');
  assert.deepEqual(JSON.parse(String(legacy.calls[0]?.init?.body)), { ...parameters, model: 'dall-e-3', prompt: 'Paper boat' });
  const compatible = fixture('images', 'provider-imagen-alias', [{ data: [{ url: 'https://fixture.invalid/image.webp' }] }]);
  assert.equal((await compatible.submit({ parameters: { output_format: 'webp' } })).artifacts?.[0]?.mimeType, 'image/webp');
});

test('historical Videos contract normalizes percentage progress and returns authenticated MP4 content', async () => {
  const taskId = 'video_123';
  const f = fixture('openai-videos', 'sora-2-pro-2025-10-06', [
    { id: taskId, status: 'queued', progress: 1 },
    { id: taskId, status: 'in_progress', progress: 5 },
    { id: taskId, status: 'in_progress', progress: 0.5 },
    { id: taskId, status: 'completed', progress: 100 },
    { id: taskId, status: 'failed', error: { message: 'Fixture failure' } },
  ]);
  await assert.rejects(f.submit({ parameters: { durationSeconds: 5 } }), safelyRejected);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.submit({ parameters: { durationSeconds: 8, width: 1792, height: 1024 } })).progress, 0.01);
  const poll = () => pollGeneration(f.context, 'openai-videos', 'text-to-video', taskId, 'example-request');
  assert.equal((await poll())?.progress, 0.05);
  assert.equal((await poll())?.progress, 0.5);
  const complete = await poll();
  assert.equal(complete?.progress, 1);
  assert.deepEqual(complete?.artifacts, [{ url: 'https://fixture.invalid/v1/videos/video_123/content', mimeType: 'video/mp4', sameOriginAuth: true }]);
  assert.equal((await poll())?.error, 'Fixture failure');
  assert.deepEqual(JSON.parse(String(f.calls[0]?.init?.body)), { model: 'sora-2-pro-2025-10-06', prompt: 'Paper boat', seconds: '8', size: '1792x1024' });
  assert.ok(f.calls.slice(1).every(call => call.url.endsWith('/videos/video_123') && call.init?.method === 'GET'));
});
