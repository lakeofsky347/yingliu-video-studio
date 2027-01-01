import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasMediaPanelAction } from '../src/client/canvas/packs/pack-ai-gen.tsx';

function checkNavigation(action: NonNullable<ReturnType<typeof canvasMediaPanelAction>>) {
  const events: string[] = [];
  action.open({
    openPanel: tab => { events.push(tab); },
    notify: (hint, tone) => { assert.equal(tone, 'info'); events.push(hint); },
  });
  assert.deepEqual(events, ['media', action.hint]);
  assert.match(action.hint, /模型与素材生成/);
}

test('ready candidates prioritize review without applying or submitting a new task', () => {
  for (const kind of ['image', 'video', 'lip-sync'] as const) {
    const action = canvasMediaPanelAction(kind, { reserved: true, phase: 'ready', lastId: 'last' });
    assert.ok(action);
    assert.equal(action.label, '查看并采用');
    assert.match(action.hint, /生成任务.*无需重新生成/);
    assert.equal(action.primary, true);
    assert.equal(action.showRun, true);
    checkNavigation(action);
  }
});

test('a lone last frame directs the user to the panel without offering a canvas submission', () => {
  const action = canvasMediaPanelAction('video', { reserved: false, lastId: 'last' });
  assert.ok(action);
  assert.equal(action.primary, true);
  assert.equal(action.showRun, false);
  assert.match(action.hint, /参考图片生成视频.*单尾帧/);
  checkNavigation(action);
});

test('ordered references stay discoverable alongside ordinary video generation', () => {
  for (const ports of [{}, { firstId: 'first' }, { firstId: 'first', lastId: 'last' }]) {
    const action = canvasMediaPanelAction('video', { reserved: false, ...ports });
    assert.ok(action);
    assert.equal(action.label, '单尾帧或有序多图');
    assert.equal(action.primary, false);
    assert.equal(action.showRun, true);
    checkNavigation(action);
  }
});

test('normal task controls, recovery and unrelated cards keep their existing actions', () => {
  for (const phase of [undefined, 'queued', 'unknown', 'running', 'applying', 'complete', 'failed', 'cancelled'] as const) {
    assert.equal(canvasMediaPanelAction('video', { reserved: true, phase, lastId: 'last' }), undefined);
  }
  assert.equal(canvasMediaPanelAction('image', { reserved: false }), undefined);
  assert.equal(canvasMediaPanelAction('lip-sync', { reserved: false }), undefined);
});
