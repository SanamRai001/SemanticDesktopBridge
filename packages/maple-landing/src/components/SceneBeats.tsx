import { useRef, type ReactNode } from 'react';
import { motion, useScroll, useTransform } from 'motion/react';

export type BeatVariant = 'left' | 'right' | 'rise';

/**
 * A chapter beat whose entrance is scrubbed by scroll position (not a timer),
 * with a different direction, rotation and blur per variant.
 */
export function SceneBeat({ variant, children }: { variant: BeatVariant; children: ReactNode }) {
  const ref = useRef<HTMLElement | null>(null);
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ['start 94%', 'center 56%'],
  });

  const fromX = variant === 'left' ? -190 : variant === 'right' ? 190 : 0;
  const fromY = variant === 'rise' ? 170 : 50;
  const fromRot = variant === 'left' ? -6 : variant === 'right' ? 7 : 0;
  const fromScale = variant === 'rise' ? 0.84 : 0.96;

  const x = useTransform(scrollYProgress, [0, 1], [fromX, 0]);
  const y = useTransform(scrollYProgress, [0, 1], [fromY, 0]);
  const rotate = useTransform(scrollYProgress, [0, 1], [fromRot, 0]);
  const scale = useTransform(scrollYProgress, [0, 1], [fromScale, 1]);
  const opacity = useTransform(scrollYProgress, [0, 0.55], [0, 1]);

  return (
    <section
      ref={ref}
      className={`lux-beat ${variant === 'right' ? 'is-right' : ''} ${variant === 'rise' ? 'is-center' : ''}`}
    >
      <motion.div className="lux-beat-card" style={{ x, y, rotate, scale, opacity }}>
        {children}
      </motion.div>
    </section>
  );
}

/** Scroll-scrubbed clip reveal for blocks that are not full chapter beats. */
export function ScrubReveal({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 96%', 'start 52%'] });
  const clipPath = useTransform(scrollYProgress, [0, 1], ['inset(18% 12% 0% 12% round 34px)', 'inset(0% 0% 0% 0% round 28px)']);
  const y = useTransform(scrollYProgress, [0, 1], [60, 0]);
  const opacity = useTransform(scrollYProgress, [0, 0.4], [0, 1]);
  return (
    <motion.div ref={ref} className={className} style={{ clipPath, y, opacity }}>
      {children}
    </motion.div>
  );
}
