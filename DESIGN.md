# Maple — Brand & UI Design Guide (`DESIGN.md`)

> Maple should feel like a **warm, calm desktop studio** — closer to *Craft*, *Notion*, *Claude*, and *Linear* than a harsh enterprise admin console. Every screen uses warm parchment surfaces, soft rounded geometry, whisper-light amber-tinted shadows, and generous breathing room.

---

## 1. Color Palette

### Light Mode — Warm Parchment
| Token | Value | Role |
|---|---|---|
| `--bg` | `#F6F1E9` | Main canvas (soft warm parchment) |
| `--surface` | `#FFFDF9` | Elevated cards, sidebar, topbar (warm ivory) |
| `--surface-subtle` | `#EFE9DF` | Hover states, nested fills, pills |
| `--surface-hover` | `#E8E0D4` | Active hover surfaces |
| `--border` | `rgba(60, 40, 20, 0.09)` | Hairline warm borders |
| `--border-strong` | `rgba(60, 40, 20, 0.16)` | Interactive control outlines |
| `--text` | `#1F1A17` | Primary ink (espresso charcoal) |
| `--text-secondary` | `#4E463F` | Secondary copy |
| `--text-muted` | `#6F655D` | Captions, metadata, helper text |
| `--accent` | `#D4511E` | Maple Ember (primary actions, active nav) |
| `--accent-hover` | `#B84014` | Primary hover |
| `--accent-soft` | `#FBECE4` | Active nav wash, warm highlights |

### Dark Mode — Smoked Cedar
| Token | Value | Role |
|---|---|---|
| `--bg` | `#141210` | Main canvas |
| `--surface` | `#1E1B18` | Elevated cards & chrome |
| `--surface-subtle` | `#28241F` | Nested fills & hover |
| `--border` | `rgba(255, 240, 220, 0.08)` | Hairline warm border |
| `--accent` | `#F06E3E` | Warm Ember Glow |

### Semantic States
- **Allow / Connected:** Forest `#1F7A3E` on `#EAF6EE` (dark: `#4ADE80` on `rgba(74, 222, 128, 0.12)`)
- **Ask / Warning:** Amber `#B4690E` on `#FDF3DF` (dark: `#F59E0B` on `rgba(245, 158, 11, 0.12)`)
- **Deny / Error:** Crimson `#B9271A` on `#FDECEA` (dark: `#F87171` on `rgba(248, 113, 113, 0.14)`)

---

## 2. Typography

- **Display / Headings:** `Plus Jakarta Sans` (`700` page titles, `600` card titles, tight `-0.02em` tracking)
- **Body / Controls:** `Public Sans` (`14px` base, `1.55` line height)
- **Code / Coordinates / IDs:** `JetBrains Mono` (`12px`, `tabular-nums`)
- **Labels:** Always **sentence case** (never tracked ALL-CAPS eyebrows).

---

## 3. Shape, Spacing & Elevation

- **Border Radii:** Generous and harmonious:
  - `--radius-sm: 8px` (inline tags, micro controls)
  - `--radius-md: 10px` (buttons, inputs, nav items)
  - `--radius-lg: 16px` (panels, cards)
  - `--radius-xl: 20px` (hero/cockpit cards)
  - Pills: `999px`
- **Soft Warm Elevation:**
  - `--shadow-sm: 0 1px 2px rgba(45, 30, 15, 0.04), 0 3px 10px rgba(45, 30, 15, 0.03)`
  - `--shadow-md: 0 4px 12px rgba(45, 30, 15, 0.06), 0 12px 28px rgba(45, 30, 15, 0.05)`
  - `--shadow-accent: 0 2px 6px rgba(212, 81, 30, 0.22)`
- **Spacing Rhythm:** `28px 36px` canvas padding, `24px` card padding, `20px` vertical gaps, centered `max-width: 1120px` measure.
- **Zero nested card-in-card borders:** Use `--surface-subtle` fills or hairline dividers inside cards.

---

## 4. Interaction & Motion

- Hover transitions use **specific properties** (`background-color`, `border-color`, `box-shadow`, `transform`) at `150ms–180ms ease` — never `transition: all`.
- Cockpit cards lift subtly on hover (`translateY(-1px)` + `--shadow-md`).
- Buttons have tactile active press (`translateY(0.5px)`).
- Every interactive element has an instant `:focus-visible` ring.
- All animations honor `@media (prefers-reduced-motion: reduce)`.
- Transient feedback uses bottom-right **auto-dismissing toasts** instead of layout-shifting top banners.

---

## 5. Voice & Copy

- Warm, direct, human — no jargon or internal error codes in headings.
- One clear primary action per card; secondary actions stay ghost/subtle.
- Never duplicate navigation (no cards directly above tabs repeating the same destinations).
