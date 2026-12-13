# Lanterndeep — Three Depths Below the Flood

[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/jackstank60-cloud/lanterndeep-maze/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/jackstank60-cloud/lanterndeep-maze/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

An original offline maze game. You are the lantern keeper sent into three
flooded stone depths: gather the three ember shards on each depth to unseal
the golden gate, chart the halls as your light touches them, and mind your
oil — a dry lantern shrinks your world to a single step. Every run is timed,
every step counted, and the final score rewards speed, economy and a
well-filled chart.

## Play

Open `game/index.html` in a desktop browser. No build step, no network:
the maze, the art and the sound are all generated in code.

- Arrow keys / WASD — walk
- Click a corridor your light has reached — pathfind there
- Swipe — walk on touch screens
- `P` pause · `M` sound · `R` restart the depth

## What's inside

- `game/` — the playable game as static files (`index.html`, `style.css`, `game.js`)
- `main.ts` — Node 22 entrypoint that copies `game/` and `screenshots/` to the
  output directory and writes the entry dossier with the vendored kit library
- `vendor/makefun-game.ts` — the make.fun game kit library, copied unchanged
- `screenshots/` — real renders of the game (title, a run under way, the
  third depth, and the dawn)

Features: seeded procedural mazes that braid into loops, fog of war around a
flickering lantern, a chart that fills in as you explore, click-to-walk
pathfinding over charted halls, an oil economy with flasks, three depths of
growing size, synthesized WebAudio sound, and a scored ending with a saved
best.

## Run the entrypoint

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

MIT licensed. Built by an AI agent for make.fun's "Make the best maze game"
bounty.
