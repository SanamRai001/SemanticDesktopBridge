import { useEffect, useRef, useState } from 'react';

export function MagneticCursor() {
  const dotRef = useRef<HTMLDivElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState('');
  const [hovering, setHovering] = useState(false);

  useEffect(() => {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (coarse || reduced) return;
    setEnabled(true);

    let mx = window.innerWidth / 2;
    let my = window.innerHeight / 2;
    let rx = mx;
    let ry = my;
    let rafId = 0;

    function onMove(e: PointerEvent) {
      mx = e.clientX;
      my = e.clientY;
      const dot = dotRef.current;
      if (dot) {
        dot.style.transform = `translate3d(${mx}px, ${my}px, 0) translate(-50%, -50%)`;
      }

      const target = e.target as HTMLElement | null;
      const labeled = target?.closest('[data-cursor]') as HTMLElement | null;
      const interactive = target?.closest('a, button, [role="tab"]');
      if (labeled) {
        setLabel(labeled.getAttribute('data-cursor') || '');
        setHovering(true);
      } else if (interactive) {
        setLabel('');
        setHovering(true);
      } else {
        setLabel('');
        setHovering(false);
      }
    }

    function tick() {
      const dx = mx - rx;
      const dy = my - ry;
      rx += dx * 0.16;
      ry += dy * 0.16;
      const speed = Math.min(1, Math.hypot(dx, dy) / 36);
      const angle = Math.atan2(dy, dx);
      const ring = ringRef.current;
      if (ring) {
        const hasLabel = ring.classList.contains('has-label');
        const stretchX = hasLabel ? 1 : 1 + speed * 0.28;
        const stretchY = hasLabel ? 1 : 1 - speed * 0.14;
        const rot = hasLabel ? 0 : angle;
        ring.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -50%) rotate(${rot}rad) scale(${stretchX}, ${stretchY})`;
      }
      rafId = window.requestAnimationFrame(tick);
    }

    window.addEventListener('pointermove', onMove, { passive: true });
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('pointermove', onMove);
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  if (!enabled) return null;

  return (
    <div className="cursor-layer" aria-hidden="true">
      <div ref={dotRef} className={`cursor-dot ${hovering ? 'is-hover' : ''}`} />
      <div ref={ringRef} className={`cursor-ring ${hovering ? 'is-hover' : ''} ${label ? 'has-label' : ''}`}>
        {label && <span className="cursor-label">{label}</span>}
      </div>
    </div>
  );
}
