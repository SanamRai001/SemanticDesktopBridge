import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig
} from 'remotion';

const FONT_DISPLAY = "'Plus Jakarta Sans', -apple-system, sans-serif";
const FONT_SANS = "'Public Sans', -apple-system, sans-serif";
const FONT_MONO = "'JetBrains Mono', ui-monospace, monospace";

export const MAPLE_FILM_DURATION = 360; // 12s @ 30fps
export const MAPLE_FILM_FPS = 30;

export function MapleProductFilm() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Scene transitions (0..90 Prompt, 90..180 Security Gate, 180..270 Firefox, 270..360 Receipt+Sync)
  const s1Opacity = interpolate(frame, [0, 14, 78, 94], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const s2Opacity = interpolate(frame, [84, 100, 168, 184], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const s3Opacity = interpolate(frame, [174, 190, 258, 274], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const s4Opacity = interpolate(frame, [264, 280, 344, 359], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

  // Ambient floating orb drift
  const orbX = Math.sin(frame * 0.03) * 40;
  const orbY = Math.cos(frame * 0.025) * 24;

  // Scene 1 typewriter
  const promptFull = 'Open example.com in Firefox and add it to my tasks.';
  const typedCount = Math.floor(interpolate(frame, [12, 62], [0, promptFull.length], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  const s1Pop = spring({ frame: frame - 6, fps, config: { damping: 18, stiffness: 160 } });

  // Scene 2 gate pop + wire pulse
  const gatePop = spring({ frame: frame - 92, fps, config: { damping: 16, stiffness: 180 } });
  const pulsePct = interpolate(frame, [95, 145], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const denyBounce = spring({ frame: frame - 118, fps, config: { damping: 12, stiffness: 220 } });

  // Scene 3 cursor glide + click ripple + URL type + page load
  const cursorX = interpolate(frame, [186, 212, 224, 240], [340, 815, 815, 540], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const cursorY = interpolate(frame, [186, 212, 224, 240], [390, 148, 148, 210], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const rippleScale = interpolate(frame, [212, 228], [0.2, 2.2], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const rippleOpacity = interpolate(frame, [212, 228], [0.7, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const urlFull = 'https://example.com';
  const urlTyped = Math.floor(interpolate(frame, [224, 248], [0, urlFull.length], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  const pagePop = spring({ frame: frame - 246, fps, config: { damping: 18, stiffness: 170 } });

  // Scene 4 receipt + checkmark draw
  const s4CardPop = spring({ frame: frame - 270, fps, config: { damping: 17, stiffness: 170 } });
  const checkDraw = interpolate(frame, [296, 322], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

  // Timeline progress indicator (top bar)
  const timelinePct = (frame / MAPLE_FILM_DURATION) * 100;

  return (
    <AbsoluteFill
      style={{
        background: '#141210',
        fontFamily: FONT_SANS,
        color: '#f5f1ea',
        overflow: 'hidden'
      }}
    >
      {/* Drifting ambient ember glow */}
      <div
        style={{
          position: 'absolute',
          width: 680,
          height: 680,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(212,81,30,0.28) 0%, rgba(212,81,30,0.06) 45%, transparent 72%)',
          left: 300 + orbX,
          top: -120 + orbY,
          filter: 'blur(24px)'
        }}
      />
      <div
        style={{
          position: 'absolute',
          width: 520,
          height: 520,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(240,165,80,0.16) 0%, transparent 70%)',
          right: -60 - orbX * 0.6,
          bottom: -140 - orbY * 0.6,
          filter: 'blur(24px)'
        }}
      />

      {/* Subtle grid */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'linear-gradient(rgba(255,240,220,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,240,220,0.03) 1px, transparent 1px)',
          backgroundSize: '56px 56px'
        }}
      />

      {/* Progress hairline */}
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: 'rgba(255,255,255,0.06)' }}>
        <div style={{ height: '100%', width: `${timelinePct}%`, background: 'linear-gradient(90deg, #d4511e, #f59e0b)' }} />
      </div>

      {/* Top scene indicator */}
      <div
        style={{
          position: 'absolute',
          top: 28,
          left: 44,
          right: 44,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 15,
          color: '#a99f96',
          fontFamily: FONT_MONO
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#4ade80' }} />
          <span>maple-hub · 127.0.0.1:47821</span>
        </div>
        <span>
          {frame < 90 ? '01 / PROMPT' : frame < 180 ? '02 / RANK 3 GATE' : frame < 270 ? '03 / FREEFALL ACTION' : '04 / RECEIPT & SYNC'}
        </span>
      </div>

      {/* SCENE 1: Prompt Arrives */}
      <AbsoluteFill style={{ opacity: s1Opacity, justifyContent: 'center', alignItems: 'center', padding: 64 }}>
        <div
          style={{
            transform: `scale(${0.92 + s1Pop * 0.08}) translateY(${(1 - s1Pop) * 28}px)`,
            width: '100%',
            maxWidth: 860,
            background: '#1e1b18',
            border: '1px solid rgba(255,240,220,0.12)',
            borderRadius: 28,
            padding: '44px 48px',
            boxShadow: '0 24px 64px rgba(0,0,0,0.45)'
          }}
        >
          <div style={{ fontSize: 15, color: '#f49972', fontFamily: FONT_MONO, marginBottom: 18 }}>
            ChatGPT Web → Maple Tunnel
          </div>
          <div style={{ fontFamily: FONT_DISPLAY, fontSize: 42, fontWeight: 700, lineHeight: 1.2, letterSpacing: '-0.025em', minHeight: 104 }}>
            “{promptFull.slice(0, typedCount)}
            <span style={{ color: '#f06e3e', opacity: Math.floor(frame / 8) % 2 === 0 ? 1 : 0 }}>|</span>”
          </div>
        </div>
      </AbsoluteFill>

      {/* SCENE 2: Policy & Rank 3 Gate */}
      <AbsoluteFill style={{ opacity: s2Opacity, justifyContent: 'center', alignItems: 'center', padding: 64 }}>
        <div style={{ width: '100%', maxWidth: 960, display: 'flex', flexDirection: 'column', gap: 28 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24 }}>
            <div style={{ padding: '20px 26px', borderRadius: 20, background: '#1e1b18', border: '1px solid rgba(255,240,220,0.12)', fontFamily: FONT_MONO, fontSize: 18 }}>
              chatgpt-tunnel
            </div>

            {/* Animated wire */}
            <div style={{ flex: 1, height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.08)', position: 'relative', overflow: 'hidden' }}>
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${pulsePct * 100}%`,
                  background: 'linear-gradient(90deg, #d4511e, #4ade80)'
                }}
              />
            </div>

            <div
              style={{
                transform: `scale(${0.86 + gatePop * 0.14})`,
                padding: '22px 30px',
                borderRadius: 22,
                background: 'rgba(31,122,62,0.18)',
                border: '1px solid rgba(74,222,128,0.45)',
                color: '#86efac',
                fontFamily: FONT_DISPLAY,
                fontSize: 22,
                fontWeight: 700
              }}
            >
              Rank 3 Grant Active ✓
            </div>
          </div>

          <div style={{ display: 'flex', gap: 18, justifyContent: 'center', transform: `translateY(${(1 - denyBounce) * 18}px)` }}>
            {['cmd.exe', 'powershell.exe', '1Password', 'Bitwarden'].map(name => (
              <div
                key={name}
                style={{
                  padding: '12px 20px',
                  borderRadius: 999,
                  background: 'rgba(248,113,113,0.14)',
                  border: '1px solid rgba(248,113,113,0.35)',
                  color: '#fca5a5',
                  fontFamily: FONT_MONO,
                  fontSize: 16,
                  textDecoration: 'line-through'
                }}
              >
                ✕ {name}
              </div>
            ))}
          </div>
          <div style={{ textAlign: 'center', color: '#a99f96', fontSize: 19 }}>
            Shells &amp; password managers stay permanently blocked — even under All Safe Apps (*).
          </div>
        </div>
      </AbsoluteFill>

      {/* SCENE 3: Firefox Live Clicks */}
      <AbsoluteFill style={{ opacity: s3Opacity, justifyContent: 'center', alignItems: 'center', padding: 60 }}>
        <div
          style={{
            width: 960,
            height: 460,
            background: '#faf7f2',
            color: '#1f1a17',
            borderRadius: 26,
            overflow: 'hidden',
            boxShadow: '0 28px 80px rgba(0,0,0,0.55)',
            position: 'relative'
          }}
        >
          {/* Browser chrome */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 22px', background: '#efe9df', borderBottom: '1px solid rgba(60,40,20,0.1)' }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <span style={{ width: 12, height: 12, borderRadius: '50%', background: '#d6cfc2' }} />
              <span style={{ width: 12, height: 12, borderRadius: '50%', background: '#d6cfc2' }} />
              <span style={{ width: 12, height: 12, borderRadius: '50%', background: '#d6cfc2' }} />
            </div>
            <div style={{ flex: 1, background: '#fffdf9', borderRadius: 999, padding: '10px 20px', fontFamily: FONT_MONO, fontSize: 17, border: '1px solid rgba(60,40,20,0.12)' }}>
              {urlFull.slice(0, urlTyped) || 'Search or enter address…'}
            </div>
            <div style={{ width: 34, height: 34, borderRadius: 10, background: '#d4511e', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, fontWeight: 700 }}>
              +
            </div>
          </div>

          {/* Page content */}
          <div style={{ padding: '64px 72px', transform: `translateY(${(1 - pagePop) * 20}px)`, opacity: pagePop }}>
            <div style={{ fontFamily: FONT_DISPLAY, fontSize: 48, fontWeight: 800, letterSpacing: '-0.03em' }}>
              Example Domain
            </div>
            <p style={{ fontSize: 21, color: '#4e463f', marginTop: 14, maxWidth: 640, lineHeight: 1.5 }}>
              Opened live on Windows 11 via <code style={{ fontFamily: FONT_MONO, color: '#d4511e' }}>maple_freefall_act</code> — 4/4 background commands completed.
            </p>
          </div>

          {/* Ripple */}
          {frame >= 212 && frame <= 230 && (
            <div
              style={{
                position: 'absolute',
                left: cursorX - 24,
                top: cursorY - 24,
                width: 48,
                height: 48,
                borderRadius: '50%',
                border: '3px solid #d4511e',
                transform: `scale(${rippleScale})`,
                opacity: rippleOpacity
              }}
            />
          )}

          {/* Animated cursor */}
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            style={{
              position: 'absolute',
              left: cursorX,
              top: cursorY,
              filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.3))'
            }}
          >
            <path d="M5 3l14 9-6.5 1.5L9 20 5 3z" fill="#1f1a17" stroke="#fff" strokeWidth="2" />
          </svg>
        </div>
      </AbsoluteFill>

      {/* SCENE 4: Receipt & My Maple Sync */}
      <AbsoluteFill style={{ opacity: s4Opacity, justifyContent: 'center', alignItems: 'center', padding: 64 }}>
        <div
          style={{
            transform: `scale(${0.92 + s4CardPop * 0.08})`,
            width: '100%',
            maxWidth: 860,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 24
          }}
        >
          <div style={{ background: '#1e1b18', border: '1px solid rgba(255,240,220,0.14)', borderRadius: 24, padding: 34 }}>
            <div style={{ fontFamily: FONT_MONO, fontSize: 14, color: '#4ade80', marginBottom: 14 }}>ACTION RECEIPT · VERIFIED</div>
            <div style={{ fontFamily: FONT_MONO, fontSize: 17, lineHeight: 1.85, color: '#e4ddd3' }}>
              id: rcp_5cc4dedf…{'\n'}
              app: firefox{'\n'}
              steps: 4 / 4 OK{'\n'}
              secrets: [scrubbed]
            </div>
          </div>

          <div style={{ background: '#fffdf9', color: '#1f1a17', borderRadius: 24, padding: 34, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 18 }}>
            <div style={{ fontFamily: FONT_MONO, fontSize: 14, color: '#6f655d' }}>MY MAPLE · SYNCED</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#d4511e', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.5l4.5 4.5L19 7.5" strokeDasharray="24" strokeDashoffset={checkDraw * 24} />
                </svg>
              </div>
              <div style={{ fontFamily: FONT_DISPLAY, fontSize: 22, fontWeight: 700, lineHeight: 1.3 }}>
                Open example.com in Firefox
              </div>
            </div>
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
