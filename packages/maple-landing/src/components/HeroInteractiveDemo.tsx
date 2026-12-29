import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

type DemoTab = 'workspace' | 'desktop' | 'media';

const EASE_MAPLE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const SPRING_PILL = { type: 'spring' as const, stiffness: 460, damping: 36, mass: 0.7 };

const TABS: Array<{ id: DemoTab; label: string }> = [
  { id: 'workspace', label: 'My Maple Sync' },
  { id: 'desktop', label: 'Firefox Action' },
  { id: 'media', label: 'Media Keys' }
];

export function HeroInteractiveDemo() {
  const [tab, setTab] = useState<DemoTab>('workspace');
  const [tasks, setTasks] = useState([
    { id: '1', text: 'Ship Maple v0.3.1 release notes', done: false },
    { id: '2', text: 'Review Firefox click coordinates', done: true },
    { id: '3', text: 'Record 20-second demo GIF', done: false }
  ]);
  const [playing, setPlaying] = useState(true);

  function toggleTask(id: string) {
    setTasks(prev => prev.map(t => (t.id === id ? { ...t, done: !t.done } : t)));
  }

  return (
    <div className="hero-stage">
      <div className="hero-stage-bar">
        <div className="stage-brand">
          <img src={`${import.meta.env.BASE_URL}maple-logo.png`} alt="" className="stage-logo" />
          <span>Live bridge preview</span>
        </div>
        <div className="stage-tabs" role="tablist" aria-label="Interactive preview">
          {TABS.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`stage-tab ${tab === item.id ? 'is-active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {tab === item.id && (
                <motion.span
                  layoutId="heroStagePill"
                  className="stage-tab-bg"
                  transition={SPRING_PILL}
                />
              )}
              <span className="stage-tab-label">{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="hero-stage-body">
        <AnimatePresence mode="wait">
          {tab === 'workspace' && (
            <motion.div
              key="workspace"
              className="stage-split"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.28, ease: EASE_MAPLE }}
            >
              <div className="stage-pane stage-pane-call">
                <div className="pane-label">ChatGPT Web → Maple Hub</div>
                <div className="pane-prompt">
                  “Add <strong>Record 20-second demo GIF</strong> to my tasks for today.”
                </div>
                <div className="pane-code">
                  <span className="tok-key">tool</span> maple_personal_upsert_task{'\n'}
                  <span className="tok-key">args</span> {'{ "title": "Record 20-second demo GIF", "priority": "p1" }'}{'\n'}
                  <span className="tok-ok">status</span> VERIFIED · receipt rcp_8a21…
                </div>
              </div>

              <div className="stage-pane stage-pane-ui">
                <div className="pane-label">My Maple (click to toggle)</div>
                <div className="demo-task-list">
                  {tasks.map(t => (
                    <motion.button
                      key={t.id}
                      type="button"
                      layout
                      whileTap={{ scale: 0.98 }}
                      className={`demo-task-row ${t.done ? 'is-done' : ''}`}
                      onClick={() => toggleTask(t.id)}
                    >
                      <span className={`demo-check ${t.done ? 'is-checked' : ''}`}>
                        {t.done && (
                          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <motion.path
                              d="M2.5 6.2 5 8.6 9.5 3.5"
                              initial={{ pathLength: 0 }}
                              animate={{ pathLength: 1 }}
                              transition={{ duration: 0.22, ease: EASE_MAPLE }}
                            />
                          </svg>
                        )}
                      </span>
                      <span>{t.text}</span>
                    </motion.button>
                  ))}
                </div>
              </div>
            </motion.div>
          )}

          {tab === 'desktop' && (
            <motion.div
              key="desktop"
              className="stage-split"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.28, ease: EASE_MAPLE }}
            >
              <div className="stage-pane stage-pane-call">
                <div className="pane-label">Freefall Bridge · Rank 3 Grant</div>
                <div className="pane-code">
                  <span className="tok-key">tool</span> maple_freefall_act{'\n'}
                  <span className="tok-key">app</span>  "firefox" (background mode){'\n'}
                  <span className="tok-key">cmds</span> [{'\n'}
                  {'  '}{'{ "line": "click 1480 28" },'}{'\n'}
                  {'  '}{'{ "line": "click 870 80", "delay_ms": 250 },'}{'\n'}
                  {'  '}{'{ "line": "type https://example.com" },'}{'\n'}
                  {'  '}{'{ "line": "key enter" }'}{'\n'}
                  ]{'\n'}
                  <span className="tok-ok">done</span> 4/4 · receipt rcp_5cc4…
                </div>
              </div>

              <div className="stage-pane stage-pane-ui">
                <div className="pane-label">Verified Outcome</div>
                <div className="demo-browser-mock">
                  <div className="demo-browser-top">
                    <span className="demo-tab-active">Example Domain</span>
                    <span className="demo-url">https://example.com</span>
                  </div>
                  <div className="demo-browser-page">
                    <strong>Example Domain</strong>
                    <p>Opened by ChatGPT via Maple Freefall without touching your shells or passwords.</p>
                  </div>
                </div>
              </div>
            </motion.div>
          )}

          {tab === 'media' && (
            <motion.div
              key="media"
              className="stage-split"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.28, ease: EASE_MAPLE }}
            >
              <div className="stage-pane stage-pane-call">
                <div className="pane-label">Enum-Only Win32 Media Keys</div>
                <div className="pane-code">
                  <span className="tok-key">tool</span> maple_media_control{'\n'}
                  <span className="tok-key">args</span> {`{ "action": "${playing ? 'play_pause' : 'play_pause'}" }`}{'\n'}
                  <span className="tok-key">exec</span> shell: false · zero interpolation{'\n'}
                  <span className="tok-ok">safe</span> gated by Desktop Control grant
                </div>
              </div>

              <div className="stage-pane stage-pane-ui demo-media-ui">
                <div className="pane-label">Interactive Media State</div>
                <div className="demo-player">
                  <div>
                    <div className="demo-track-title">Lo-Fi Focus Session</div>
                    <div className="demo-track-sub">{playing ? 'Playing on Windows' : 'Paused'}</div>
                  </div>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.92 }}
                    className="btn btn-primary"
                    onClick={() => setPlaying(v => !v)}
                  >
                    {playing ? 'Pause' : 'Play'}
                  </motion.button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
