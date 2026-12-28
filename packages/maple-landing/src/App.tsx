import { useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig, useScroll, useTransform } from 'motion/react';
import { HeroInteractiveDemo } from './components/HeroInteractiveDemo';
import { SpotlightCard } from './components/SpotlightCard';

const REPO_URL = 'https://github.com/SanamRai001/SemanticDesktopBridge';
const QUICK_CMD = 'node .\\packages\\maple-gateway\\scripts\\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes';
const EASE_MAPLE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const SPRING_PILL = { type: 'spring' as const, stiffness: 460, damping: 36, mass: 0.7 };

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
  const heroRef = useRef<HTMLElement | null>(null);

  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start']
  });
  const stageY = useTransform(scrollYProgress, [0, 1], [0, -28]);
  const stageScale = useTransform(scrollYProgress, [0, 1], [1, 0.985]);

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
        <header className="site-nav">
          <div className="nav-inner">
            <a href="#" className="brand">
              <img src="/maple-logo.png" alt="Maple" />
              <span>Maple</span>
            </a>
            <nav className="nav-links" aria-label="Primary">
              <a href="#how">How it works</a>
              <a href="#features">Features</a>
              <a href="#security">Security</a>
              <a href="#quickstart">Quick Start</a>
            </nav>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn btn-sm">
              GitHub
            </a>
          </div>
        </header>

        <main>
          {/* 1. Hero Stage */}
          <section className="hero" ref={heroRef}>
            <div className="container">
              <motion.div
                className="hero-badge"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASE_MAPLE }}
              >
                <span className="hero-badge-dot" aria-hidden="true" />
                <span>v0.3.1 · Open-source MIT · Windows &amp; MCP</span>
              </motion.div>

              <motion.h1
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.05, ease: EASE_MAPLE }}
              >
                Give AI safe control of your Windows PC.
              </motion.h1>

              <motion.p
                className="hero-sub"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.1, ease: EASE_MAPLE }}
              >
                One loopback-only MCP Hub connecting ChatGPT, Claude, Gemini, DeepSeek, and local models to your desktop, tasks, repos, and media — with time-limited grants and zero unrestricted shell access.
              </motion.p>

              <motion.div
                className="hero-ctas"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.15, ease: EASE_MAPLE }}
              >
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  className="btn btn-primary"
                  onClick={() => void handleCopy()}
                >
                  {copied ? 'Command copied ✓' : 'Copy Quick Start'}
                </motion.button>
                <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn btn-ghost">
                  View on GitHub →
                </a>
              </motion.div>

              <motion.div
                style={{ y: stageY, scale: stageScale }}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.18, ease: EASE_MAPLE }}
              >
                <HeroInteractiveDemo />
              </motion.div>
            </div>
          </section>

          {/* 2. Three-Step Story */}
          <section className="section" id="how">
            <div className="container">
              <div className="section-head">
                <h2>From chat window to real Windows work in 3 steps.</h2>
                <p>No fragile scripts, no plaintext tokens, no permanent root access.</p>
              </div>
              <div className="story-grid">
                {[
                  {
                    num: '01',
                    title: 'Connect once',
                    desc: 'Save your tunnel key with Windows DPAPI, or point MCP SuperAssistant and local stdio clients to 127.0.0.1.'
                  },
                  {
                    num: '02',
                    title: 'Grant only what’s safe',
                    desc: 'Enable All Safe Apps (*) or specific repos for 5–30 minutes in RAM. Revoke in one click or press Esc twice.'
                  },
                  {
                    num: '03',
                    title: 'Watch it act with receipts',
                    desc: 'Every task update, UI click, and media action logs an honest Action Receipt with typed text scrubbed.'
                  }
                ].map((step, idx) => (
                  <motion.div
                    key={step.num}
                    className="story-card"
                    initial={{ opacity: 0, y: 18 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, amount: 0.3 }}
                    transition={{ duration: 0.45, delay: idx * 0.08, ease: EASE_MAPLE }}
                  >
                    <span className="story-num">{step.num}</span>
                    <h3>{step.title}</h3>
                    <p>{step.desc}</p>
                  </motion.div>
                ))}
              </div>
            </div>
          </section>

          {/* 3. Spotlight Bento Grid */}
          <section className="section" id="features" style={{ paddingTop: 24 }}>
            <div className="container">
              <div className="section-head">
                <h2>Everything your AI needs — nothing it shouldn’t touch.</h2>
                <p>Designed around real daily workflows on Windows 10/11.</p>
              </div>

              <div className="bento-grid">
                <SpotlightCard className="bento-card is-wide">
                  <span className="bento-tag">Freefall Bridge</span>
                  <h3>Windows Desktop Control</h3>
                  <p>
                    Inspect open windows and interactive UI controls with a privacy-first <code>controls_only</code> default, launch apps safely via App Paths, and batch up to 20 guarded clicks, typing, scrolling, and plain keys.
                  </p>
                </SpotlightCard>

                <SpotlightCard className="bento-card">
                  <span className="bento-tag">My Maple</span>
                  <h3>Calm Daily Dashboard</h3>
                  <p>
                    Large, read-first cards for Today’s Focus, Objectives, and Tasks. Both ChatGPT and Maple’s Agent can read and add items live.
                  </p>
                </SpotlightCard>

                <SpotlightCard className="bento-card">
                  <span className="bento-tag">Multi-Repo</span>
                  <h3>Quick Space Grants</h3>
                  <p>
                    Discover local Git repos automatically and grant Rank 1–3 access across a whole workspace folder in one click, with protected-branch guards.
                  </p>
                </SpotlightCard>

                <SpotlightCard className="bento-card">
                  <span className="bento-tag">Media</span>
                  <h3>Playback Keys, FFmpeg &amp; CapCut</h3>
                  <p>
                    Enum-only Win32 media keys (play/pause, next, volume), bounded FFmpeg/FFprobe operations, and read-only CapCut draft inspection.
                  </p>
                </SpotlightCard>

                <SpotlightCard className="bento-card">
                  <span className="bento-tag">Self-Describing MCP</span>
                  <h3>Works on the First Try</h3>
                  <p>
                    Sends concise <code>initialize</code> instructions with exact examples and trims HTTP <code>tools/list</code> down to 63 clean, working tools.
                  </p>
                </SpotlightCard>
              </div>
            </div>
          </section>

          {/* 4. Dramatic Smoked Cedar Security Band */}
          <section className="security-band" id="security">
            <div className="container">
              <div className="section-head">
                <h2>Built to fail closed, never silently widen.</h2>
                <p>Even with All Safe Apps (*) enabled, high-risk surfaces stay permanently off-limits.</p>
              </div>

              <div className="security-grid">
                <SpotlightCard dark className="security-card">
                  <h3>Permanent Hard-Coded Denylist</h3>
                  <p>
                    Password managers, shells, and Windows admin tools are always blocked at the adapter layer — never overridable by a prompt or grant.
                  </p>
                  <div className="denylist-pills">
                    {DENYLIST.map(app => (
                      <span key={app} className="deny-pill">{app}</span>
                    ))}
                  </div>
                </SpotlightCard>

                <SpotlightCard dark className="security-card">
                  <h3>In-Memory Grants &amp; Honest Receipts</h3>
                  <p>
                    Rank 3 desktop control grants live strictly in RAM for 5–30 minutes and clear instantly on Revoke, Disconnect, Esc × 2, or restart.
                    Sensitive window titles are redacted, DPAPI protects saved keys, and typed text is never written into Action Receipts.
                  </p>
                </SpotlightCard>
              </div>
            </div>
          </section>

          {/* 5. Engineering Craft Tabs */}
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

          {/* 6. Quick Start */}
          <section className="section" id="quickstart" style={{ paddingTop: 0 }}>
            <div className="container">
              <div className="quickstart-box">
                <h2>Start Maple in one command.</h2>
                <p>Requires Windows 10/11 and Node.js ≥ 22. Launches the Hub, OAuth proxy, Control API, and My Maple UI on 127.0.0.1.</p>
                <div className="cli-row">
                  <code>{QUICK_CMD}</code>
                  <motion.button
                    type="button"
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

        {/* 7. Editorial Footer */}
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
