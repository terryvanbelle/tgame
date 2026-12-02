# Terry's Game (`tgame`) — Design Document v1

> **Status:** Draft v1  
> **Working Title:** Terry's Game (`tgame`) — final name TBD  
> **Stack:** TypeScript (Node.js server + thin HTML5 browser client)

---

## 1. Vision & Core Pillars

*Terry's Game* is a multiplayer, procedurally generated, top-down character-grid sandbox with the soul of a **classic MUD** — blending the persistent, real-time, shared world and Telnet-friendly minimalism of MUDs with the visual charm of **Nethack** and **Dwarf Fortress**, the accessible discovery of **Minecraft**, and a signature twist: **the game evolves live from within itself through one-way LLM "wish whispers."**

### Design Pillars

1. **Classic Character-Grid & MUD Aesthetic**
   - Top-down tile map rendered using monospace Unicode glyphs and full 24-bit RGB foreground/background colors.
   - Carries the feel of a spatial, real-time MUD — lightweight, text-native, browser-first with a natural path to Telnet, and alive even when you stand still watching the world go by.

2. **Low Cognitive Burden, Discovery by Doing**
   - Avoid Dwarf Fortress's steep menu and keybinding wall.
   - Simple, universal controls: move, **bump-to-interact**, a single context action, hover/look to inspect, `?` for a brief command list, and `/` to wish.
   - Depth emerges organically through exploration and experimentation rather than upfront tutorials.

3. **Sandbox Exploration, No Fixed Goal**
   - Large, continuous, procedurally generated world with diverse terrain and traversal costs.
   - No win condition and no player death to start — players are immortal wanderers.

4. **Multiplayer-First Persistent Realm (MUD Lineage)**
   - Built from day one as a shared, always-on world where multiple players inhabit the same living space and witness world changes together, even when initially played solo.

5. **In-World Living Evolution (`/command` Wish Whispers)**
   - Players type `/` followed by a natural-language wish (e.g., `/This game needs boats`) from anywhere in the world.
   - The wish is captured along with the player's visual viewport and spatial context and sent one-way to a background LLM coding worker backed by Gemini.
   - **No replies, no clarifying questions, no AI chat persona.** The worker quietly modifies the source code, verifies the build against live world state, and hot-swaps the running game with all state preserved. Players simply notice the world has new capabilities.

6. **Long-Term Creative North Star**
   - Over time, the world should feel **ancient and lived-in** — full of history, ruins, and autonomous NPC activity happening independently of the player.
   - **Day 0 deliberately starts clean**: empty, procedurally generated terrain with rich variety and traversal costs. From there, the world grows through wishes and iterative evolution.

---

## 2. Version 1 (Day 0) Scope

### In Scope for v1
- **Procedural World Generation:** Deterministic, chunk-based infinite terrain using layered noise (elevation, moisture, temperature, rivers) with varied biomes, distinct Unicode/color styling, traversal speeds, and impassable natural barriers (e.g., deep ocean, sheer cliffs).
- **Real-Time Exploration:** Smooth tick-based movement where terrain traversal costs translate directly into movement cooldowns.
- **Multiplayer Foundation:** Shared world state, automatic starter identity (server-assigned name and color, persisted via reconnect token), and live visibility of other connected players.
- **Minimal HUD:** Unobtrusive status bar displaying coordinates, current terrain/biome, status/movement feedback, and player identity.
- **Browser Client:** Thin HTML5 `<canvas>` character-grid renderer over WebSockets, keyboard + click movement, hover inspection, and `/` wish input bar.
- **Live Wish-Evolution Pipeline:** Persistent wish queue, isolated `git worktree` builder driven by Gemini, automated compile/test/state-rehydration verification, atomic commit, and silent state-preserving hot-swap with automatic rollback.

### Explicitly Deferred (Architected For, Built Later)
- **Telnet / SSH client frontend** (enabled by the server-driven grid protocol).
- **East-west cylindrical world wrapping** (enabled by coordinate abstraction).
- **NPCs, ruins, history generation, boats, crafting, combat, death, player-to-player chat** (intended to be wished into existence or added in later phases).
- **Wish allowlist management UI** (config-driven allowlist hook included from day one, open/permissive by default for initial solo play).

---

## 3. System Architecture

`tgame` is intentionally structured for **safe AI self-modification** and **multi-frontend support** (browser first, Telnet later).

### Process Topology

```text
┌────────────────────────────────────────────────────────────────────┐
│                        Supervisor Process                          │
│  • Owns lifecycle of the active Game Server                        │
│  • Performs atomic hot-swaps on verified wish builds               │
│  • Auto-rolls back to last known-good commit on startup failure    │
└──────────────┬─────────────────────────────────────▲───────────────┘
               │ spawns / restarts                   │ swap signal
               ▼                                     │
┌─────────────────────────────┐       ┌──────────────────────────────┐
│      Game Server (Node)     │       │   Wish Worker Daemon (Node)  │
│  • Real-time tick loop      │       │  • Polls wish queue (FIFO)   │
│  • Chunk gen & simulation   │──────▶│  • Creates git worktree      │
│  • Server-driven grid diff  │ queue │  • Runs Gemini coding agent  │
│  • WebSocket (+ Telnet TBD) │       │  • Runs tsc + tests + boot   │
│  • Atomic state persistence │       │    smoke test on live copy   │
└──────────────┬──────────────┘       │  • Commits to git            │
               │ WebSocket            └──────────────────────────────┘
               ▼
┌─────────────────────────────┐
│   Thin Browser Client       │
│  • Canvas Unicode grid      │
│  • Minimal HUD + `/` bar    │
│  • Silent reconnect & hold  │
└─────────────────────────────┘
```

### Protected Core vs. Evolvable World Split

To prevent routine wishes from accidentally breaking networking, persistence, or hot-swap mechanics, the codebase separates **stable infrastructure** from **evolvable game systems**:

- **`src/core/` (Protected Core)**
  - Supervisor / hot-swap orchestration, WebSocket transport, session tokens, chunk/entity storage engine (`StateStore`), snapshot/restore, and the wish queue + worker daemon.
  - Coding guidelines instruct the LLM worker to treat `src/core/` as read-only unless a wish explicitly requires core changes.

- **`src/world/` (Evolvable World Layer)**
  - Terrain registry (`terrains.ts`), procedural generator (`generator.ts`), coordinate helper (`coords.ts`), entity/component types (`entities.ts`), movement & bump-to-interact rules (`interactions.ts`), real-time tick systems (`systems/`), HUD composer (`hud.ts`), and viewport grid composer (`render.ts`).
  - Organized as small, strongly typed, modular TypeScript files so an LLM can read, reason about, and extend gameplay cleanly (e.g., adding `src/world/systems/boats.ts`).

- **`src/client/` (Thin Presentation Shell)**
  - HTML5 `<canvas>` character-grid renderer, key/mouse input capture, hover tooltip, `/` wish input bar, and silent auto-reconnect.
  - Because the server controls what glyphs and HUD fields are rendered, most wishes require **zero client edits**.

---

## 4. Server-Driven Grid & Client Protocol

### Virtual Character Grid

The server renders each player's viewport into a 2D grid of styled character cells:

```ts
export interface GridCell {
  g: string;      // Single monospace Unicode glyph (e.g. "♣", "~", "@")
  fg: string;     // 24-bit hex foreground color (e.g. "#4caf50")
  bg: string;     // 24-bit hex background color (e.g. "#0f1712")
  desc?: string;  // Optional short label for hover/look inspection
}
```

### Monospace Glyph Discipline
To keep browser canvas alignment crisp and preserve future Telnet compatibility:
- All world glyphs default to **single-cell-width Unicode characters** (box-drawing, geometric shapes, math/misc symbols, block shades, ASCII) rather than variable-width color emojis.
- Append the Unicode text-presentation selector (`\uFE0E`) on any glyph prone to OS/browser color-emoji substitution (e.g. `♠`, `♣`, `▲`), load a consistent monospace web font with broad Unicode coverage, and explicitly center every glyph inside its fixed-pixel `<canvas>` cell.

### Wire Protocol (Transport-Agnostic)

**Server → Client**
- `welcome`: `{ playerId, token, name, color, clientBuildHash }`
- `frame`: `{ full: boolean, cols, rows, cells: CellPatch[], hud: HudState }`
  - Full frame on initial connect or viewport resize; compact sparse cell patches on subsequent ticks.
- `hud` fields: `{ x, y, terrainName, biomeName, statusMessage, playerName, playerColor, extraLines?: string[], commands?: Array<{ key: string; label: string }>, wishQuota?: { level: "ok" | "warning" | "exhausted", hint?: string } }`

**Client → Server**
- `hello`: `{ token?: string, cols: number, rows: number }`
- `resize`: `{ cols: number, rows: number }`
- `move`: `{ dx: -1 | 0 | 1, dy: -1 | 0 | 1 }`
- `interact`: `{}` (context action on facing/current tile)
- `look`: `{ vx: number, vy: number }` (optional explicit inspect)
- `wish`: `{ text: string }` (one-way; server sends no reply)

### Future Telnet / SSH Compatibility
Because all visual rendering and HUD layout live on the server, adding a Telnet or SSH adapter later only requires:
1. Mapping incoming ANSI keystrokes to `move` / `interact` / `wish` messages.
2. Serializing `CellPatch[]` and `HudState` into 24-bit ANSI escape sequences (`\x1b[38;2;R;G;Bm`, `\x1b[48;2;R;G;Bm`, cursor positioning).

Zero simulation or world-rendering code needs to change.

---

## 5. Procedural World & Terrain Design (Day 0)

### Chunked Infinite World
- The world is partitioned into **`32 × 32` tile chunks** identified by integer chunk coordinates `(cx, cy)`.
- Chunks are generated deterministically on demand from a single `worldSeed` and cached in memory while players are nearby.
- **Coordinate Abstraction:** All world coordinate lookups route through `normalizeCoord(x, y)`. In v1 this is an identity pass-through; later, adding east-west cylindrical wrapping only requires wrapping `x` modulo `worldWidth` in one place (and using periodic noise along X).

### Multi-Layer Noise Generation
Each tile `(x, y)` evaluates deterministic layered 2D simplex noise:
1. **Elevation** (`continental` + `ridged mountain` octaves): Forms oceans, coastlines, lowlands, hills, and mountain ranges.
2. **Moisture**: Separates arid deserts from lush meadows, forests, and wetlands.
3. **Temperature**: Produces polar snowfields, temperate regions, and warm coastal/desert zones.
4. **River Channels**: Narrow low-value ridges in elevation/river noise carving winding streams and rivers toward coastlines.

### Day 0 Terrain Palette & Traversal Costs

Movement uses a base step duration of **`180 ms`** multiplied by the destination tile's `moveCost`. Impassable tiles block movement and trigger `onBump` (creating natural "friction" that invites player wishes).

| Terrain | Glyph(s) | Palette (FG / BG vibe) | `moveCost` | Passable | Notes |
| --- | --- | --- | --- | --- | --- |
| Deep Ocean | `≈` | Deep navy / midnight blue | — | No | Invites boats, swimming, bridges |
| Coastal Shallows | `~` | Turquoise / dark teal | `2.4×` | Yes | Slow wading along shorelines |
| River / Stream | `~` | Bright blue / slate blue | `2.5×` | Yes | Fordable but slow |
| Sandy Beach | `·` `░` | Warm sand / ochre | `1.15×` | Yes | Scenic coastal border |
| Gravel / Natural Trail | `·` | Light stone / muted brown | `0.85×` | Yes | Fast natural footing |
| Meadow / Grassland | `,` `.` `"` | Fresh green / dark moss | `1.0×` | Yes | Baseline walking speed |
| Scrubland / Heath | `;` `'` | Olive / dry earth | `1.25×` | Yes | Brushy transition zone |
| Light Woodland | `♣` | Leaf green / forest shadow | `1.3×` | Yes | Open canopy |
| Dense Forest | `♠` | Deep emerald / pine dark | `1.65×` | Yes | Thick undergrowth |
| Swamp / Bog | `"` `~` | Murky olive / dark mire | `2.6×` | Yes | Heavy slog |
| Desert Dunes | `░` `≈` | Golden tan / warm umber | `1.5×` | Yes | Shifting sand |
| Rolling Hills | `∩` | Sage / earthy brown | `1.45×` | Yes | Elevated terrain |
| Rocky Highlands | `^` | Slate gray / charcoal | `1.95×` | Yes | Rough scree |
| Sheer Cliff / Peak | `▲` | Pale granite / shadow | — | No | Natural barrier; invites climbing/tunnels |
| Snowfield / Tundra | `*` `·` | Crisp white / icy slate | `1.75×` | Yes | Cold, slow trudging |
| Volcanic Basalt | `▒` | Ember gray / obsidian | `1.4×` | Yes | Rare dramatic biome |

### Initial Spawn Selection
On first world creation, the server deterministically searches outward from `(0, 0)` for a scenic, walkable spawn point near a **coastal boundary** (e.g., grassland or beach within short walking distance of ocean, forest, and hills) so the player immediately sees terrain variety and an inviting horizon.

---

## 6. Real-Time Simulation, Controls & Player Identity

### Real-Time Tick Loop
- Fixed simulation tick rate of **`20 Hz` (`50 ms` per tick)**.
- Each player tracks `moveReadyAt` (epoch ms). When a move input arrives:
  - If `now >= moveReadyAt` and the target tile is passable, the player steps immediately and sets `moveReadyAt = now + baseStepMs * tile.moveCost`.
  - Holding a movement key buffers at most one queued step so walking feels continuous and responsive without input lag or "skating" past turns.
- All autonomous world systems (future NPCs, tides, weather, wildlife) subscribe to the same tick loop.

### Controls (Low Cognitive Burden)
- **Move:** Arrow keys, `WASD`, or vi-keys (`h j k l`, plus optional diagonals `y u b n`), or click-to-step in the browser.
- **Bump-to-Interact:** Moving into an entity or special tile invokes `onBump(actor, target, world)` automatically (e.g., future doors, NPCs, boats). On Day 0, bumping an impassable tile shows a subtle one-line status hint in the HUD (e.g., *"Deep water blocks your way."*).
- **Context Action:** `Space` or `e` invokes `onInteract(actor, context, world)`.
- **Inspect:** Mouse hover in browser displays tile/entity info in the HUD.
- **Help (`?`):** Pressing `?` toggles a compact list of available commands/controls, intentionally kept small so cognitive burden stays low.
- **Wish Whisper:** Pressing `/` focuses a clean single-line input bar at the bottom of the screen. If the host is approaching or has hit its 5-hour or weekly LLM token limit, a subtle right-aligned indicator appears inside the bar while it is open (hidden during normal exploration). Pressing `Enter` submits the wish silently and immediately returns focus to the map. `Escape` cancels.

### Player Identity (v1)
- No login wall or character creation form in v1.
- On initial join, the server dynamically assigns a unique starter name and a high-contrast color, issuing a persistent reconnect token saved in browser `localStorage`:
  - **Name generation:** Generated at runtime via a lightweight Gemini call when LLM credentials are configured (with a short timeout so joining stays snappy); otherwise selected at random from a pre-generated table of evocative names baked into the codebase (avoiding collisions with existing players).
  - **Color selection:** Picked from a curated high-contrast palette so every player stands out clearly against all terrain backgrounds.
- Self renders as `@` in the player's color; other players render as `@` in their own colors (with their name shown on hover).
- Players are **immortal** in v1 (no HP, hunger, or death) and do not block each other's tiles.

---

## 7. State Persistence & Forward-Compatible Evolution

Because the server rebuilds and restarts whenever a wish lands, **zero state loss** across arbitrary code changes is a core invariant.

### Three-Layer State Model

All persistent data lives under `data/` (excluded from git commits so code history stays clean) behind a clean `StateStore` interface:

1. **`data/world.json`** — Global world state
   - `schemaVersion`, `worldSeed`, `tickCount`, `spawn: { x, y }`, `globals: Record<string, unknown>`
2. **`data/chunks/<cx>_<cy>.json`** — Sparse chunk deltas
   - Only written when a chunk is modified from its procedural baseline (e.g., a road laid, tree chopped, dock built). Unmodified explored chunks consume zero disk space.
3. **`data/entities.json`** — Players & world entities
   - Unified schema for players and all future entities (NPCs, boats, buildings, items):
     ```ts
     export interface Entity {
       id: string;
       kind: string;                      // e.g. "player", "boat", "npc"
       x: number;
       y: number;
       glyph?: string;
       fg?: string;
       bg?: string;
       components: Record<string, unknown>; // Schema-tolerant feature bags
     }
     ```

### Atomic Writes & Forward-Compatibility Contract
- **Atomic JSON persistence** (`write tmp → fsync → rename`) in v1 for zero native dependencies, trivial snapshotting for smoke tests, and human/LLM inspectability. (`StateStore` can swap to SQLite later without touching `src/world/`.)
- **Periodic + graceful-shutdown checkpoints:** Dirty state flushes every 10 seconds and immediately before any hot-swap.
- **Forward-compatibility rule:** Every new system added by a wish MUST default missing fields on existing entities, chunks, and `world.globals` rather than assuming a fresh world reset.
- **No Frozen Chunks — Graceful Unsticking:** Unmodified terrain is free to evolve even beneath already-explored areas when later wishes change world generation. Rather than freezing explored chunks, the server checks player positions on boot and performs the smallest possible correction if a player is stranded on an impassable tile (nudging them to the nearest passable tile).

---

## 8. The `/command` Wish-Evolution Pipeline

### Evolution Philosophy
- **Mistakes & Overwrites Are Features:** Later wishes overwriting, contradicting, or revising earlier wishes is an intentional part of the game. Bad ideas will happen and get fixed through future wishes.
- **Patch Problems Gracefully:** Optimize for fast, clean recovery (auto-unsticking stranded players, smoke tests, crash rollback) rather than over-engineering rigid guarantees that prevent experimentation.
- **Periodic Refactoring & Cleanup:** Codebase refactoring and dead-code elimination are expected parts of the world's lifecycle and can be invoked periodically as maintenance passes or wishes.
- **LLM-Driven Discoverability:** Because wishes receive no chat reply, making new features organically discoverable is part of the agent's creative responsibility — using visible in-world cues, universal verbs (`bump-to-interact`, `e`/`Space`, hover-inspect), live player-relative placement (not stale wish-time coordinates), and keeping the `?` command list compact.

### 1. Capture & Queueing
When a player submits `/This game needs boats`:
- The client clears the wish bar with **no reply or confirmation dialog**.
- The server checks `wishAllowlist` (defaults to localhost-only binding `127.0.0.1` in v1; require an explicit allowlist before exposing `/command` to untrusted players).
- The server writes a self-contained **Wish Envelope** to `data/wishes/pending/<timestamp>_<id>.json`:
  - `id`, `createdAt`, `playerId`, `playerName`, `wishText`
  - **Viewport Snapshot:** Plain-text Unicode rendering of the player's visible map grid (with player position marked) plus a compact terrain/entity legend.
  - **Local Context:** Player `(x, y)`, current tile, surrounding 3×3 tiles, nearby entities/players, and current HUD status line.

Wishes are processed asynchronously from the queue — one at a time (FIFO by default, with worker-side ordering allowed) so edits never collide.

### 2. Isolated AI Implementation
The **Wish Worker Daemon** pulls the next pending wish and:
1. Creates an isolated `git worktree` at `main`.
2. Copies the latest live `data/` snapshot into a temporary test directory.
3. Invokes a headless **Gemini coding agent** via a pluggable `AgentRunner` interface (`src/core/agentRunner.ts`) supporting:
   - **Gemini CLI runner** (uses the host's signed-in Google/Gemini account and plan limits),
   - **Gemini API runner** (direct SDK loop via `GEMINI_API_KEY`), and
   - **Mock runner** (deterministic zero-token backend for automated tests).
4. Provides the agent with the Wish Envelope, a concise `AGENT_GUIDE.md` (repo layout, protected core boundaries, monospace glyph conventions, discoverability guidance, and state compatibility rules), and read/write/run access strictly inside the isolated worktree.
5. Enforces a pre-test **diff guardrail** blocking unexpected edits outside the worktree or unauthorized changes to `src/core/` and `package.json`.

### 3. Verification Gates (Before Touching Live)
Before any change can reach connected players, the worker runs a mandatory verification suite (feeding errors back to Gemini for up to 3 repair attempts if anything fails):
1. **Typecheck:** `npm run typecheck` (`tsc --noEmit`, strict mode).
2. **Build:** `npm run build` (compiles server and browser client).
3. **Unit & Integration Tests:** `npm test`.
4. **Live-State Rehydration Smoke Test:** Boots the candidate server against the copied live `data/` snapshot, runs 20 simulation ticks, connects a headless synthetic client as an existing player, verifies a valid viewport frame renders, performs basic moves, and shuts down cleanly with zero uncaught errors.

If verification still fails after retries, the wish is moved to `data/wishes/failed/` with diagnostics for offline inspection. The live world is untouched.

### 4. Atomic Commit & Silent Hot-Swap
When all gates pass:
1. The worker commits the changes to `main` (e.g., `wish: This game needs boats`) and archives the wish to `data/wishes/applied/`.
2. The worker signals the **Supervisor** to hot-swap.
3. The Supervisor instructs the current server to flush state and exit, then launches the new server build.
4. **Health Watch & Auto-Rollback:** If the new server crashes within 5 seconds of startup, the Supervisor automatically reverts to the last known-good build/commit and restarts it.
5. **Silent Client Continuity:** During the ~0.5–1.5 second swap window, connected browser clients **hold their last rendered frame** with no popup, banner, or AI message. Once the socket reconnects, the client sends its saved `token` and resumes in place. If `clientBuildHash` changed, the client quietly reloads its assets and reattaches to the same player session.

### 5. Token Usage & Quota Awareness
Because wishes run an autonomous coding agent against the host's Gemini account, `src/core/usageTracker.ts` tracks rolling LLM consumption without cluttering normal gameplay:
- **Dual-Source Tracking:**
  1. **Provider signals (preferred when available):** Captures any quota/rate-limit metadata, remaining-budget status, or `429` reset timestamps returned by the Gemini CLI/API.
  2. **Local rolling ledger (`data/usage.jsonl`):** Records input/output token counts for every wish run and runtime name-generation call, computing rolling **5-hour** and **7-day (weekly)** totals against configurable soft budgets (warning threshold defaulting to `80%`).
- **Unobtrusive Surface:** The server includes a lightweight `wishQuota` summary in `HudState`. During normal exploration nothing is shown; only when the player presses `/` to open the wish bar does a compact, right-aligned hint appear if usage is approaching or at a limit (e.g., amber `5h usage ~85%` or red `weekly quota reached — resets in 14h`). Wishes submitted while exhausted remain safely queued until quota resets.

---

## 9. Proposed Repository Layout

```text
tgame/
├── DESIGN.md                 # This document
├── AGENT_GUIDE.md            # Concise rules for the LLM wish-worker
├── package.json
├── tsconfig.json
├── src/
│   ├── shared/
│   │   └── protocol.ts       # GridCell, HudState, WebSocket message schemas
│   ├── core/                 # Protected Core (rarely modified by wishes)
│   │   ├── supervisor.ts     # Hot-swap + crash auto-rollback manager
│   │   ├── server.ts         # HTTP + WebSocket transport & session lifecycle
│   │   ├── stateStore.ts     # Atomic JSON persistence & snapshotting
│   │   ├── wishQueue.ts      # Wish envelope capture & allowlist check
│   │   ├── agentRunner.ts    # Pluggable Gemini CLI / API / Mock runner
│   │   ├── wishWorker.ts     # Git worktree + agent + diff guardrails + tests
│   │   └── usageTracker.ts   # Rolling 5-hour & weekly LLM token/quota tracker
│   ├── world/                # Evolvable World Layer (primary target for wishes)
│   │   ├── coords.ts         # Coordinate abstraction (future E-W wrap hook)
│   │   ├── terrains.ts       # Terrain definitions, glyphs, colors, moveCost
│   │   ├── generator.ts      # Deterministic multi-noise chunk generator
│   │   ├── entities.ts       # Entity & player helpers
│   │   ├── interactions.ts   # Movement, bump-to-interact, context actions
│   │   ├── simulation.ts     # Real-time 20Hz tick orchestrator
│   │   ├── render.ts         # Server-driven viewport GridCell composer
│   │   ├── hud.ts            # Minimal HUD & compact '?' command list composer
│   │   └── features/         # Modular wish-added features (revisable/refactorable)
│   └── client/               # Thin Browser Frontend
│       ├── index.html
│       ├── main.ts           # WebSocket reconnect, input, wish bar
│       └── canvasGrid.ts     # High-DPI monospace Unicode canvas renderer
├── tests/
│   ├── generator.test.ts
│   ├── simulation.test.ts
│   └── smoke.test.ts         # Live-state rehydration smoke test
└── data/                     # Runtime world state & wish queue (gitignored)
```

---

## 10. v1 Implementation Milestones

1. **Milestone 1 — World & Terrain Engine**
   - TypeScript project setup, `coords.ts`, `terrains.ts`, deterministic multi-noise `generator.ts`, spawn finder, and unit tests.
2. **Milestone 2 — Simulation, Grid Renderer & Persistence**
   - Real-time 20 Hz simulation loop, terrain traversal cooldowns, bump-to-interact hooks, server-driven `GridCell` diff renderer, minimal HUD, and atomic `StateStore`.
3. **Milestone 3 — Playable Browser Multiplayer**
   - WebSocket server, thin HTML5 `<canvas>` client, keyboard/click movement, hover inspect, `/` wish input bar, auto-assigned starter identity, and silent reconnect.
4. **Milestone 4 — Live Wish Evolution & Hot-Swap**
   - Supervisor process with hot-swap & crash rollback, `AGENT_GUIDE.md`, Wish Worker daemon wired to Gemini, live-state smoke test gate, and an end-to-end test wish (e.g., `/This game needs boats`).

---

## 11. Future Horizons (Post-v1)

- **Telnet / SSH Adapter:** ANSI serializer plugged into the existing server-driven `GridCell` stream.
- **Cylindrical East-West World Wrap:** Wrapping X coordinates and periodic horizontal noise.
- **Multi-Player Governance:** Config/admin management of `wishAllowlist` and per-player wish quotas.
- **Old-World History & Autonomous NPCs:** Evolved through wishes or introduced as a major world-gen expansion — ancient roads, weathered ruins, factions, travelers, and ecosystems living independently of players.
- **Final Game Name:** Replacing *Terry's Game* once the world develops its own character.
