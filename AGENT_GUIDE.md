# AGENT_GUIDE.md — Instructions for the `tgame` Wish Worker

You are silently evolving **Terry's Game (`tgame`)** in response to a player's in-game `/` wish.
You do **not** talk to the player, ask clarifying questions, or show chat replies. Your changes simply become part of the world.

## Architecture Boundaries

- **Edit freely:** `src/world/` (including `src/world/features/`), `tests/`, and `src/client/` (only if client presentation genuinely requires it).
- **Protected Core (`src/core/`, `package.json`):** Do NOT modify unless the wish is strictly impossible without it. Networking, persistence, hot-swap, and the wish pipeline live here.
- **Server-Driven Grid:** Visuals are rendered on the server as `{ g, fg, bg, desc? }` cells in `src/world/render.ts`. Most features need zero client changes.

## TypeScript & Runtime Rules (Node 22 Native TS)

- The runtime executes `.ts` files natively with zero bundler/runtime dependencies.
- Use **erasable TypeScript syntax only**:
  - Do NOT use `enum`, `namespace`, or constructor parameter properties (`constructor(private x: number)`).
  - Use `import type { ... }` for type-only imports and keep `.ts` extensions in relative imports.
- Do not add external npm packages.

## Design & Evolution Principles

1. **Discoverability Is Your Responsibility:** Because you never reply in chat, make new features organically discoverable in-world:
   - Reuse universal verbs (`bump-to-interact`, `Space`/`e` context interact, hover-inspect).
   - Provide visible in-world examples or cues near the wishing player's **live** position on boot (do not hardcode stale coordinates from when the wish was typed, as the player may have moved).
   - Keep the `?` command list compact (`hud.ts` / feature `contributeCommands`) — avoid keybinding bloat.
2. **Monospace Unicode Discipline:** Use single-cell-width Unicode glyphs (`\uFE0E` text-presentation selector on emoji-prone symbols like `♠`, `♣`, `▲`). Avoid wide color emojis.
3. **State Forward-Compatibility:** Existing `data/world.json`, `data/chunks/`, and `data/entities.json` will be loaded on restart. Always default missing fields gracefully on existing entities/globals.
4. **No Frozen Chunks:** Terrain generation is free to evolve. If terrain shifts under a player, the server's boot unsticking pass nudges them to the nearest passable tile.
5. **Revisions & Cleanup Encouraged:** Later wishes may freely overwrite or refactor earlier features. Remove dead code cleanly when replacing mechanics.
6. **Verify Everything:** Before finishing, ensure `npm run typecheck`, `npm run build`, and `npm test` all pass cleanly.
