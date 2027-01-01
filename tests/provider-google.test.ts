import assert from 'node:assert/strict';
import test from 'node:test';
import { pollGeneration, submitGeneration } from '../src/models/adapters/official.ts';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';
import { getMediaCapabilities, MediaCapabilityError } from '../src/models/capabilities.ts';
import type { ResolvedModel } from '../src/models/contracts.ts';

const firstFrame = { type: 'image' as const, dataUrl: 'data:image/png;base64,YWJj' };
const lastFrame = { type: 'image' as const, dataUrl: 'data:image/jpeg;base64,ZGVm' };
const veoModel = 'veo-3.1-generate-preview';
const omniModel = 'gemini-omni-1.2-flash';
const imageResult = { candidates: [{ content: { parts: [
  { inlineData: { mimeType: 'audio/wav', data: 'YXVkaW8=' } },
  { inline_data: { mime_type: 'image/png', data: 'cG5n' } },
] } }] };
const omniOutput = { type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: 'bXAz' }] };

function fixture(protocol: 'gemini-image' | 'gemini-video', model: string, ...responses: unknown[]) {
  const resolved: ResolvedModel = {
    connection: { id: 'google', name: 'Google fixture', protocol, baseUrl: 'https://fixture.invalid/v1beta', auth: 'bearer', credentialRef: 'fixture', enabled: true, revision: 1, requestTimeoutMs: 5000, concurrency: 1 },
    model: { id: 'model', connectionId: 'google', model, name: model, enabled: true, inputModalities: ['text', 'image'], outputModalities: [protocol === 'gemini-image' ? 'image' : 'video'], parameters: {} },
  };
  const calls: { url: string; method?: string; headers?: HeadersInit; body?: Record<string, unknown> }[] = [];
  const context: AdapterContext = {
    connection: resolved.connection,
    signal: new AbortController().signal,
    key: 'fixture-only',
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      assert.ok(calls.length <= responses.length, 'unexpected provider request');
      return Response.json(responses[calls.length - 1]);
    },
  };
  const submit = (patch: Partial<AdapterInput> = {}) => submitGeneration(context, {
    model: resolved.model, clientRequestId: 'fixture-request', operation: protocol === 'gemini-image' ? 'text-to-image' : 'text-to-video', prompt: '纸船', inputs: [], parameters: {}, ...patch,
  });
  const poll = (id: string) => pollGeneration(context, protocol, 'text-to-video', id, 'fixture-request');
  return { resolved, calls, submit, poll };
}

const safelyRejected = (error: unknown) => error instanceof MediaCapabilityError && error.submissionUncertain === false;

test('Gemini image sends model-specific dimensions and reads only images', async () => {
  const presets = [
    ['gemini-nano-banana-3', '16:9', '8K'],
    ['gemini-nano-banana-2.1', '1:8', '4K'],
    ['gemini-3.1-flash-image', '1:4', '512'],
    ['gemini-3.1-flash-image-preview', '4:1', '512'],
    ['gemini-3-pro-image', '16:9', '4K'],
    ['gemini-3.1-flash-lite-image', '1:1', '1K'],
  ];
  for (const [model, aspectRatio, imageSize] of presets) {
    const google = fixture('gemini-image', model!, imageResult);
    const output = await google.submit({ parameters: { aspectRatio: aspectRatio!, imageSize: imageSize! } });
    assert.equal(google.calls[0]?.url, `https://fixture.invalid/v1beta/models/${model}:generateContent`);
    assert.equal(new Headers(google.calls[0]?.headers).get('x-goog-api-key'), 'fixture-only');
    assert.deepEqual(google.calls[0]?.body?.generationConfig, { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio, imageSize } });
    assert.deepEqual(output.artifacts, [{ mimeType: 'image/png', base64: 'cG5n' }]);
  }
});

test('Gemini image rejects model-incompatible sizes without making requests', async () => {
  for (const [model, imageSize] of [
    ['gemini-nano-banana-3', '1920x1080'],
    ['gemini-nano-banana-2.1', '512'],
    ['gemini-3.1-flash-image', '0.5K'],
    ['gemini-3.1-flash-lite-image', '2K'],
    ['gemini-2.5-flash-image', '4K'],
    ['gemini-3-pro-image', '8K'],
  ]) {
    const google = fixture('gemini-image', model!);
    await assert.rejects(google.submit({ parameters: { imageSize: imageSize! } }), safelyRejected);
    assert.equal(google.calls.length, 0);
  }
});

test('Veo uses native audio and rejects audio toggles and invalid duration combinations before submission', async () => {
  const google = fixture('gemini-video', veoModel, { name: 'models/veo/operations/op' });
  assert.deepEqual(getMediaCapabilities(google.resolved).audio, { input: false, output: 'native', controllable: false });
  const invalid:AdapterInput['parameters'][] = [{ generateAudio: true }, { generateAudio: false }, { resolution: '1080p', durationSeconds: 4 }, { resolution: '4k', durationSeconds: 6 }];
  for (const parameters of invalid) {
    await assert.rejects(google.submit({ parameters }), safelyRejected);
  }
  const lite = fixture('gemini-video', 'veo-3.1-lite-generate-preview');
  await assert.rejects(lite.submit({ parameters: { resolution: '4k', durationSeconds: 8 } }), safelyRejected);
  assert.equal(lite.calls.length, 0);
  assert.equal(google.calls.length, 0);
  const output = await google.submit({ requiresAudio: true, parameters: { resolution: '1080p', durationSeconds: 8, personGeneration: 'allow_all', seed: 0 } });
  assert.equal(output.status, 'queued');
  assert.deepEqual(google.calls[0]?.body?.parameters, { resolution: '1080p', durationSeconds: 8, personGeneration: 'allow_all', seed: 0 });
});

test('Veo handles immediate completion and RAI count-only synchronous compatibility responses', async () => {
  const operation = 'models/veo/operations/op';
  const download = 'https://fixture.invalid/v1beta/files/video:download?alt=media';
  const google = fixture('gemini-video', veoModel, { name: operation, done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: download, mimeType: 'video/webm' } }] } } });
  const output = await google.submit();
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(output.artifacts, [{ url: download, mimeType: 'video/webm', sameOriginAuth: true }]);
  const rejected = fixture('gemini-video', veoModel, { name: operation, done: true, response: { generateVideoResponse: { raiMediaFilteredCount: 1 } } });
  const result = await rejected.poll(operation);
  assert.equal(result?.status, 'failed');
  assert.equal(rejected.calls[0]?.url, `https://fixture.invalid/v1beta/${operation}`);
});

test('Omni sends ordered bookends and polls Interactions until a model output is available', async () => {
  const id = 'v1_fixture';
  const google = fixture('gemini-video', omniModel, { id, status: 'in_progress' }, { id, status: 'completed', steps: [{ ...omniOutput, type: 'user_input' }, omniOutput] });
  const bookends = { operation: 'first-last-frame-video' as const, inputs: [firstFrame, lastFrame], referenceRoles: ['first_frame', 'last_frame'] };
  await assert.rejects(google.submit({ ...bookends, referenceRoles: ['last_frame', 'first_frame'] }), safelyRejected);
  await assert.rejects(google.submit({ ...bookends, parameters: { durationSeconds: 11 } }), safelyRejected);
  await assert.rejects(google.submit({ ...bookends, parameters: { generateAudio: false } }), safelyRejected);
  assert.equal(google.calls.length, 0);
  const result = await google.submit({ ...bookends, requiresAudio: true, parameters: { durationSeconds: 10, resolution: '720p' } });
  assert.equal(result.status, 'running');
  assert.deepEqual(google.calls[0]?.body, {
    model: omniModel,
    input: [
      { type: 'image', mime_type: 'image/png', data: 'YWJj' },
      { type: 'image', mime_type: 'image/jpeg', data: 'ZGVm' },
      { type: 'text', text: '纸船' },
    ],
    response_format: { type: 'video', duration: '10s', resolution: '720p' },
  });
  const output = await google.poll(id);
  assert.equal(google.calls[1]?.url, `https://fixture.invalid/v1beta/interactions/${id}`);
  assert.equal(google.calls[1]?.method, 'GET');
  assert.deepEqual(output?.artifacts, [{ mimeType: 'video/mp4', base64: 'bXAz' }]);
});

test('Omni preserves alias and terminal error instead of accepting stale output', async () => {
  const alias = 'gemini-omni-1.1-flash';
  const google = fixture('gemini-video', alias, { id: 'v1_old', status: 'failed', errors: [{ message: 'fixture provider error' }], steps: [omniOutput] });
  const result = await google.submit();
  assert.equal(google.calls[0]?.body?.model, alias);
  assert.deepEqual(result, { jobId: 'v1_old', status: 'failed', error: 'fixture provider error' });
});
