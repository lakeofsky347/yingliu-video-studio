import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelProtocol, ResolvedModel } from '../src/models/contracts.ts';
import { MediaCapabilityError } from '../src/models/capabilities.ts';
import { pollGeneration, submitGeneration } from '../src/models/adapters/official.ts';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';

const first = { type: 'image' as const, dataUrl: 'data:image/png;base64,YWJj' };
const last = { type: 'image' as const, dataUrl: 'data:image/png;base64,ZGVm' };

function fixture(protocol: ModelProtocol, modelName: string, ...responses: object[]) {
  const connection: ResolvedModel['connection'] = {
    id: 'connection', name: 'fixture', protocol, baseUrl: 'https://fixture.invalid/v1', auth: 'none',
    credentialRef: 'none', enabled: true, revision: 1, requestTimeoutMs: 5000, concurrency: 1,
  };
  const model: ResolvedModel['model'] = {
    id: 'model', connectionId: connection.id, name: modelName, model: modelName, enabled: true,
    inputModalities: ['text', 'image'], outputModalities: ['video'], parameters: {},
  };
  const calls: { url: string; body: unknown }[] = [];
  const context: AdapterContext = {
    connection, signal: new AbortController().signal,
    fetch: async (url, options) => {
      calls.push({ url: String(url), body: options?.body ? JSON.parse(String(options.body)) : undefined });
      assert.ok(responses.length, 'unexpected outbound request');
      return Response.json(responses.shift());
    },
  };
  return {
    calls,
    submit: (patch: Partial<AdapterInput>) => submitGeneration(context, {
      model, clientRequestId: 'fixture-request', operation: 'text-to-video', prompt: '纸船', inputs: [], parameters: {}, ...patch,
    }),
    poll: (jobId: string) => pollGeneration(context, protocol, 'text-to-video', jobId, 'fixture-request'),
  };
}

const bookends = { operation: 'first-last-frame-video' as const, inputs: [first, last], referenceRoles: ['first_frame', 'last_frame'] };
const safeRejection = (error: unknown) => error instanceof MediaCapabilityError && error.submissionUncertain === false;
const klingSubmitted = { code: 0, data: { task_id: 'k1', task_status: 'submitted' } };
const minimaxSubmitted = { task_id: 'm1', base_resp: { status_code: 0 } };

test('Kling 2.6 rejects incompatible audio and mode combinations before fetching', async () => {
  const kling = fixture('kling-video', 'kling-v2-6');
  await assert.rejects(kling.submit({ ...bookends, requiresAudio: true }), safeRejection);
  await assert.rejects(kling.submit({ ...bookends, parameters: { generateAudio: true } }), safeRejection);
  await assert.rejects(kling.submit({ parameters: { generateAudio: true, mode: 'std' } }), safeRejection);
  await assert.rejects(kling.submit({ ...bookends, parameters: { mode: 'std' } }), safeRejection);
  await assert.rejects(kling.submit({ parameters: { cfgScale: 0.5 } }), safeRejection);
  assert.equal(kling.calls.length, 0);
});

test('Kling 2.6 sets pro for documented audio and silent bookend requests', async () => {
  const kling = fixture('kling-video', 'kling-v2-6', klingSubmitted, klingSubmitted);
  await kling.submit({ requiresAudio: true });
  await kling.submit({ ...bookends, parameters: { generateAudio: false } });
  assert.deepEqual(kling.calls, [
    { url: 'https://fixture.invalid/v1/videos/text2video', body: { model_name: 'kling-v2-6', prompt: '纸船', mode: 'pro', sound: 'on' } },
    { url: 'https://fixture.invalid/v1/videos/image2video', body: { model_name: 'kling-v2-6', prompt: '纸船', image: 'YWJj', image_tail: 'ZGVm', mode: 'pro', sound: 'off' } },
  ]);
});

test('Kling 2.5 Turbo bookends require pro and legacy Omni keeps its own endpoint', async () => {
  const turbo = fixture('kling-video', 'kling-v2-5-turbo');
  await assert.rejects(turbo.submit({ ...bookends, parameters: { mode: 'std' } }), safeRejection);
  assert.equal(turbo.calls.length, 0);
  const omni = fixture('kling-video', 'kling-v3-omni', klingSubmitted, { code: 0, data: { task_status: 'failed', task_status_msg: 'blocked' } });
  const job = await omni.submit({ requiresAudio: true, parameters: { mode: '4k', durationSeconds: 15 } });
  assert.deepEqual(omni.calls[0], {
    url: 'https://fixture.invalid/v1/videos/omni-video',
    body: { model_name: 'kling-v3-omni', prompt: '纸船', aspect_ratio: '16:9', duration: '15', mode: '4k', sound: 'on' },
  });
  assert.deepEqual(await omni.poll(job.jobId), { jobId: 'omni-video:k1', status: 'failed', error: 'blocked' });
  assert.equal(omni.calls[1]?.url, 'https://fixture.invalid/v1/videos/omni-video/k1');
  const o1 = fixture('kling-video', 'kling-video-o1');
  await assert.rejects(o1.submit({ parameters: { mode: '4k' } }), safeRejection);
  await assert.rejects(o1.submit({ requiresAudio: true }), safeRejection);
  assert.equal(o1.calls.length, 0);
});

test('MiniMax Hailuo-02 accepts 512P only on the single first-frame route', async () => {
  const hailuo = fixture('minimax-video', 'MiniMax-Hailuo-02', minimaxSubmitted);
  await assert.rejects(hailuo.submit({ parameters: { resolution: '512P' } }), safeRejection);
  await assert.rejects(hailuo.submit({ ...bookends, parameters: { resolution: '512P' } }), safeRejection);
  await assert.rejects(hailuo.submit({ ...bookends, parameters: { fastPretreatment: false } }), safeRejection);
  await assert.rejects(hailuo.submit({ ...bookends, parameters: { durationSeconds: 10, resolution: '1080P' } }), safeRejection);
  assert.equal(hailuo.calls.length, 0);
  await hailuo.submit({ operation: 'image-to-video', inputs: [first], parameters: { durationSeconds: 10, resolution: '512P', fastPretreatment: true } });
  assert.deepEqual(hailuo.calls[0], {
    url: 'https://fixture.invalid/v1/video_generation',
    body: { model: 'MiniMax-Hailuo-02', prompt: '纸船', duration: 10, resolution: '512P', fast_pretreatment: true, first_frame_image: first.dataUrl },
  });
});

test('MiniMax subject reference rejects undocumented options and uses the character field', async () => {
  const subject = fixture('minimax-video', 'S2V-01', minimaxSubmitted);
  const input = { operation: 'image-to-video' as const, inputs: [first], referenceRoles: ['character'] };
  await assert.rejects(subject.submit({ ...input, parameters: { durationSeconds: 6 } }), safeRejection);
  await assert.rejects(subject.submit({ ...input, parameters: { resolution: '720P' } }), safeRejection);
  assert.equal(subject.calls.length, 0);
  await subject.submit({ ...input, parameters: { promptOptimizer: false } });
  assert.deepEqual(subject.calls[0]?.body, {
    model: 'S2V-01', prompt: '纸船', prompt_optimizer: false, subject_reference: [{ type: 'character', image: [first.dataUrl] }],
  });
});

test('MiniMax distinguishes terminal moderation failures from retryable query errors', async () => {
  const hailuo = fixture('minimax-video', 'MiniMax-Hailuo-2.3',
    { status: 'Fail', base_resp: { status_code: 1027, status_msg: 'generated content blocked' } },
    { status: 'Fail', base_resp: { status_code: 0, status_msg: 'success' } },
    { base_resp: { status_code: 1002, status_msg: 'rate limit' } },
    { status: 'Success', file_id: 'file+id' },
    { file: { download_url: 'https://cdn.fixture.invalid/result.mp4' }, base_resp: { status_code: 0 } },
  );
  assert.deepEqual(await hailuo.poll('m1'), { jobId: 'm1', status: 'failed', error: 'generated content blocked' });
  assert.deepEqual(await hailuo.poll('m2'), { jobId: 'm2', status: 'failed', error: 'MiniMax 视频生成失败' });
  await assert.rejects(hailuo.poll('m3'), /rate limit/);
  const result = await hailuo.poll('m4');
  assert.equal(result?.artifacts?.[0]?.url, 'https://cdn.fixture.invalid/result.mp4');
  assert.equal(hailuo.calls[4]?.url, 'https://fixture.invalid/v1/files/retrieve?file_id=file%2Bid');
});
