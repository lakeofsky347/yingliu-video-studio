import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { build } from 'tsdown';
import { chromium, type Page } from 'playwright-core';
import { detectEnvironment } from '../src/host/renderer.ts';

const env = detectEnvironment();
const framePage = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#123"><script>
addEventListener('message',e=>{if(e.data&&e.data.type==='video-studio/render')parent.postMessage({type:'video-studio/frame',frame:e.data.frame,sceneId:'s'},'*');});
parent.postMessage({type:'video-studio/ready'},'*');</script>`;

async function studio(query: string, run: (page: Page) => Promise<void>) {
  const directory = path.resolve('artifacts/canvas-interaction-' + randomUUID());
  await fs.mkdir(directory, { recursive: true });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname === '/fixture.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(await fs.readFile(path.join(directory, 'fixture.js')));
      return;
    }
    if (url.pathname === '/studio.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(await fs.readFile(path.resolve('src/client/styles.css')));
      return;
    }
    if (url.pathname.startsWith('/frame')) {
      res.setHeader('Content-Type', 'text/html');
      res.end(framePage);
      return;
    }
    if (url.pathname.startsWith('/thumb/')) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="18"><rect width="32" height="18" fill="#334"/></svg>');
      return;
    }
    if (url.pathname.startsWith('/assets/')) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="#4f6bed"/></svg>');
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css"><style>html,body{margin:0;height:100%}#root{height:100vh;display:flex;flex-direction:column}</style><div id="root"></div><script type="module" src="/fixture.js"></script>');
  });
  try {
    await build({
      entry: { fixture: path.resolve('tests/fixtures/studio-harness-entry.tsx') },
      outDir: directory,
      clean: false,
      format: 'esm',
      platform: 'browser',
      inputOptions: { platform: 'browser' },
      deps: { alwaysBundle: [/.*/] },
      dts: false,
      sourcemap: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ executablePath: env.browserPath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/?${query}`);
    await page.locator('.vs-stage').first().waitFor();
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('InfiniteCanvas mounts in canvas mode with shot nodes, film-output node, and floating tool dock', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=dark&stageMode=canvas', async page => {
    await page.locator('.vs-ic-shell').waitFor();
    await page.locator('.vs-ic-dock').waitFor();
    assert.ok((await page.locator('.vs-ic-node').count()) >= 4, 'renders shots, assets, and film-output nodes');
    assert.equal(await page.locator('.vs-ic-output-card').count(), 1, 'renders film-output node');
    assert.equal(await page.locator('.vs-ic-dock button').count(), 7, 'renders floating tool dock actions');
  });
});

test('quick-add creates a note node, edits it inline, and dragging does not trigger a preview rebuild', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=light&stageMode=canvas', async page => {
    const initialPreviews = await page.evaluate(() => (window as any).harnessCalls.filter((c: any) => c.endpoint === 'preview').length);
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    const pop = page.locator('.vs-ic-popover');
    await pop.waitFor();
    await pop.getByRole('button', { name: /便签/ }).click();
    const note = page.locator('.vs-ic-note').first();
    await note.waitFor();
    await note.locator('textarea').fill('开场加 0.5s 渐入');
    await page.waitForFunction(() => (window as any).harnessCalls.some((c: any) => c.endpoint === 'save'));
    const saveAfterNote = await page.evaluate(() => {
      const saves = (window as any).harnessCalls.filter((c: any) => c.endpoint === 'save');
      return saves.at(-1)?.payload?.project?.extensions?.canvas?.nodes?.some((n: any) => n.type === 'spatial/note' && n.data?.text === '开场加 0.5s 渐入');
    });
    assert.equal(saveAfterNote, true, 'note text persists inside extensions.canvas');

    const noteNode = page.locator('.vs-ic-node', { has: page.locator('.vs-ic-note') }).first();
    const box = (await noteNode.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 50, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const previewsAfter = await page.evaluate(() => (window as any).harnessCalls.filter((c: any) => c.endpoint === 'preview').length);
    assert.equal(previewsAfter, initialPreviews, 'dragging a canvas note does not trigger a redundant preview rebuild');
  });
});

test('compare node renders A/B wipe slider and updates split state, and grouping creates a frame', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=light&stageMode=canvas', async page => {
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await page.locator('.vs-ic-popover').getByRole('button', { name: /A\/B 对比/ }).click();
    const compare = page.locator('.vs-ic-compare').first();
    await compare.waitFor();
    const selects = compare.locator('select');
    const optionsA = await selects.nth(0).locator('option').count();
    if (optionsA > 1) {
      await selects.nth(0).selectOption({ index: 1 });
      await selects.nth(1).selectOption({ index: 1 });
      const slider = compare.locator('input[type="range"]');
      await slider.waitFor();
      await slider.fill('72');
      await page.waitForFunction(() => {
        const saves = (window as any).harnessCalls.filter((c: any) => c.endpoint === 'save');
        return saves.at(-1)?.payload?.project?.extensions?.canvas?.nodes?.some((n: any) => n.type === 'spatial/compare' && n.data?.split === 72);
      });
    }

    // Group selection creates a spatial frame
    await page.getByRole('button', { name: '选中节点分组' }).first().click();
    await page.waitForFunction(() => {
      const saves = (window as any).harnessCalls.filter((c: any) => c.endpoint === 'save');
      return (saves.at(-1)?.payload?.project?.extensions?.canvas?.frames?.length ?? 0) > 0;
    });
    assert.ok((await page.locator('.vs-ic-frame').count()) >= 1, 'grouping renders a spatial frame');
  });
});

test('AI image node requires explicit upload consent or model config and never bypasses confirmation', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=dark&stageMode=canvas', async page => {
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await page.locator('.vs-ic-popover').getByRole('button', { name: /AI 生图/ }).click();
    const aiCard = page.locator('.vs-ic-ai-card', { hasText: 'AI 生图' }).first();
    await aiCard.waitFor();
    await aiCard.locator('textarea').fill('极简科技感产品海报');
    await aiCard.getByRole('button', { name: '生成' }).click();
    await page.waitForTimeout(250);
    const mediaGenerates = await page.evaluate(() => (window as any).harnessCalls.filter((c: any) => c.endpoint === 'media.generate' || c.endpoint === 'media.authorize-upload').length);
    assert.equal(mediaGenerates, 0, 'unconfigured or unconfirmed AI node never calls media.generate or authorize-upload');
  });
});
