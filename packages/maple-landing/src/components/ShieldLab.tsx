import { useEffect, useRef, useState } from 'react';
import type { TactileCue } from '../lib/tactileSound';

interface Orb {
  id: number;
  label: string;
  blocked: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  dragging: boolean;
  hitCooldown: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
  size: number;
}

interface PulseRing {
  x: number;
  y: number;
  r: number;
  life: number;
  color: string;
}

const PRESET_TARGETS: Array<{ label: string; blocked: boolean }> = [
  { label: 'firefox', blocked: false },
  { label: 'cmd.exe', blocked: true },
  { label: 'media:play', blocked: false },
  { label: '1Password', blocked: true },
  { label: 'my-maple', blocked: false },
  { label: 'regedit', blocked: true },
  { label: 'powershell', blocked: true },
  { label: 'notepad', blocked: false },
];

export function ShieldLab({ onPlayCue }: { onPlayCue?: (cue: TactileCue) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [allowedCount, setAllowedCount] = useState(0);
  const [blockedCount, setBlockedCount] = useState(0);
  const [lastEvent, setLastEvent] = useState('Drag any orb and fling it into the Maple Shield Core.');

  const cueRef = useRef(onPlayCue);
  cueRef.current = onPlayCue;

  const burstFnRef = useRef<() => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = wrap.clientWidth;
    let height = 430;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      if (!canvas || !wrap) return;
      width = Math.max(wrap.clientWidth, 300);
      height = width < 640 ? 380 : 440;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();

    const shieldR = 62;
    let orbs: Orb[] = [];
    let sparks: Spark[] = [];
    let pulses: PulseRing[] = [];
    let nextId = 1;
    let shieldPulse = 0;
    let shieldColor = '#d4511e';

    function seedOrbs() {
      orbs = PRESET_TARGETS.map((item, idx) => {
        const angle = (idx / PRESET_TARGETS.length) * Math.PI * 2;
        const dist = Math.min(width, height) * 0.36;
        return {
          id: nextId++,
          label: item.label,
          blocked: item.blocked,
          x: width / 2 + Math.cos(angle) * dist,
          y: height / 2 + Math.sin(angle) * dist,
          vx: (Math.random() - 0.5) * 0.9,
          vy: (Math.random() - 0.5) * 0.9,
          r: item.label.length > 8 ? 34 : 30,
          dragging: false,
          hitCooldown: 0,
        };
      });
    }
    seedOrbs();

    function spawnSparks(x: number, y: number, color: string, count: number) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 2 + Math.random() * 5.2;
        sparks.push({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: 1,
          color,
          size: 2 + Math.random() * 3,
        });
      }
    }

    burstFnRef.current = () => {
      const cx = width / 2;
      const cy = height / 2;
      orbs.forEach(o => {
        const dx = cx - o.x;
        const dy = cy - o.y;
        const d = Math.max(Math.hypot(dx, dy), 1);
        const speed = 7.5 + Math.random() * 3.5;
        o.vx = (dx / d) * speed;
        o.vy = (dy / d) * speed;
      });
    };

    // Pointer drag & fling physics
    let activeOrb: Orb | null = null;
    let lastPx = 0;
    let lastPy = 0;

    function getPos(e: PointerEvent) {
      const rect = canvas!.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function onDown(e: PointerEvent) {
      const p = getPos(e);
      for (let i = orbs.length - 1; i >= 0; i--) {
        const o = orbs[i];
        if (Math.hypot(p.x - o.x, p.y - o.y) <= o.r + 8) {
          activeOrb = o;
          o.dragging = true;
          o.vx = 0;
          o.vy = 0;
          lastPx = p.x;
          lastPy = p.y;
          canvas!.setPointerCapture(e.pointerId);
          break;
        }
      }
    }

    function onMove(e: PointerEvent) {
      if (!activeOrb) return;
      const p = getPos(e);
      activeOrb.vx = (p.x - lastPx) * 0.72;
      activeOrb.vy = (p.y - lastPy) * 0.72;
      activeOrb.x = p.x;
      activeOrb.y = p.y;
      lastPx = p.x;
      lastPy = p.y;
    }

    function onUp() {
      if (activeOrb) {
        activeOrb.dragging = false;
        activeOrb = null;
      }
    }

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', resize);

    let rafId = 0;
    function step() {
      if (!ctx) return;
      rafId = window.requestAnimationFrame(step);
      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2;

      // Subtle grid background
      ctx.strokeStyle = 'rgba(255, 240, 220, 0.05)';
      ctx.lineWidth = 1;
      for (let gx = 40; gx < width; gx += 48) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
      }
      for (let gy = 40; gy < height; gy += 48) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      // Pulse rings
      for (let i = pulses.length - 1; i >= 0; i--) {
        const pr = pulses[i];
        pr.r += 3.8;
        pr.life -= 0.028;
        if (pr.life <= 0) {
          pulses.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, pr.r, 0, Math.PI * 2);
        ctx.strokeStyle = pr.color;
        ctx.globalAlpha = pr.life;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Center Maple Shield Core
      shieldPulse = Math.max(0, shieldPulse - 0.05);
      const drawR = shieldR + shieldPulse * 12;
      const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, drawR + 28);
      grad.addColorStop(0, shieldColor);
      grad.addColorStop(0.65, 'rgba(20, 18, 16, 0.85)');
      grad.addColorStop(1, 'rgba(20, 18, 16, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, drawR + 28, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, drawR, 0, Math.PI * 2);
      ctx.fillStyle = '#1f1b17';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = shieldColor;
      ctx.stroke();

      ctx.fillStyle = '#f5f1ea';
      ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('MAPLE', cx, cy - 8);
      ctx.fillStyle = '#a99f96';
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      ctx.fillText('SHIELD', cx, cy + 10);

      // Update & draw orbs
      for (let i = 0; i < orbs.length; i++) {
        const o = orbs[i];
        o.hitCooldown = Math.max(0, o.hitCooldown - 1);

        if (!o.dragging) {
          o.x += o.vx;
          o.y += o.vy;
          o.vx *= 0.99;
          o.vy *= 0.99;

          // Wall bounce
          if (o.x - o.r < 12) { o.x = 12 + o.r; o.vx = Math.abs(o.vx) * 0.82; }
          if (o.x + o.r > width - 12) { o.x = width - 12 - o.r; o.vx = -Math.abs(o.vx) * 0.82; }
          if (o.y - o.r < 12) { o.y = 12 + o.r; o.vy = Math.abs(o.vy) * 0.82; }
          if (o.y + o.r > height - 12) { o.y = height - 12 - o.r; o.vy = -Math.abs(o.vy) * 0.82; }
        }

        // Core collision
        const dx = o.x - cx;
        const dy = o.y - cy;
        const dist = Math.hypot(dx, dy);
        if (dist < shieldR + o.r && o.hitCooldown === 0) {
          o.hitCooldown = 28;
          const nx = dx / Math.max(dist, 1);
          const ny = dy / Math.max(dist, 1);
          const hx = cx + nx * shieldR;
          const hy = cy + ny * shieldR;

          if (o.blocked) {
            // Hard ricochet + crimson shatter
            o.vx = nx * Math.max(6.8, Math.hypot(o.vx, o.vy) * 1.15);
            o.vy = ny * Math.max(6.8, Math.hypot(o.vx, o.vy) * 1.15);
            o.x = cx + nx * (shieldR + o.r + 3);
            o.y = cy + ny * (shieldR + o.r + 3);
            shieldColor = '#ef4444';
            shieldPulse = 1;
            pulses.push({ x: cx, y: cy, r: shieldR, life: 0.9, color: '#ef4444' });
            spawnSparks(hx, hy, '#fca5a5', 16);
            setBlockedCount(c => c + 1);
            setLastEvent(`DENIED · ${o.label} permanently blocked by denylist`);
            cueRef.current?.('block');
          } else {
            // Allowed impulse bounce + emerald receipt ring
            o.vx = nx * 4.5;
            o.vy = ny * 4.5;
            shieldColor = '#22c55e';
            shieldPulse = 0.7;
            pulses.push({ x: cx, y: cy, r: shieldR, life: 0.85, color: '#6ee7a0' });
            spawnSparks(hx, hy, '#6ee7a0', 12);
            setAllowedCount(c => c + 1);
            setLastEvent(`ALLOWED · ${o.label} → Rank 3 verified · OBSERVED_EXPECTED`);
            cueRef.current?.('check');
          }
        }

        // Draw orb
        ctx.beginPath();
        ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2);
        ctx.fillStyle = o.blocked ? 'rgba(185, 39, 26, 0.22)' : 'rgba(31, 122, 62, 0.22)';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = o.blocked ? '#f87171' : '#6ee7a0';
        ctx.stroke();

        ctx.fillStyle = o.blocked ? '#fecaca' : '#bbf7d0';
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(o.label, o.x, o.y);
      }

      // Update & draw sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i];
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vx *= 0.94;
        sp.vy *= 0.94;
        sp.life -= 0.035;
        if (sp.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        ctx.fillStyle = sp.color;
        ctx.globalAlpha = sp.life;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    rafId = window.requestAnimationFrame(step);

    return () => {
      window.cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <section className="lab-section" id="lab">
      <div className="container">
        <div className="lab-head">
          <div>
            <span className="eyebrow-dark">Interactive Physics Lab</span>
            <h2>Try breaking the shield.</h2>
            <p>Drag and fling any command orb into the core. Safe apps verify; shells and password managers shatter on impact.</p>
          </div>
          <div className="lab-stats">
            <div className="lab-stat">
              <span className="lab-stat-val is-ok">{allowedCount}</span>
              <span className="lab-stat-lbl">Allowed</span>
            </div>
            <div className="lab-stat">
              <span className="lab-stat-val is-deny">{blockedCount}</span>
              <span className="lab-stat-lbl">Blocked</span>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-cursor="FIRE"
              onClick={() => burstFnRef.current()}
            >
              Fire burst
            </button>
          </div>
        </div>

        <div ref={wrapRef} className="lab-arena" data-cursor="FLING">
          <canvas ref={canvasRef} />
          <div className="lab-log">{lastEvent}</div>
        </div>
      </div>
    </section>
  );
}
