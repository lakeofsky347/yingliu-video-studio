import type { CanvasPluginPack } from '../../../shared/canvas-plugin-sdk.ts';
import { CanvasPluginRegistry, defaultCanvasRegistry } from '../registry.ts';
import { aiGenPack } from './pack-ai-gen.tsx';
import { code3dPack } from './pack-code-3d.tsx';
import { mediaAssetsPack } from './pack-media-assets.tsx';
import { reviewPack } from './pack-review.tsx';
import { spatialPack } from './pack-spatial.tsx';
import { storyboardPack } from './pack-storyboard.tsx';

export const BUILTIN_CANVAS_PACKS: readonly CanvasPluginPack[] = [
  spatialPack,
  mediaAssetsPack,
  storyboardPack,
  aiGenPack,
  code3dPack,
  reviewPack,
];

/** Idempotently register all 6 built-in node packs into the target canvas registry. */
export function registerBuiltinCanvasPacks(registry: CanvasPluginRegistry = defaultCanvasRegistry): void {
  const existing = new Set(registry.listPacks().map(pack => pack.id));
  for (const pack of BUILTIN_CANVAS_PACKS) {
    if (!existing.has(pack.id)) registry.registerPack(pack);
  }
}

export { spatialPack, mediaAssetsPack, storyboardPack, aiGenPack, code3dPack, reviewPack };
