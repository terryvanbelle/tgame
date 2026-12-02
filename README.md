# Terry's Game (`tgame`)

A multiplayer, procedurally generated, top-down character-grid sandbox with the soul of a classic MUD — rendered in monospace Unicode and 24-bit color, and designed to evolve live from within itself through one-way `/` wish whispers powered by Gemini.

See [`DESIGN.md`](./DESIGN.md) for the full design document.

## Requirements

- **Node.js >= 22.18** (runs TypeScript natively with zero runtime dependencies)
- Optional: **Gemini CLI** (signed in to your Google account) or `GEMINI_API_KEY` for live `/` wish processing and runtime starter-name generation.

## Quick Start

```bash
# Build browser client assets
npm run build

# Start the game server (via Supervisor with hot-swap & crash rollback)
npm start
```

Then open **http://127.0.0.1:3000** in your browser.

To enable live `/` wish evolution in a second terminal:

```bash
npm run worker
```

## Controls

- **Arrows / WASD / `hjkl`** (plus `yubn` diagonals or click): Move & bump-to-interact
- **`Space` / `e`**: Context interact
- **Hover**: Inspect tiles and players in the HUD
- **`?`**: Toggle compact command list
- **`/`**: Whisper a wish into the world (one-way, silent — shows a subtle quota hint only when nearing 5-hour or weekly LLM limits)

## Scripts

- `npm start` — Run Supervisor + Game Server (`http://127.0.0.1:3000`)
- `npm run server` — Run Game Server directly without Supervisor
- `npm run worker` — Run the Wish Worker daemon (`GeminiCliRunner` by default, or `GeminiApiRunner` when `GEMINI_API_KEY` is set)
- `npm run build` — Build thin browser client bundle into `dist/`
- `npm run typecheck` — Validate TypeScript (`tsc --noEmit` when installed, or Node 22 native syntax check)
- `npm test` — Run unit, persistence, and end-to-end WebSocket smoke tests
