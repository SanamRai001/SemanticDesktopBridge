import { useEffect, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { AnimatePresence, motion, useScroll, useSpring, useTransform } from 'motion/react';
import { HeroInteractiveDemo } from './HeroInteractiveDemo';
import { MAPLE_FILM_DURATION, MAPLE_FILM_FPS, MapleProductFilm } from '../remotion/MapleProductFilm';
import type { TactileCue } from '../lib/tactileSound';

const CRAFT_ITEMS = [
  {
    id: 'target',
    title: 'Target struct fix',
    problem: 'Freefall exited with "invalid type: string firefox, expected struct Target" because app names leaked into commands[].target.',
    solution: 'Moved app selection to top-level "app"; wire.target only serializes { x, y, display? } coordinates and { table, n } element refs.',
  },
  {
    id: 'frame',
    title: 'frame_seq mapping',
    problem: 'Windows actions returned no_frame_mapping even while screen capture was live.',
    solution: 'Attached frame_seq onto every individual WireCommand inside cmds[] and waited for the initial frame before dispatching.',
  },
  {
    id: 'privacy',
    title: 'controls_only privacy',
    problem: 'Full UI Automation dumps exposed Explorer filenames, sizes, OneDrive metadata, and sensitive window titles.',
    solution: 'Defaulted maple_freefall_inspect to controls_only (stripping values and content rows) with automatic sensitive-title redaction.',
  },
  {
    id: 'tools',
    title: 'Self-describing MCP',
    problem: 'AI clients chose dead-end legacy tools or unsupported ctrl+t shortcuts in Windows background mode.',
    solution: 'Added concise initialize instructions with working examples and trimmed HTTP tools/list to 52 clean tools (72 with dev writes).',
  },
];

export function HorizontalShowcase({ onPlayCue }: { onPlayCue?: (cue: TactileCue) => void }) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [craftId, setCraftId] = useState(CRAFT_ITEMS[0].id);
  const activeCraft = CRAFT_ITEMS.find(c => c.id === craftId) || CRAFT_ITEMS[0];

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ['start start', 'end end'],
  });

  // Damped follow so the rail glides instead of tracking every wheel tick.
  const smoothProgress = useSpring(scrollYProgress, { stiffness: 90, damping: 26, mass: 0.5, restDelta: 0.0005 });

  // Shift 3 panels horizontally (0% -> -66.666%)
  const trackX = useTransform(smoothProgress, [0, 1], ['0%', '-66.666%']);

  // Pause the film whenever it is off-screen (saves CPU for the scroll animation).
  const playerRef = useRef<PlayerRef | null>(null);
  const filmRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = filmRef.current;
    if (!el) return;
    const io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) playerRef.current?.play();
        else playerRef.current?.pause();
      }
    }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section ref={sectionRef} className="hscroll-section" id="showcase">
      <div className="hscroll-sticky">
        <div className="hscroll-top">
          <span className="eyebrow-dark">Showcase Reel · Scroll horizontally →</span>
          <span className="hscroll-hint">01 Film · 02 Playground · 03 Engineering</span>
        </div>

        <motion.div className="hscroll-track" style={{ x: trackX }}>
          {/* Panel 1: Remotion Product Film */}
          <div className="hscroll-panel">
            <div className="hscroll-panel-inner">
              <div className="hscroll-meta">
                <span className="hscroll-num">01 / FILM</span>
                <h3>Watch a real request flow.</h3>
                <p>12-second looping Remotion composition from prompt to verified Windows receipt.</p>
              </div>
              <div className="remotion-frame" data-cursor="WATCH" ref={filmRef}>
                <Player
                  ref={playerRef}
                  component={MapleProductFilm}
                  durationInFrames={MAPLE_FILM_DURATION}
                  compositionWidth={1280}
                  compositionHeight={680}
                  fps={MAPLE_FILM_FPS}
                  autoPlay
                  loop
                  controls
                  style={{ width: '100%', aspectRatio: '1280 / 680', display: 'block' }}
                />
              </div>
            </div>
          </div>

          {/* Panel 2: Interactive Bridge Playground */}
          <div className="hscroll-panel">
            <div className="hscroll-panel-inner">
              <div className="hscroll-meta">
                <span className="hscroll-num">02 / PLAYGROUND</span>
                <h3>Try the bridge live.</h3>
                <p>Click through task sync, Firefox background navigation, and enum-only media keys.</p>
              </div>
              <div className="hscroll-demo-wrap" data-cursor="CLICK">
                <HeroInteractiveDemo />
              </div>
            </div>
          </div>

          {/* Panel 3: Engineering Craft Fixes */}
          <div className="hscroll-panel">
            <div className="hscroll-panel-inner">
              <div className="hscroll-meta">
                <span className="hscroll-num">03 / CRAFT</span>
                <h3>Battle-tested on Windows.</h3>
                <p>Every sharp edge we hit during live ChatGPT Web runs is fixed in the bridge.</p>
              </div>
              <div className="craft-wrap craft-wrap-dark">
                <div className="craft-tabs" role="tablist">
                  {CRAFT_ITEMS.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={craftId === item.id}
                      className={`craft-tab ${craftId === item.id ? 'is-active' : ''}`}
                      onClick={() => {
                        setCraftId(item.id);
                        onPlayCue?.('tick');
                      }}
                    >
                      <span className="stage-tab-label">{item.title}</span>
                    </button>
                  ))}
                </div>
                <AnimatePresence mode="wait">
                  <motion.div
                    key={activeCraft.id}
                    className="craft-detail"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.22 }}
                  >
                    <div className="craft-col">
                      <h4>What broke live</h4>
                      <p>{activeCraft.problem}</p>
                    </div>
                    <div className="craft-col">
                      <h4>How Maple fixed it</h4>
                      <p>{activeCraft.solution}</p>
                    </div>
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
