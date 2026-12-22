import { useEffect, useRef, type RefObject } from 'react';
import {
  createBitBurst,
  defaultBitPalette,
  drawBitParticles,
  stepBitParticles,
  subscribeStudioBitBurst,
  type BitBurstOptions,
  type BitParticle,
} from './canvas/bit-particles.ts';

const LIVELY_SELECTOR =
  '.vs-primary, .vs-word-trigger, .vs-stepper button, .vs-ic-dock button, .vs-segmented > button, .vs-clip, .vs-ic-action-primary, .vs-project-cover, .vs-drawer .vs-tabs > button, .vs-graph-navigation button, .vs-iconbutton, .vs-save-chip';

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Studio-scoped translucent Canvas2D overlay for tactile bit-particle micro-bursts.
 * Runs `requestAnimationFrame` ONLY while particles are alive (0% idle CPU).
 */
export function BitSparkLayer({
  studioRef,
  scheme,
}: {
  studioRef: RefObject<HTMLElement>;
  scheme: 'light' | 'dark';
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const particlesRef = useRef<BitParticle[]>([]);
  const rafRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;

  useEffect(() => {
    const studio = studioRef.current;
    const canvas = canvasRef.current;
    if (!studio || !canvas) return;

    let pixelRatio = 1;
    const resize = () => {
      if (!particlesRef.current.length) return;
      const rect = studio.getBoundingClientRect();
      // Decorative particles need only a bounded backing store, even on large HiDPI monitors.
      pixelRatio = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(4_000_000 / Math.max(1, rect.width * rect.height)));
      const w = Math.max(1, Math.round(rect.width * pixelRatio));
      const h = Math.max(1, Math.round(rect.height * pixelRatio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(studio);

    const stopLoop = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      lastTimeRef.current = 0;
      particlesRef.current = [];
      canvas.width = 1;
      canvas.height = 1;
    };

    const tick = (now: number) => {
      const ctx = canvas.getContext('2d');
      if (!ctx || reducedMotion()) {
        stopLoop();
        return;
      }
      const dpr = pixelRatio;
      const dt = lastTimeRef.current ? Math.min(48, now - lastTimeRef.current) : 16.67;
      lastTimeRef.current = now;

      particlesRef.current = stepBitParticles(particlesRef.current, dt);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);

      if (particlesRef.current.length > 0) {
        drawBitParticles(ctx, particlesRef.current);
        rafRef.current = requestAnimationFrame(tick);
      } else {
        stopLoop();
      }
    };

    const spawnAt = (clientX: number, clientY: number, options?: BitBurstOptions) => {
      if (reducedMotion()) return;
      const rect = studio.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < -12 || y < -12 || x > rect.width + 12 || y > rect.height + 12) return;
      const burst = createBitBurst(x, y, {
        count: 10,
        speed: 0.15,
        sizeMin: 2,
        sizeMax: 4,
        lifeMs: 460,
        colors: defaultBitPalette(schemeRef.current),
        ...options,
      });
      particlesRef.current = [...particlesRef.current.slice(-120), ...burst];
      resize();
      if (!rafRef.current && typeof requestAnimationFrame === 'function') {
        lastTimeRef.current = performance.now();
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || reducedMotion()) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const hit = target.closest(LIVELY_SELECTOR);
      if (!hit || hit.hasAttribute('disabled') || hit.getAttribute('aria-disabled') === 'true') return;
      const isPrimary = hit.classList.contains('vs-primary') || hit.classList.contains('vs-ic-action-primary');
      spawnAt(e.clientX, e.clientY, isPrimary ? { count: 14, speed: 0.175, sizeMax: 4, lifeMs: 520 } : undefined);
    };

    const unsubscribe = subscribeStudioBitBurst(event => {
      if (event.studio && event.studio !== studio) return;
      spawnAt(event.clientX, event.clientY, event.options);
    });

    studio.addEventListener('pointerdown', onPointerDown, true);

    return () => {
      stopLoop();
      unsubscribe();
      ro?.disconnect();
      studio.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [studioRef]);

  return <canvas ref={canvasRef} width={1} height={1} className="vs-bit-layer" aria-hidden="true" />;
}
