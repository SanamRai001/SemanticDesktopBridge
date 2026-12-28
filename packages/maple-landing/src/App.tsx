import { useState } from 'react';
import { Player } from '@remotion/player';
import { AnimatePresence, motion, MotionConfig, useScroll, useSpring } from 'motion/react';
import { HeroConstellation } from './components/HeroConstellation';
import { HeroInteractiveDemo } from './components/HeroInteractiveDemo';
import { TiltCard } from './components/TiltCard';
import { MAPLE_FILM_DURATION, MAPLE_FILM_FPS, MapleProductFilm } from './remotion/MapleProductFilm';

const REPO_URL = 'https://github.com/SanamRai001/SemanticDesktopBridge';
const QUICK_CMD = 'node .\\packages\\maple-gateway\\scripts\\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes';
const EASE_MAPLE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const SPRING_PILL = { type: 'spring' as const, stiffness: 460, damping: 36, mass: 0.7 };

const HEADLINE_WORDS = ['Give', 'AI', 'safe', 'control', 'of', 'your', 'Windows', 'PC.'];

const CLIENTS_MARQUEE = [
  'ChatGPT Web', 'Claude Code', 'Gemini CLI', 'DeepSeek', 'Codex',
  'Ollama', 'LM Studio', 'MCP SuperAssistant', 'Maple Extension'
];

const DENYLIST = [
  '1Password', 'Bitwarden', 'KeePassXC', 'Dashlane', 'LastPass',
  'cmd.exe', 'powershell.exe', 'pwsh', 'WindowsTerminal', 'regedit', 'taskmgr', 'mmc'
];

const CRAFT_ITEMS = [
  {
    id: 'target',
    title: 'Target struct fix',
    problem: 'Freefall exited with "invalid type: string firefox, expected struct Target" because Maple forwarded app names inside commands[].target.',
    solution: 'App selection moved to top-level "app"; wire.target only serializes { x, y, display? } coordinates, and element references serialize as { table, n }.'
  },
  {
    id: 'frame',
    title: 'frame_seq mapping',
    problem: 'Every Windows desktop action returned no_frame_mapping even when screen capture was live.',
    solution: 'Attached frame_seq onto every individual WireCommand inside cmds[] (not just the outer envelope) and waited for the first frame before dispatching.'
  },
  {
    id: 'privacy',
    title: 'controls_only privacy',
    problem: 'Full UI Automation dumps exposed Explorer filenames, file sizes, OneDrive metadata, and sensitive window titles.',
    solution: 'Defaulted maple_freefall_inspect to controls_only (stripping value fields and omitting content rows) with automatic sensitive-title redaction.'
  },
  {
    id: 'tools',
    title: 'Self-describing MCP',
    problem: 'AI clients kept picking dead-end legacy tools or attempting unsupported ctrl+t shortcuts in Windows background mode.',
    solution: 'Added concise initialize instructions with verified examples and filtered HTTP tools/list down to 63 clean, working tools.'
  }
];

export default function App() {
  const [copied, setCopied] = useState(false);
  const [craftId, setCraftId] = useState(CRAFT_ITEMS[0].id);

  const { scrollYProgress } = useScroll();
  const ribbonScaleX = useSpring(scrollYProgress, { stiffness: 180, damping: 28, restDelta: 0.001 });

  const activeCraft = CRAFT_ITEMS.find(c => c.id === craftId) || CRAFT_ITEMS[0];

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(QUICK_CMD);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="page">
        {/* Scroll Progress Ember Ribbon */}
        <motion.div className="scroll-ribbon" style={{ scaleX: ribbonScaleX }} aria-hidden="true" />

        <header className="site-nav">
          <div className="nav-inner">
            <a href="#" className="brand">
              <img src="/maple-logo.png" alt="Maple" />
              <span>Maple</span>
            </a>
            <nav className="nav-links" aria-label="Primary">
              <a href="#film">Demo</a>
              <a href="#features">Features</a>
              <a href="#security">Security</a>
              <a href="#quickstart">Quick Start</a>
            </nav>
            <motion.a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
            >
              GitHub
            </motion.a>
          </div>
        </header>

        <main>
          {/* 1. Hero with Drifting Warm Aurora + Kinetic Headline + Real Remotion Film */}
          <section className="hero hero-aurora" id="film">
            <div className="aurora-blob aurora-blob-a" aria-hidden="true" />
            <div className="aurora-blob aurora-blob-b" aria-hidden="true" />

            <div className="container hero-inner">
              <motion.div
                className="hero-badge"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, ease: EASE_MAPLE }}
              >
                <span className="hero-badge-dot" aria-hidden="true" />
                <span>v0.3.1 · Remotion-animated · Open-source MIT</span>
              </motion.div>

              <h1 className="kinetic-headline">
                {HEADLINE_WORDS.map((word, idx) => (
                  <span key={`${word}-${idx}`} className="word-mask">
                    <motion.span
                      className={`word-inner ${word === 'safe' || word === 'Windows' ? 'word-accent' : ''}`}
                      initial={{ y: '110%', opacity: 0 }}
                      animate={{ y: '0%', opacity: 1 }}
                      transition={{ duration: 0.55, delay: 0.04 + idx * 0.045, ease: EASE_MAPLE }}
                    >
                      {word}
                    </motion.span>
                  </span>
                ))}
              </h1>

              <motion.p
                className="hero-sub"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.34, ease: EASE_MAPLE }}
              >
                One loopback-only MCP Hub connecting ChatGPT, Claude, Gemini, DeepSeek, and local models to your desktop, tasks, repos, and media — with time-limited grants and zero unrestricted shell access.
              </motion.p>

              <motion.div
                className="hero-ctas"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.42, ease: EASE_MAPLE }}
              >
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.04 }}
                  whileTap={{ scale: 0.95 }}
                  className="btn btn-primary"
                  onClick={() => void handleCopy()}
                >
                  {copied ? 'Command copied ✓' : 'Copy Quick Start'}
                </motion.button>
                <motion.a
                  href={REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-ghost"
                  whileHover={{ x: 2 }}
                >
                  View on GitHub →
                </motion.a>
              </motion.div>

              {/* Interactive 3D Floating Constellation Hero Centerpiece */}
              <motion.div
                initial={{ opacity: 0, y: 24, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: 0.65, delay: 0.42, ease: EASE_MAPLE }}
              >
                <HeroConstellation />
              </motion.div>
            </div>
          </section>

          {/* 2. Infinite Supported Clients Marquee */}
          <div className="marquee-band" aria-label="Supported AI clients">
            <div className="marquee-track">
              {[...CLIENTS_MARQUEE, ...CLIENTS_MARQUEE].map((client, i) => (
                <span key={`${client}-${i}`} className="marquee-item">
                  {client}
                </span>
              ))}
            </div>
          </div>

          {/* 2b. Dedicated Remotion Film Showcase */}
          <section className="section" id="watch">
            <div className="container">
              <div className="section-head">
                <h2>Watch Maple in motion.</h2>
                <p>A 12-second looping Remotion film showing a real ChatGPT request flow from prompt to verified receipt.</p>
              </div>
              <motion.div
                className="remotion-frame"
                initial={{ opacity: 0, y: 24, scale: 0.98 }}
                whileInView={{ opacity: 1, y: 0, scale: 1 }}
                viewport={{ once: true, amount: 0.25 }}
                transition={{ duration: 0.55, ease: EASE_MAPLE }}
              >
                <Player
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
              </motion.div>
            </div>
          </section>

          {/* 3. Interactive Bridge Playground */}
          <section className="section">
            <div className="container">
              <div className="section-head">
                <h2>Try the bridge yourself.</h2>
                <p>Click through live task sync, Firefox actions, and enum-only media keys.</p>
              </div>
              <HeroInteractiveDemo />
            </div>
          </section>

          {/* 4. 3D Tilt Spotlight Bento Grid */}
          <section className="section" id="features" style={{ paddingTop: 12 }}>
            <div className="container">
              <div className="section-head">
                <h2>Everything your AI needs — nothing it shouldn’t touch.</h2>
                <p>Move your cursor across the cards for subtle 3D depth and warm spotlight tracking.</p>
              </div>

              <div className="bento-grid">
                <TiltCard className="bento-card is-wide">
                  <span className="bento-tag">Freefall Bridge</span>
                  <h3>Windows Desktop Control</h3>
                  <p>
                    Inspect open windows and interactive UI controls with a privacy-first <code>controls_only</code> default, launch apps safely via App Paths, and batch up to 20 guarded clicks, typing, scrolling, and plain keys.
                  </p>
                </TiltCard>

                <TiltCard className="bento-card">
                  <span className="bento-tag">My Maple</span>
                  <h3>Calm Daily Dashboard</h3>
                  <p>
                    Large, read-first cards for Today’s Focus, Objectives, and Tasks. Both ChatGPT and Maple’s Agent can read and add items live.
                  </p>
                </TiltCard>

                <TiltCard className="bento-card">
                  <span className="bento-tag">Multi-Repo</span>
                  <h3>Quick Space Grants</h3>
                  <p>
                    Discover local Git repos automatically and grant Rank 1–3 access across a whole workspace folder in one click, with protected-branch guards.
                  </p>
                </TiltCard>

                <TiltCard className="bento-card">
                  <span className="bento-tag">Media</span>
                  <h3>Playback Keys, FFmpeg &amp; CapCut</h3>
                  <p>
                    Enum-only Win32 media keys (play/pause, next, volume), bounded FFmpeg/FFprobe operations, and read-only CapCut draft inspection.
                  </p>
                </TiltCard>

                <TiltCard className="bento-card">
                  <span className="bento-tag">Self-Describing MCP</span>
                  <h3>Works on the First Try</h3>
                  <p>
                    Sends concise <code>initialize</code> instructions with exact examples and trims HTTP <code>tools/list</code> down to 63 clean, working tools.
                  </p>
                </TiltCard>
              </div>
            </div>
          </section>

          {/* 5. Dark Smoked Cedar Security Band + Counter-Scrolling Denylist Marquee */}
          <section className="security-band" id="security">
            <div className="container">
              <div className="section-head">
                <h2>Built to fail closed, never silently widen.</h2>
                <p>Even with All Safe Apps (*) enabled, high-risk surfaces stay permanently off-limits.</p>
              </div>
            </div>

            <div className="marquee-band marquee-dark" aria-label="Permanently blocked apps">
              <div className="marquee-track marquee-reverse">
                {[...DENYLIST, ...DENYLIST].map((app, i) => (
                  <span key={`${app}-${i}`} className="deny-pill marquee-deny">
                    ✕ {app}
                  </span>
                ))}
              </div>
            </div>

            <div className="container" style={{ marginTop: 32 }}>
              <div className="security-grid">
                <TiltCard dark className="security-card">
                  <h3>In-Memory Rank 3 Grants</h3>
                  <p>
                    Desktop control grants live strictly in RAM for 5–30 minutes and clear instantly on Revoke, Disconnect, Esc × 2, or restart.
                  </p>
                </TiltCard>
                <TiltCard dark className="security-card">
                  <h3>DPAPI Keys &amp; Scrubbed Receipts</h3>
                  <p>
                    Windows DPAPI protects saved credentials, sensitive window titles are redacted automatically, and typed text never appears in Action Receipts.
                  </p>
                </TiltCard>
              </div>
            </div>
          </section>

          {/* 6. Engineering Craft Tabs */}
          <section className="section">
            <div className="container">
              <div className="section-head">
                <h2>Battle-tested on real Windows apps.</h2>
                <p>Every sharp edge we hit during live ChatGPT Web testing is fixed right in the bridge.</p>
              </div>

              <div className="craft-wrap">
                <div className="craft-tabs" role="tablist">
                  {CRAFT_ITEMS.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={craftId === item.id}
                      className={`craft-tab ${craftId === item.id ? 'is-active' : ''}`}
                      onClick={() => setCraftId(item.id)}
                    >
                      {craftId === item.id && (
                        <motion.span
                          layoutId="craftTabPill"
                          className="craft-tab-bg"
                          transition={SPRING_PILL}
                        />
                      )}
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
                    transition={{ duration: 0.22, ease: EASE_MAPLE }}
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
          </section>

          {/* 7. Quick Start */}
          <section className="section" id="quickstart" style={{ paddingTop: 0 }}>
            <div className="container">
              <div className="quickstart-box">
                <h2>Start Maple in one command.</h2>
                <p>Requires Windows 10/11 and Node.js ≥ 22. Launches the Hub, OAuth proxy, Control API, and My Maple UI on 127.0.0.1.</p>
                <div className="cli-row">
                  <code>{QUICK_CMD}</code>
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.04 }}
                    whileTap={{ scale: 0.95 }}
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? 'Copied ✓' : 'Copy'}
                  </motion.button>
                </div>
              </div>
            </div>
          </section>
        </main>

        <footer className="site-footer">
          <div className="container footer-inner">
            <div className="brand">
              <img src="/maple-logo.png" alt="Maple" />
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
    </MotionConfig>
  );
}
