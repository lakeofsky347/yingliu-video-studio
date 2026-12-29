import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { build } from 'tsdown';
import { chromium, type Page } from 'playwright-core';
import { detectEnvironment } from '../src/host/renderer.ts';
import { CanvasPluginRegistry } from '../src/client/canvas/registry.ts';
import { screenToWorld, zoomAtPoint } from '../src/client/canvas/camera.ts';

const env = detectEnvironment();

test('registry unregister restores underlying registrations and ignores obsolete pack disposers', () => {
  const registry = new CanvasPluginRegistry();
  const first = { id: 'tool', label: () => 'first', icon: 'cursor', order: 1 };
  const replacement = { ...first, label: () => 'replacement' };
  const disposeFirst = registry.registerPack({ id: 'pack', name: () => 'pack', tools: [first] });
  const disposeReplacement = registry.registerPack({ id: 'pack', name: () => 'pack', tools: [replacement] });
  disposeFirst();
  assert.deepEqual(registry.listTools(), [replacement]);
  const override = registry.registerTool(first);
  assert.deepEqual(registry.listTools(), [first]);
  override();
  assert.deepEqual(registry.listTools(), [replacement]);
  disposeReplacement();
  assert.deepEqual(registry.listTools(), []);
});

test('cursor anchored zoom preserves the world coordinate at both zoom limits', () => {
  const camera = { x: -313, y: 126, zoom: 0.8 };
  const anchor = { x: 253, y: 148 };
  const before = screenToWorld(anchor.x, anchor.y, camera);
  for (const zoom of [0.001, 20]) {
    const after = screenToWorld(anchor.x, anchor.y, zoomAtPoint(camera, zoom, anchor.x, anchor.y));
    assert.ok(Math.abs(after.x - before.x) < 1e-8);
    assert.ok(Math.abs(after.y - before.y) < 1e-8);
  }
});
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
    await page.waitForFunction(() => {
      const saves = (window as any).harnessCalls.filter((c: any) => c.endpoint === 'save');
      return saves.at(-1)?.payload?.project?.extensions?.canvas?.nodes?.some((n: any) => n.type === 'spatial/note' && n.data?.text === '开场加 0.5s 渐入');
    });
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

test('wire dragged from a reference input keeps the input role', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=dark&stageMode=canvas', async page => {
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await page.locator('.vs-ic-popover').getByRole('button', { name: /AI 生图/ }).click();
    const input = page.locator('[data-ic-type="ai/image-gen"] [data-ic-port="ref-in"]');
    const output = page.locator('[data-ic-node-id="street"] [data-ic-port="image-out"]');
    await input.waitFor(); await output.waitFor();
    const source = (await input.boundingBox())!, target = (await output.boundingBox())!;
    await input.dispatchEvent('pointerdown', { pointerId: 61, pointerType: 'mouse', button: 0, clientX: source.x + source.width / 2, clientY: source.y + source.height / 2 });
    await page.evaluate(({x, y}) => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 61, pointerType: 'mouse', button: 0, clientX: x, clientY: y })), { x: target.x + target.width / 2, y: target.y + target.height / 2 });
    await page.waitForFunction(() => (window as any).harnessController.getSnapshot().snapshot.project.extensions.canvas.edges.some((edge: any) => edge.fromNode === 'street' && edge.toPort === 'ref-in' && edge.role === 'reference'));
  });
});

test('hand tool pans from a node and pointer cancellation discards node drag drafts', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=light&stageMode=canvas', async page => {
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await page.locator('.vs-ic-popover').getByRole('button', { name: /便签/ }).click();
    const node = page.locator('.vs-ic-node', { has: page.locator('.vs-ic-note') }).first();
    await node.waitFor();
    const world = page.locator('.vs-ic-world');
    const initialCamera = await world.evaluate(el => (el as HTMLElement).style.transform);
    const initialPosition = await node.evaluate(el => [(el as HTMLElement).style.left, (el as HTMLElement).style.top]);
    await page.getByRole('button', { name: '抓手工具' }).click();
    let box = (await node.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 7);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 70, box.y + 47, { steps: 3 });
    await page.mouse.up();
    assert.notEqual(await world.evaluate(el => (el as HTMLElement).style.transform), initialCamera);
    assert.deepEqual(await node.evaluate(el => [(el as HTMLElement).style.left, (el as HTMLElement).style.top]), initialPosition);

    await page.getByRole('button', { name: '选择工具' }).click();
    box = (await node.boundingBox())!;
    await page.evaluate(() => window.addEventListener('pointerdown', event => { (window as any).dragPointer = event.pointerId; }, { once: true, capture: true }));
    await page.mouse.move(box.x + box.width / 2, box.y + 7);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 55, { steps: 3 });
    assert.notDeepEqual(await node.evaluate(el => [(el as HTMLElement).style.left, (el as HTMLElement).style.top]), initialPosition);
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: (window as any).dragPointer })));
    await page.mouse.up();
    await page.waitForFunction(position => {
      const el = document.querySelector<HTMLElement>('.vs-ic-node:has(.vs-ic-note)');
      return el?.style.left === position[0] && el?.style.top === position[1];
    }, initialPosition);
  });
});

test('two touch pointers zoom around their shared canvas midpoint', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=light&stageMode=canvas', async page => {
    const canvas = page.locator('.vs-ic-shell > canvas');
    await canvas.waitFor();
    const before = await page.locator('.vs-ic-world').evaluate(el => {
      const m = new DOMMatrix(getComputedStyle(el).transform);
      return { x: m.e, y: m.f, zoom: m.a };
    });
    const box = (await canvas.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await canvas.dispatchEvent('pointerdown', { pointerId: 31, pointerType: 'touch', button: 0, clientX: cx - 40, clientY: cy, isPrimary: true });
    await canvas.dispatchEvent('pointerdown', { pointerId: 32, pointerType: 'touch', button: 0, clientX: cx + 40, clientY: cy });
    await page.evaluate(({ cx, cy }) => {
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 31, pointerType: 'touch', clientX: cx - 60, clientY: cy }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 32, pointerType: 'touch', clientX: cx + 60, clientY: cy }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 31, pointerType: 'touch' }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 32, pointerType: 'touch' }));
    }, { cx, cy });
    const after = await page.locator('.vs-ic-world').evaluate(el => {
      const m = new DOMMatrix(getComputedStyle(el).transform);
      return { x: m.e, y: m.f, zoom: m.a };
    });
    assert.ok(after.zoom > before.zoom);
    const anchorX = box.width / 2;
    const anchorY = box.height / 2;
    assert.ok(Math.abs((anchorX - before.x) / before.zoom - (anchorX - after.x) / after.zoom) < 0.01);
    assert.ok(Math.abs((anchorY - before.y) / before.zoom - (anchorY - after.y) / after.zoom) < 0.01);
  });
});

test('panning an edited frame out of view retains its pending title', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('stageMode=canvas', async page => {
    const shell = page.locator('.vs-ic-shell');
    await page.getByRole('button', { name: '分组框', exact: true }).click();
    const { x, y } = (await shell.boundingBox())!;
    await shell.dispatchEvent('pointerdown', { button: 0, pointerId: 51, pointerType: 'mouse', clientX: x + 250, clientY: y + 150 });
    const input = page.locator('.vs-ic-frame input');
    await input.fill('保留草稿标题');
    const world = page.locator('.vs-ic-world');
    const transform = (await world.getAttribute('style'))!;
    await shell.dispatchEvent('wheel', { deltaX: 6000 });
    await page.waitForFunction(original => document.querySelector('.vs-ic-world')?.getAttribute('style') !== original, transform);
    await shell.dispatchEvent('wheel', { deltaX: -6000 });
    await input.press('Enter');
    await page.waitForFunction(() => (window as any).harnessController.getSnapshot().snapshot.project.extensions.canvas.frames.some((frame: any) => frame.title === '保留草稿标题'));
  });
});

test('unregistering a plugin invalidates its ports during wire gestures and quick add', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('stageMode=canvas', async page => {
    const register = () => page.evaluate(() => (window as any).harnessRegisterCanvasPlugin());
    const unregister = () => page.evaluate(() => (window as any).disposePlugin());
    const drop = (pointerId: number, x: number, y: number) => page.evaluate(point => {
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerType: 'mouse', ...point }));
    }, { pointerId, clientX: x, clientY: y });
    const edges = () => page.evaluate(() => (window as any).harnessController.getSnapshot().snapshot.project.extensions.canvas.edges);
    const shell = page.locator('.vs-ic-shell');
    const menu = page.locator('.vs-ic-popover');
    await register();
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await menu.getByRole('button', { name: 'Fixture ports' }).click();
    const input = page.locator('[data-ic-port=fixture-in]');
    const output = page.locator('[data-ic-port=fixture-out]');
    const imageOutput = page.locator('[data-ic-node-id=street] [data-ic-port=image-out]');
    const target = (await input.boundingBox())!;
    const start = (await imageOutput.boundingBox())!;
    await imageOutput.dispatchEvent('pointerdown', { button: 0, pointerId: 52, pointerType: 'mouse', clientX: start.x + start.width / 2, clientY: start.y + start.height / 2 });
    await unregister();
    await input.waitFor({ state: 'detached' });
    await drop(52, target.x + target.width / 2, target.y + target.height / 2);
    assert.ok(!(await edges()).some((edge: any) => edge.toPort === 'fixture-in'));

    await register();
    const source = (await output.boundingBox())!;
    const { x, y, width } = (await shell.boundingBox())!;
    await output.dispatchEvent('pointerdown', { button: 0, pointerId: 53, pointerType: 'mouse', clientX: source.x + source.width / 2, clientY: source.y + source.height / 2 });
    await drop(53, x + width - 50, y + 100);
    const quickAddItem = menu.getByRole('button', { name: /AI 生图/ });
    await quickAddItem.waitFor();
    await unregister();
    await quickAddItem.waitFor({ state: 'detached' });
    await menu.locator('input').press('Enter');
    assert.ok(!(await edges()).some((edge: any) => edge.fromPort === 'fixture-out'));
  });
});

test('switches between modern and classic UI styles and persists preference', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=dark&stageMode=canvas', async page => {
    const root = page.locator('.vs-studio');
    assert.equal(await root.getAttribute('data-ui-style'), 'modern');
    await page.locator('.vs-style-chip').click();
    await page.waitForFunction(() => document.querySelector('.vs-studio')?.getAttribute('data-ui-style') === 'classic');
    assert.equal(await page.evaluate(() => localStorage.getItem('vs-ui-style')), '"classic"');
    await page.locator('.vs-style-chip').click();
    await page.waitForFunction(() => document.querySelector('.vs-studio')?.getAttribute('data-ui-style') === 'modern');
    assert.equal(await page.evaluate(() => localStorage.getItem('vs-ui-style')), '"modern"');
  });
});

test('each style opens an unobstructed canvas, restores its camera and highlights the same selected shot', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=dark&stageMode=canvas&uiStyle=classic', async page => {
    await page.emulateMedia({reducedMotion:'reduce'});
    const world=page.locator('.vs-ic-world');
    const reachable=()=>page.evaluate(()=>{
      const nodes=[...document.querySelectorAll('.vs-ic-node')];
      return nodes.length>=7&&nodes.every(node=>{
        const {left,top,width,height}=node.getBoundingClientRect();
        return document.elementFromPoint(left+width/2,top+height/2)?.closest('.vs-ic-node')===node;
      });
    });
    await page.getByRole('button',{name:'全图概览',exact:true}).click();
    assert.equal(await reachable(),true);
    const classic=await world.evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).toJSON());
    const selected=page.locator('[data-ic-type="storyboard/shot"]').first();
    await selected.click();
    const id=await selected.getAttribute('data-ic-node-id');
    await page.locator('.vs-style-chip').click();
    await page.locator('.vs-studio[data-ui-style="modern"][data-floating-panes="true"]').waitFor();
    await page.waitForFunction(()=>{
      const nodes=[...document.querySelectorAll('.vs-ic-node')];
      return nodes.length>=7&&nodes.every(node=>{
        const r=node.getBoundingClientRect();
        return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.vs-ic-node')===node;
      });
    });
    assert.equal(await page.locator('.vs-ic-node.is-selected').getAttribute('data-ic-node-id'),id);
    const colors=await page.locator('.vs-ic-node').evaluateAll(nodes=>nodes.map(node=>({selected:node.classList.contains('is-selected'),border:getComputedStyle(node).borderTopColor})));
    assert.notEqual(colors.find(x=>x.selected)?.border,colors.find(x=>!x.selected)?.border);
    await page.locator('.vs-style-chip').click();
    await page.locator('.vs-studio[data-ui-style="classic"]').waitFor();
    await page.waitForFunction(wanted=>{
      const node=document.querySelector('.vs-ic-world');
      if(!node)return false;
      const actual=new DOMMatrix(getComputedStyle(node).transform);
      return Math.abs(actual.e-wanted.e)<1&&Math.abs(actual.f-wanted.f)<1&&Math.abs(actual.a-wanted.a)<0.002;
    },classic);
    assert.equal(await reachable(),true);
  });
});

test('modern canvas ambient painting stops in the monitor, in classic style and with reduced motion', { skip: !env.browserAvailable, timeout: 90_000 }, async () => {
  await studio('scheme=dark&stageMode=canvas', async page => {
    await page.locator('.vs-graph-shell > canvas').evaluate((canvas: HTMLCanvasElement) => {
      const context=canvas.getContext('2d')!;
      const fill=context.fillRect.bind(context);
      (window as any).ambientPaints=0;
      context.fillRect=(x,y,w,h)=>{
        if(w>300&&h>150)(window as any).ambientPaints++;
        fill(x,y,w,h);
      };
    });
    const settles=async()=>{
      const settled=await page.evaluate(async()=>{
        const deadline=performance.now()+5000;
        let last=(window as any).ambientPaints;
        let quietSince=performance.now();
        while(performance.now()<deadline){
          await new Promise(resolve=>setTimeout(resolve,60));
          const current=(window as any).ambientPaints;
          if(current!==last){
            last=current;
            quietSince=performance.now();
          }else if(performance.now()-quietSince>=300){
            return {ok:true,last};
          }
        }
        return {ok:false,last,current:(window as any).ambientPaints};
      });
      assert.equal(settled.ok,true,`expected ambient painting to stop, last count=${settled.last}`);
    };
    await page.waitForFunction(()=>(window as any).ambientPaints>=6);
    await page.getByRole('radio',{name:'监视器',exact:true}).click();
    await settles();
    await page.getByRole('radio',{name:'分镜画布',exact:true}).click();
    await page.locator('.vs-style-chip').click();
    await page.locator('.vs-studio[data-ui-style="classic"]').waitFor();
    await settles();
    await page.locator('.vs-style-chip').click();
    await page.locator('.vs-studio[data-ui-style="modern"]').waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await settles();
  });
});
