/**
 * Zero-dependency digital bit-particle micro-engine for Canvas2D.
 * Pure math & drawing helpers — safe to import in Node tests with no browser globals.
 */
export interface BitParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  flickerSeed: number;
}

export interface BitBurstOptions {
  count?: number;
  speed?: number;
  colors?: readonly string[];
  spread?: number;
  sizeMin?: number;
  sizeMax?: number;
  lifeMs?: number;
}

export const BIT_PALETTE_DARK: readonly string[] = [
  'rgb(122, 170, 255)',
  'rgb(96, 165, 250)',
  'rgb(167, 139, 250)',
  'rgb(78, 209, 126)',
];

export const BIT_PALETTE_LIGHT: readonly string[] = [
  'rgb(65, 118, 230)',
  'rgb(99, 102, 241)',
  'rgb(34, 197, 94)',
];

export function defaultBitPalette(scheme: 'light' | 'dark'): readonly string[] {
  return scheme === 'light' ? BIT_PALETTE_LIGHT : BIT_PALETTE_DARK;
}

/** Generate a small radial burst of crisp square bit particles. */
export function createBitBurst(x: number, y: number, options: BitBurstOptions = {}): BitParticle[] {
  const count = Math.max(0, Math.min(48, Math.round(options.count ?? 12)));
  if (count === 0) return [];
  const speed = options.speed ?? 0.14;
  const spread = options.spread ?? Math.PI * 2;
  const colors = options.colors?.length ? options.colors : BIT_PALETTE_DARK;
  const sizeMin = Math.max(1, options.sizeMin ?? 2);
  const sizeMax = Math.max(sizeMin, options.sizeMax ?? 4);
  const baseLife = Math.max(120, options.lifeMs ?? 480);

  const particles: BitParticle[] = [];
  for (let i = 0; i < count; i++) {
    const baseAngle = spread >= Math.PI * 2 ? (i / count) * Math.PI * 2 : -Math.PI / 2 + (Math.random() - 0.5) * spread;
    const angle = baseAngle + (Math.random() - 0.5) * 0.45;
    const vel = speed * (0.45 + Math.random() * 0.9);
    const size = Math.round(sizeMin + Math.random() * (sizeMax - sizeMin));
    particles.push({
      x: x + (Math.random() - 0.5) * 4,
      y: y + (Math.random() - 0.5) * 4,
      vx: Math.cos(angle) * vel,
      vy: Math.sin(angle) * vel,
      size,
      color: colors[i % colors.length]!,
      alpha: 0.95,
      life: 0,
      maxLife: baseLife * (0.72 + Math.random() * 0.52),
      flickerSeed: Math.random() * 100,
    });
  }
  return particles;
}

/** Advance particles by `dtMs`, applying air drag, float drift, and 1-bit tail flicker. */
export function stepBitParticles(particles: readonly BitParticle[], dtMs: number): BitParticle[] {
  if (!particles.length) return [];
  const dt = Math.max(0, Math.min(64, dtMs));
  const drag = Math.pow(0.92, dt / 16.67);
  const next: BitParticle[] = [];
  for (const p of particles) {
    const life = p.life + dt;
    if (life >= p.maxLife) continue;
    const t = life / p.maxLife;
    const vx = p.vx * drag;
    const vy = p.vy * drag - 0.00018 * dt;
    // Crisp digital stepped fade near tail of lifetime
    let alpha = 1 - Math.pow(t, 1.8);
    if (t > 0.6) {
      const bitStep = Math.sin(life * 0.055 + p.flickerSeed);
      if (bitStep < -0.25) alpha *= 0.25;
    }
    next.push({
      ...p,
      x: p.x + vx * dt,
      y: p.y + vy * dt,
      vx,
      vy,
      life,
      alpha: Math.max(0, Math.min(1, alpha)),
    });
  }
  return next;
}

/** Render integer-snapped digital bit squares with a faint halo for larger bits. */
export function drawBitParticles(ctx: CanvasRenderingContext2D, particles: readonly BitParticle[]): void {
  if (!particles.length) return;
  ctx.save();
  for (const p of particles) {
    if (p.alpha <= 0.02) continue;
    const half = p.size / 2;
    const rx = Math.round(p.x - half);
    const ry = Math.round(p.y - half);
    ctx.fillStyle = p.color;
    if (p.size >= 3) {
      ctx.globalAlpha = p.alpha * 0.24;
      ctx.fillRect(rx - 1, ry - 1, p.size + 2, p.size + 2);
    }
    ctx.globalAlpha = p.alpha;
    ctx.fillRect(rx, ry, p.size, p.size);
  }
  ctx.restore();
}

export interface StudioBitBurstEvent {
  studio: HTMLElement | null;
  clientX: number;
  clientY: number;
  options?: BitBurstOptions;
}

type BurstListener = (event: StudioBitBurstEvent) => void;
const burstListeners = new Set<BurstListener>();

/** Emit a Studio-scoped bit burst from any interactive component without prop drilling. */
export function emitStudioBitBurst(
  target: HTMLElement | null,
  clientX: number,
  clientY: number,
  options?: BitBurstOptions,
): void {
  if (!burstListeners.size) return;
  const studio = target?.closest<HTMLElement>('.vs-studio') ?? null;
  const event: StudioBitBurstEvent = { studio, clientX, clientY, options };
  for (const listener of [...burstListeners]) listener(event);
}

export function subscribeStudioBitBurst(listener: BurstListener): () => void {
  burstListeners.add(listener);
  return () => {
    burstListeners.delete(listener);
  };
}
