import { useCallback, useState } from 'react';
import { motion } from 'motion/react';
import { CursorLitHeadline } from './CursorLitHeadline';
import type { TactileCue } from '../lib/tactileSound';

export function InteractiveHeroStage({
  onCopy,
  copied,
  onPlayCue,
}: {
  onCopy: () => void;
  copied: boolean;
  onPlayCue: (cue: TactileCue) => void;
}) {
  const [gusts, setGusts] = useState(0);

  const sendGust = useCallback(() => {
    setGusts(g => g + 1);
    onPlayCue('tick');
    window.dispatchEvent(new Event('maple-shader-pulse'));
  }, [onPlayCue]);

  return (
    <section className="hero-stage-v2" id="top">
      <div className="hv2-top">
        <CursorLitHeadline />
        <p className="hv2-sub">
          A loopback-only bridge that lets ChatGPT, Claude and local models operate your Windows PC, and never your shell.
        </p>
      </div>

      <div className="hv2-desk" aria-label="Maple leaf, moved by the wind you make">
        {/* Transparent hit area over the 3D leaf; the leaf itself lives in the WebGL scene */}
        <motion.button
          id="hero-core"
          type="button"
          className="hv2-core-hit"
          data-cursor="GUST"
          aria-label="Send a gust of wind to the Maple leaf"
          onClick={sendGust}
          whileTap={{ scale: 0.96 }}
        >
          <span className="hv2-core-cap">
            {gusts === 0 ? 'Move your cursor. The leaf rides the wind you make.' : `Gust ${gusts} sent. Try a fast flick.`}
          </span>
        </motion.button>
      </div>

      <div className="hv2-bottom">
        <motion.button
          type="button"
          className="btn btn-primary"
          data-cursor="COPY"
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.94 }}
          onClick={onCopy}
        >
          {copied ? 'Command copied ✓' : 'Copy Quick Start'}
        </motion.button>
        <motion.a href="#lab" className="btn" data-cursor="PLAY" whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.95 }}>
          Open Shield Lab ↓
        </motion.a>
      </div>
    </section>
  );
}
