import { useEffect, useRef, useState } from 'react';
import { createMapleScene } from '../webgl/MapleScene';

export function WebGLCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const api = createMapleScene(canvas);
    if (!api) {
      setFallback(true);
      return;
    }

    let rafId = 0;
    let lastScrollY = window.scrollY;
    let lastT = performance.now();
    let scrollVel = 0;
    // The scene follows the hero leaf anchor in the DOM, then the chapter path.
    function syncLayout() {
      rafId = window.requestAnimationFrame(syncLayout);
      const vw = Math.max(window.innerWidth, 1);
      const vh = Math.max(window.innerHeight, 1);

      const nowT = performance.now();
      const dtS = Math.max((nowT - lastT) / 1000, 0.001);
      lastT = nowT;
      const y = window.scrollY;
      const raw = (y - lastScrollY) / dtS;
      lastScrollY = y;
      scrollVel += (raw - scrollVel) * Math.min(1, dtS * 12);

      const heroCore = document.getElementById('hero-core');
      let anchorX = 0.5;
      let anchorY = 0.55;
      if (heroCore) {
        const r = heroCore.getBoundingClientRect();
        anchorX = (r.left + r.width / 2) / vw;
        anchorY = (r.top + r.height / 2) / vh;
      }

      let chapterP = 0;
      const chapters = document.getElementById('chapters');
      if (chapters) {
        const r = chapters.getBoundingClientRect();
        chapterP = (vh - r.top) / Math.max(r.height + vh, 1);
      }
      api?.setLayout({ anchorX, anchorY, chapterP, scrollVel });
    }
    rafId = window.requestAnimationFrame(syncLayout);

    function onPointerMove(e: PointerEvent) {
      api?.setPointer(e.clientX / Math.max(window.innerWidth, 1), 1 - e.clientY / Math.max(window.innerHeight, 1));
    }
    function onResize() {
      api?.resize(window.innerWidth, window.innerHeight);
    }
    function onPulse() {
      api?.pulse();
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('maple-shader-pulse', onPulse);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('maple-shader-pulse', onPulse);
      api.dispose();
    };
  }, []);

  if (fallback) {
    return <div className="webgl-fallback" aria-hidden="true" />;
  }
  return <canvas ref={canvasRef} className="webgl-canvas" aria-hidden="true" />;
}

export default WebGLCanvas;
