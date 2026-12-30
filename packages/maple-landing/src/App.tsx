/// <reference types="vite/client" />
import { Suspense, lazy, useState } from 'react';
import { motion, MotionConfig, useScroll, useSpring } from 'motion/react';
import { InteractiveHeroStage } from './components/InteractiveHeroStage';
import { MagneticCursor } from './components/MagneticCursor';
import { SceneBeat, ScrubReveal } from './components/SceneBeats';
import { ShieldLab } from './components/ShieldLab';
import { SmoothScroll } from './components/SmoothScroll';
import { playTactileCue, type TactileCue } from './lib/tactileSound';

// Heavy dependencies (Three.js, Remotion) load as separate chunks.
const WebGLCanvas = lazy(() => import('./components/WebGLCanvas'));
const HorizontalShowcase = lazy(() =>
  import('./components/HorizontalShowcase').then(m => ({ default: m.HorizontalShowcase }))
);

const REPO_URL = 'https://github.com/SanamRai001/SemanticDesktopBridge';
const QUICK_CMD = 'node .\\packages\\maple-gateway\\scripts\\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes';

const CLIENTS_MARQUEE = [
  'ChatGPT Web', 'Claude Code', 'Gemini CLI', 'DeepSeek', 'Codex',
  'Ollama', 'LM Studio', 'MCP SuperAssistant', 'Maple Extension'
];

const DENYLIST = [
  '1Password', 'Bitwarden', 'KeePassXC', 'Dashlane', 'LastPass',
  'cmd.exe', 'powershell.exe', 'pwsh', 'WindowsTerminal', 'regedit', 'taskmgr', 'mmc'
];

export default function App() {
  const [copied, setCopied] = useState(false);
  const [soundOn, setSoundOn] = useState(false);

  const { scrollYProgress } = useScroll();
  const ribbonScaleX = useSpring(scrollYProgress, { stiffness: 180, damping: 28, restDelta: 0.001 });

  function playCue(cue: TactileCue) {
    playTactileCue(cue, soundOn);
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(QUICK_CMD);
      setCopied(true);
      playCue('check');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <SmoothScroll>
        {/* Persistent Real-Time 3D WebGL + Custom GLSL Fluid Shader Stage */}
        <Suspense fallback={<div className="webgl-fallback" aria-hidden="true" />}>
          <WebGLCanvas />
        </Suspense>

        {/* Magnetic Velocity-Responsive Cursor (auto-disabled on touch / reduced motion) */}
        <MagneticCursor />

        <div className="experience-layer">
          {/* Scroll Progress Ember Ribbon */}
          <motion.div className="scroll-ribbon" style={{ scaleX: ribbonScaleX }} aria-hidden="true" />

          {/* Quiet Floating Minimal Chrome */}
          <header className="lux-nav">
            <a href="#" className="lux-brand" data-cursor="TOP">
              <img src={`${import.meta.env.BASE_URL}maple-logo.png`} alt="Maple" />
              <span>Maple</span>
            </a>

            <nav className="lux-nav-links" aria-label="Primary">
              <a href="#chapters">Story</a>
              <a href="#lab">Shield Lab</a>
              <a href="#showcase">Showcase</a>
              <a href="#quickstart">Start</a>
            </nav>

            <div className="lux-nav-actions">
              <button
                type="button"
                className={`sound-toggle ${soundOn ? 'is-on' : ''}`}
                aria-label={soundOn ? 'Mute tactile sound cues' : 'Enable tactile sound cues'}
                aria-pressed={soundOn}
                data-cursor={soundOn ? 'MUTE' : 'SOUND'}
                onClick={() => {
                  const next = !soundOn;
                  setSoundOn(next);
                  playTactileCue('tick', next);
                }}
              >
                {soundOn ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11 5L6 9H2v6h4l5 4V5z" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11 5L6 9H2v6h4l5 4V5z" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                )}
              </button>
              <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn btn-sm" data-cursor="CODE">
                GitHub
              </a>
            </div>
          </header>

          <main>
            {/* 1. Interactive Zero-Overlap Full-Viewport Hero Stage */}
            <InteractiveHeroStage
              copied={copied}
              onCopy={() => void handleCopy()}
              onPlayCue={playCue}
            />

            {/* 2. Translucent Marquee Strip */}
            <div className="lux-marquee" aria-label="Supported AI clients">
              <div className="marquee-track">
                {[...CLIENTS_MARQUEE, ...CLIENTS_MARQUEE].map((client, i) => (
                  <span key={`${client}-${i}`} className="lux-marquee-item">
                    {client}
                  </span>
                ))}
              </div>
            </div>

            {/* 3. Scroll-scrubbed camera chapters: the 3D core flies behind the text */}
            <div id="chapters" className="lux-chapters">
              <SceneBeat variant="left">
                <span className="eyebrow-dark">01 · Connect Once</span>
                <h2>Every AI client speaks to one local core.</h2>
                <p>
                  Loopback OAuth (<code>127.0.0.1:47821</code>) with concise self-describing instructions and 52 clean HTTP tools (72 with dev writes). No dead legacy endpoints.
                </p>
              </SceneBeat>

              <SceneBeat variant="right">
                <span className="eyebrow-dark">02 · Rank 3 Shield</span>
                <h2>Built to fail closed, never silently widen.</h2>
                <p>
                  Desktop control grants live strictly in RAM for 5–30 minutes and evaporate on Revoke, Disconnect, or Esc × 2. High-risk surfaces stay permanently blocked.
                </p>
                <div className="denylist-pills" style={{ marginTop: 18 }}>
                  {DENYLIST.slice(0, 7).map(app => (
                    <span key={app} className="deny-pill">✕ {app}</span>
                  ))}
                </div>
              </SceneBeat>

              <SceneBeat variant="rise">
                <span className="eyebrow-dark">03 · Privacy-First Action</span>
                <h2>Controls only. Scrubbed receipts.</h2>
                <p>
                  UI Automation defaults to <code>controls_only</code> so unrelated filenames and sensitive titles stay private. Typed text is never logged.
                </p>
              </SceneBeat>
            </div>

            {/* 4. Interactive Playable Physics Shield Lab */}
            <ShieldLab onPlayCue={playCue} />

            {/* 5. Scroll-Pinned Horizontal Showcase (Film + Playground + Engineering) */}
            <Suspense fallback={<div style={{ minHeight: '100vh' }} />}>
              <HorizontalShowcase onPlayCue={playCue} />
            </Suspense>

            {/* 6. Quick Start & Close */}
            <section className="lux-quickstart" id="quickstart">
              <div className="container">
                <ScrubReveal className="lux-qs-box">
                  <span className="eyebrow-dark">Start Locally</span>
                  <h2>Launch Maple in one command.</h2>
                  <p>Windows 10/11 · Node.js ≥ 22 · Runs completely on 127.0.0.1 with DPAPI-protected keys.</p>
                  <div className="cli-row">
                    <code>{QUICK_CMD}</code>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      data-cursor="COPY"
                      onClick={() => void handleCopy()}
                    >
                      {copied ? 'Copied ✓' : 'Copy'}
                    </button>
                  </div>
                </ScrubReveal>
              </div>
            </section>
          </main>

          <footer className="lux-footer">
            <div className="container footer-inner">
              <div className="lux-brand">
                <img src={`${import.meta.env.BASE_URL}maple-logo.png`} alt="Maple" />
                <span>Maple</span>
              </div>
              <div className="footer-links">
                <a href={`${REPO_URL}#readme`} target="_blank" rel="noreferrer">Documentation</a>
                <a href={`${REPO_URL}/blob/main/DESIGN.md`} target="_blank" rel="noreferrer">Design Guide</a>
                <a href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">MIT License</a>
                <a href={REPO_URL} target="_blank" rel="noreferrer">GitHub</a>
              </div>
            </div>
          </footer>
        </div>
      </SmoothScroll>
    </MotionConfig>
  );
}
