# Pista — design system brief

## Product
Pista is a small, real-time Kanban for a software team (5–15 people) tracking app development. Spanish UI, column names in English (Backlog, Selected, Refinement, In Progress, Review, Done). Desktop first (1440px), fully usable on phones.

Key screens: board (main, used all day), card detail drawer (description, checklist, comments with @mentions and images, history), metrics, boards home, team/users, settings drawer, login.

Jobs to be done: see at a glance what is moving, what is stuck (blocked / late vs. expected working days), who owns what; move cards fast (drag, keyboard); talk inside the card.

## Card anatomy (must keep all of it)
Code (e.g. `APP-12`, monospace), type (Historia, Tarea, Spike, Defecto — each has its own color), title, labels, priority (4-bar signal: Urgente/Alta/Media/Baja), assignee avatar (initials on user color), age chip "N d" with state ok / warn / late, checklist "x/y", comment count, due date, blocked state with reason. Columns: name, count and WIP limit "3/5" (warn when reached, error when over), "+" add.
Board bar: board name + prefix, live presence avatars ("2 en el tablero"), connection state, search, type chips, "Mías", assignee filter, label filter, "Atrasadas N" filter, buttons Nueva tarjeta, Métricas, Configurar.
Top bar: Pista wordmark, Tableros, Equipo, notification bell with count, theme toggle (light/dark), user avatar.

## Approved direction (2026-11): "hoja de tiempos", neutral + forest green
Tokens live in web/src/styles.css. Light: bg #F3F4F1, surface #FFFFFF, ink #161A17, muted #5F665F, hairline #D9DDD6, rule #B9BFB6, accent #1D6B4F (text #1A6047, soft #E1EFE8). Dark (designed, not inverted): bg #121513, surface #1A1E1B, ink #E8ECE8, accent #5CC79A. Status: on time = petrol #1F6680 (so it never reads as the accent), warn #8F5400, late #B3261E. Fonts: Archivo (UI), Archivo Narrow uppercase (column heads, labels), IBM Plex Mono (codes, days, counts). Avatars: muted earthy tones. A first warm paper + clay palette was rejected by the user.

## Visual direction for the redesign (brief)
Goal: it must NOT look like a generic AI-generated SaaS. Avoid all of these:
- purple/indigo/blue brand gradients, glassmorphism, glow, soft big drop shadows on every card
- rounded-2xl pill-everything, emoji icons, "hero" headers, decorative blobs
- Inter / Plus Jakarta / Space Grotesk default-looking typography
- evenly-weighted gray cards on a gray background with nothing that draws the eye

Wanted: a tool with a point of view — like a well-made instrument or a printed race-track timing sheet ("pista" = track). Characteristics:
- Typography carries the identity: a characterful grotesk for UI and a monospace for codes, counts, days and times (tabular numbers). Tight, confident hierarchy.
- Restrained palette: warm neutral paper + near-black ink; ONE signal accent used sparingly (actions, focus, the current lane). Status colors (ok green, warn amber, late red) only for state, always with text.
- Structure from hairline rules and grid, not from shadows. Small radii (2–6px).
- Information-dense but calm; generous where it matters (card titles), compact elsewhere.
- Motion: quick (120–180ms), purposeful — card lift on drag, FLIP on remote moves, presence pulse.
- Dark mode is designed, not inverted.
- Accessibility: AA contrast, visible focus, never color-only state.
