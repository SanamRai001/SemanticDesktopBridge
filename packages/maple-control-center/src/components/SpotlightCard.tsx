import { useRef, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react';

interface SpotlightCardProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div';
}

export function SpotlightCard({
  children,
  className = '',
  as = 'section',
  onMouseMove,
  ...rest
}: SpotlightCardProps) {
  const ref = useRef<HTMLElement | null>(null);

  function handleMove(e: MouseEvent<HTMLElement>) {
    const el = ref.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      el.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
      el.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
    }
    onMouseMove?.(e);
  }

  const Tag = as;
  return (
    <Tag
      ref={ref as React.RefObject<HTMLDivElement & HTMLElement>}
      className={`spotlight-card ${className}`.trim()}
      onMouseMove={handleMove}
      {...rest}
    >
      {children}
    </Tag>
  );
}
