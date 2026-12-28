import { useRef, useState, type MouseEvent } from 'react';
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform } from 'motion/react';

const EASE_MAPLE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function HeroConstellation() {
  const ref = useRef<HTMLDivElement | null>(null);
  const mx = useMotionValue(0.5);
  const my = useMotionValue(0.5);
  const sx = useSpring(mx, { stiffness: 120, damping: 20 });
  const sy = useSpring(my, { stiffness: 120, damping: 20 });

  // Multi-depth parallax offsets
  const hubX = useTransform(sx, [0, 1], [-10, 10]);
  const hubY = useTransform(sy, [0, 1], [-8, 8]);
  const leftX = useTransform(sx, [0, 1], [-18, 18]);
  const leftY = useTransform(sy, [0, 1], [-12, 12]);
  const rightX = useTransform(sx, [0, 1], [16, -16]);
  const rightY = useTransform(sy, [0, 1], [12, -12]);
  const bgTiltX = useTransform(sy, [0, 1], [4, -4]);
  const bgTiltY = useTransform(sx, [0, 1], [-4, 4]);

  const [taskDone, setTaskDone] = useState(false);
  const [attackBlocked, setAttackBlocked] = useState(false);
  const [attackCount, setAttackCount] = useState(0);

  function onMove(e: MouseEvent<HTMLDivElement>) {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    mx.set((e.clientX - rect.left) / rect.width);
    my.set((e.clientY - rect.top) / rect.height);
  }

  function onLeave() {
    mx.set(0.5);
    my.set(0.5);
  }

  function triggerAttack() {
    setAttackBlocked(true);
    setAttackCount(c => c + 1);
    window.setTimeout(() => setAttackBlocked(false), 1800);
  }

  return (
    <div
      ref={ref}
      className="constellation-stage"
      onMouseMove={onMove}
      onMouseLeave={onLeave}
      aria-label="Interactive Maple architecture hero"
    >
      {/* Animated dot-grid depth plane */}
      <motion.div
        className="constellation-grid"
        style={{ rotateX: bgTiltX, rotateY: bgTiltY, transformPerspective: 1000 }}
        aria-hidden="true"
      />

      {/* Pulsing SVG signal wires */}
      <svg className="constellation-wires" viewBox="0 0 960 360" fill="none" aria-hidden="true">
        <path id="w-left" d="M 210 180 C 310 180, 340 180, 420 180" stroke="rgba(212,81,30,0.22)" strokeWidth="2" strokeDasharray="5 6" />
        <path id="w-right-top" d="M 540 180 C 610 180, 620 106, 700 106" stroke="rgba(31,122,62,0.24)" strokeWidth="2" />
        <path id="w-right-bot" d="M 540 180 C 610 180, 620 256, 700 256" stroke="rgba(212,81,30,0.24)" strokeWidth="2" />

        {/* Glowing traveling pulses */}
        <motion.circle r="5" fill={attackBlocked ? '#ef4444' : '#d4511e'}>
          <animateMotion dur="2.2s" repeatCount="indefinite" path="M 210 180 C 310 180, 340 180, 420 180" />
        </motion.circle>
        <motion.circle r="4.5" fill="#1f7a3e">
          <animateMotion dur="2.6s" repeatCount="indefinite" path="M 540 180 C 610 180, 620 106, 700 106" />
        </motion.circle>
        <motion.circle r="4.5" fill="#d4511e">
          <animateMotion dur="3.1s" repeatCount="indefinite" path="M 540 180 C 610 180, 620 256, 700 256" />
        </motion.circle>
      </svg>

      {/* Left floating node: AI Client */}
      <motion.div
        className="c-node c-node-client"
        style={{ x: leftX, y: leftY }}
        animate={{ y: [0, -6, 0] }}
        transition={{ duration: 5.2, repeat: Infinity, ease: 'easeInOut' }}
      >
        <div className="c-node-eyebrow">Connected Client</div>
        <div className="c-node-title">ChatGPT Web</div>
        <div className="c-chip-row">
          <span className="c-chip c-chip-ok">OAuth</span>
          <span className="c-chip">DPAPI</span>
        </div>
        <motion.button
          type="button"
          whileTap={{ scale: 0.94 }}
          className="c-attack-btn"
          onClick={triggerAttack}
        >
          {attackBlocked ? 'Blocked ✕' : 'Test cmd.exe block'}
        </motion.button>
      </motion.div>

      {/* Center glowing core: Maple Hub Shield */}
      <motion.div
        className={`c-hub ${attackBlocked ? 'is-shielding' : ''}`}
        style={{ x: hubX, y: hubY }}
        animate={attackBlocked ? { x: [0, -6, 6, -4, 4, 0] } : {}}
        transition={{ duration: 0.36 }}
      >
        <span className="c-hub-ring" aria-hidden="true" />
        <img src="/maple-logo.png" alt="Maple Hub" className="c-hub-logo" />
        <span className="c-hub-label">Maple Hub</span>
        <span className="c-hub-sub">{attackBlocked ? 'DENIED' : 'Rank 3 · 15m'}</span>

        <AnimatePresence>
          {attackBlocked && (
            <motion.div
              key={attackCount}
              className="c-shield-toast"
              initial={{ opacity: 0, y: 8, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.95 }}
              transition={{ duration: 0.22, ease: EASE_MAPLE }}
            >
              ✕ cmd.exe permanently blocked
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>

      {/* Right top floating card: My Maple live interactive task */}
      <motion.button
        type="button"
        className="c-node c-node-task"
        style={{ x: rightX, y: rightY }}
        whileHover={{ scale: 1.03 }}
        whileTap={{ scale: 0.97 }}
        onClick={() => setTaskDone(v => !v)}
        animate={{ y: [0, 5, 0] }}
        transition={{ duration: 5.8, repeat: Infinity, ease: 'easeInOut' }}
      >
        <div className="c-node-eyebrow">My Maple · Synced</div>
        <div className="c-task-inline">
          <span className={`c-check ${taskDone ? 'is-checked' : ''}`}>
            {taskDone && (
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <motion.path
                  d="M2.5 6.2 5 8.6 9.5 3.5"
                  initial={{ pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.2 }}
                />
              </svg>
            )}
          </span>
          <span className={taskDone ? 'is-struck' : ''}>Ship Maple v0.3.1</span>
        </div>
      </motion.button>

      {/* Right bottom floating card: Firefox Freefall action */}
      <motion.div
        className="c-node c-node-browser"
        style={{ x: rightX, y: leftY }}
        animate={{ y: [0, -5, 0] }}
        transition={{ duration: 6.4, repeat: Infinity, ease: 'easeInOut' }}
      >
        <div className="c-node-eyebrow">Freefall · Background</div>
        <div className="c-browser-line">
          <span className="c-browser-dot" />
          <span className="c-mono">example.com</span>
          <span className="c-chip c-chip-ok">4/4</span>
        </div>
      </motion.div>
    </div>
  );
}
