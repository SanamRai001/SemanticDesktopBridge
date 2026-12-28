import { useRef, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { motion, useMotionValue, useSpring, useTransform } from 'motion/react';

interface TiltCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
  dark?: boolean;
}

export function TiltCard({
  children,
  className = '',
  dark = false,
  onMouseMove,
  onMouseLeave,
  ...rest
}: TiltCardProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const mx = useMotionValue(0.5);
  const my = useMotionValue(0.5);
  const sx = useSpring(mx, { stiffness: 260, damping: 24 });
  const sy = useSpring(my, { stiffness: 260, damping: 24 });
  const rotateX = useTransform(sy, [0, 1], [5, -5]);
  const rotateY = useTransform(sx, [0, 1], [-5, 5]);

  function handleMove(e: MouseEvent<HTMLDivElement>) {
    const el = ref.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      mx.set(px / rect.width);
      my.set(py / rect.height);
      el.style.setProperty('--spot-x', `${px}px`);
      el.style.setProperty('--spot-y', `${py}px`);
    }
    onMouseMove?.(e);
  }

  function handleLeave(e: MouseEvent<HTMLDivElement>) {
    mx.set(0.5);
    my.set(0.5);
    onMouseLeave?.(e);
  }

  return (
    <motion.div
      ref={ref}
      className={`spotlight tilt-card ${dark ? 'spotlight-dark' : ''} ${className}`.trim()}
      style={{ rotateX, rotateY, transformPerspective: 900 }}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      {...(rest as Record<string, unknown>)}
    >
      {children}
    </motion.div>
  );
}
