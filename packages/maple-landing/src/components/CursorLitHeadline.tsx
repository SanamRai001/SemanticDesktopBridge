import { useEffect, useRef } from 'react';

const LINES: Array<{ text: string; accentUntil: number }> = [
  { text: 'Give AI', accentUntil: 0 },
  { text: 'safe control.', accentUntil: 4 },
];

/**
 * Headline that starts as faint outlines. The pointer "paints" letters in as it
 * passes (with a slow-fading trail); letters touched three times stay filled.
 * All updates are direct classList writes, so there is no React re-render.
 */
export function CursorLitHeadline() {
  const rootRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const chars = Array.from(root.querySelectorAll<HTMLElement>('[data-ch]'));
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const coarse = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 900;

    if (reduced) {
      chars.forEach(c => c.classList.add('kept'));
      return;
    }

    const hits = new Map<HTMLElement, number>();
    const timers = new Map<HTMLElement, number>();
    const allTimers: number[] = [];
    let sweepStarted = false;
    let idleTimer = 0;

    function light(c: HTMLElement, holdMs = 260) {
      const wasLit = c.classList.contains('lit');
      c.classList.add('lit');
      const prev = timers.get(c);
      if (prev) window.clearTimeout(prev);
      timers.set(
        c,
        window.setTimeout(() => c.classList.remove('lit'), holdMs)
      );
      if (!wasLit) {
        const n = (hits.get(c) || 0) + 1;
        hits.set(c, n);
        if (n >= 3) c.classList.add('kept');
      }
    }

    function sweep() {
      if (sweepStarted) return;
      sweepStarted = true;
      chars.forEach((c, i) => {
        allTimers.push(window.setTimeout(() => light(c, 180), i * 55));
      });
      if (coarse) {
        allTimers.push(
          window.setTimeout(() => chars.forEach(c => c.classList.add('kept')), chars.length * 55 + 400)
        );
      }
    }

    function onMove(e: PointerEvent) {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(sweep, 4200);
      const radius = 110;
      for (const c of chars) {
        const r = c.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (Math.hypot(e.clientX - cx, e.clientY - cy) < radius) light(c);
      }
    }

    window.addEventListener('pointermove', onMove, { passive: true });
    // No pointer movement for a while (or a touch device): give a one-time hint sweep.
    idleTimer = window.setTimeout(sweep, coarse ? 700 : 2800);

    return () => {
      window.removeEventListener('pointermove', onMove);
      window.clearTimeout(idleTimer);
      timers.forEach(id => window.clearTimeout(id));
      allTimers.forEach(id => window.clearTimeout(id));
    };
  }, []);

  return (
    <h1 ref={rootRef} className="hv2-title" aria-label="Give AI safe control.">
      {LINES.map((line, li) => (
        <span key={line.text} className="hv2-line" aria-hidden="true">
          {line.text.split('').map((ch, i) => (
            <span
              key={`${li}-${i}`}
              data-ch
              className={`ch ${i < line.accentUntil ? 'is-accent' : ''}`}
            >
              {ch === ' ' ? '\u00A0' : ch}
            </span>
          ))}
        </span>
      ))}
    </h1>
  );
}
