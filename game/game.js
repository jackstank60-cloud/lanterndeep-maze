"use strict";
/* Lanterndeep — an original offline maze game in three depths.
   Carry a lantern through flooded stone halls, gather three ember shards
   on each depth to unseal the golden gate, and keep your oil from running
   dry. The chart fills in wherever your light has touched. Everything —
   maze, art, sound — is generated in code; nothing is loaded. */

const $ = (id) => document.getElementById(id);
const board = $("board"), bctx = board.getContext("2d");
const minimap = $("minimap"), mctx = minimap.getContext("2d");
const fog = document.createElement("canvas");
fog.width = board.width; fog.height = board.height;
const fctx = fog.getContext("2d");

const DEPTHS = [
  { name: "Depth I · The Sunken Vestibule", short: "the Sunken Vestibule", cols: 15, rows: 11, braid: 0.10 },
  { name: "Depth II · The Drowned Archive", short: "the Drowned Archive", cols: 19, rows: 13, braid: 0.13 },
  { name: "Depth III · The Ember Vault", short: "the Ember Vault", cols: 23, rows: 15, braid: 0.16 },
];
const DIRS = [
  { dx: 0, dy: -1, wall: "n", opp: "s" },
  { dx: 1, dy: 0, wall: "e", opp: "w" },
  { dx: 0, dy: 1, wall: "s", opp: "n" },
  { dx: -1, dy: 0, wall: "w", opp: "e" },
];

/* ---------------- seeded randomness ---------------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* ---------------- maze generation ---------------- */
function generateMaze(cols, rows, braid, rng) {
  const cells = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++)
      cells.push({ x, y, n: true, e: true, s: true, w: true, seen: false });
  const at = (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows) ? null : cells[y * cols + x];
  // recursive backtracker (iterative)
  const stack = [at(0, rows - 1)];
  stack[0].seen = true;
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const options = DIRS
      .map((d) => ({ d, next: at(cur.x + d.dx, cur.y + d.dy) }))
      .filter((o) => o.next && !o.next.seen);
    if (!options.length) { stack.pop(); continue; }
    const { d, next } = options[Math.floor(rng() * options.length)];
    cur[d.wall] = false; next[d.opp] = false; next.seen = true;
    stack.push(next);
  }
  // braid: knock through some dead ends so the halls loop a little
  for (const c of cells) {
    const walls = DIRS.filter((d) => c[d.wall] && at(c.x + d.dx, c.y + d.dy));
    const open = 4 - DIRS.filter((d) => c[d.wall]).length;
    if (open === 1 && walls.length && rng() < braid * 3) {
      const d = walls[Math.floor(rng() * walls.length)];
      c[d.wall] = false;
      at(c.x + d.dx, c.y + d.dy)[d.opp] = false;
    }
  }
  return { cols, rows, cells, at };
}

function bfsDistances(maze, sx, sy, passable) {
  const dist = new Map([[sy * maze.cols + sx, 0]]);
  const queue = [[sx, sy]];
  while (queue.length) {
    const [x, y] = queue.shift();
    const cell = maze.at(x, y), d0 = dist.get(y * maze.cols + x);
    for (const d of DIRS) {
      if (cell[d.wall]) continue;
      const nx = x + d.dx, ny = y + d.dy, key = ny * maze.cols + nx;
      if (dist.has(key)) continue;
      if (passable && !passable(nx, ny)) continue;
      dist.set(key, d0 + 1);
      queue.push([nx, ny]);
    }
  }
  return dist;
}
function bfsPath(maze, sx, sy, tx, ty, passable) {
  const prev = new Map([[sy * maze.cols + sx, null]]);
  const queue = [[sx, sy]];
  while (queue.length) {
    const [x, y] = queue.shift();
    if (x === tx && y === ty) break;
    const cell = maze.at(x, y);
    for (const d of DIRS) {
      if (cell[d.wall]) continue;
      const nx = x + d.dx, ny = y + d.dy, key = ny * maze.cols + nx;
      if (prev.has(key)) continue;
      if (passable && !passable(nx, ny)) continue;
      prev.set(key, [x, y]);
      queue.push([nx, ny]);
    }
  }
  if (!prev.has(ty * maze.cols + tx)) return null;
  const path = [];
  let cur = [tx, ty];
  while (cur && !(cur[0] === sx && cur[1] === sy)) {
    path.unshift(cur);
    cur = prev.get(cur[1] * maze.cols + cur[0]);
  }
  return path;
}

/* ---------------- game state ---------------- */
const params = new URLSearchParams(location.search);
const baseSeed = params.has("seed") ? (parseInt(params.get("seed"), 10) || 1) : (Date.now() % 2147483647);

const G = {
  mode: "title",           // title | playing | paused | levelclear | won
  depth: 0,
  maze: null,
  player: { cx: 0, cy: 0, px: 0, py: 0, face: 1, moving: false },
  path: [],
  shards: [], flasks: [], gate: null, start: null,
  explored: new Set(),
  oil: 100, steps: 0, elapsed: 0, levelElapsed: 0,
  shardsGot: 0, totalMapped: 0,
  particles: [], toastTimer: 0, sound: true,
  runSeed: baseSeed,
};

function lightRadius() {
  if (G.oil <= 0) return 1.2;
  return 3.25 + G.shardsGot * 0.4 + (G.oil < 25 ? -0.5 : 0);
}

function setupDepth(depth, keepOil) {
  const spec = DEPTHS[depth];
  const rng = mulberry32(G.runSeed + depth * 7919);
  G.depth = depth;
  G.maze = generateMaze(spec.cols, spec.rows, spec.braid, rng);
  G.start = { x: 0, y: spec.rows - 1 };
  const dist = bfsDistances(G.maze, G.start.x, G.start.y);
  // gate: the farthest cell from the start
  let gate = G.start, gateD = -1;
  for (const [key, d] of dist) if (d > gateD) { gateD = d; gate = { x: key % spec.cols, y: Math.floor(key / spec.cols) }; }
  G.gate = gate;
  // shards: farthest-point spread, away from start and gate
  const taken = new Set([G.start.y * spec.cols + G.start.x, gate.y * spec.cols + gate.x]);
  G.shards = [];
  const anchors = [G.start, gate];
  for (let i = 0; i < 3; i++) {
    let best = null, bestScore = -1;
    for (const c of G.maze.cells) {
      const key = c.y * spec.cols + c.x;
      if (taken.has(key)) continue;
      const dStart = dist.get(key) || 0;
      if (dStart < 6) continue;
      let nearest = Infinity;
      for (const a of anchors) nearest = Math.min(nearest, Math.abs(c.x - a.x) + Math.abs(c.y - a.y));
      const score = nearest * 2 + dStart * 0.35 + rng() * 2;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    if (best) {
      G.shards.push({ x: best.x, y: best.y, got: false });
      taken.add(best.y * spec.cols + best.x);
      anchors.push(best);
    }
  }
  // oil flasks scattered mid-maze
  G.flasks = [];
  let guard = 0;
  while (G.flasks.length < 3 && guard++ < 400) {
    const c = G.maze.cells[Math.floor(rng() * G.maze.cells.length)];
    const key = c.y * spec.cols + c.x;
    if (taken.has(key) || (dist.get(key) || 0) < 5) continue;
    G.flasks.push({ x: c.x, y: c.y, got: false });
    taken.add(key);
  }
  G.player = { cx: G.start.x, cy: G.start.y, px: G.start.x, py: G.start.y, face: 1, moving: false };
  G.path = [];
  G.explored = new Set();
  G.shardsGot = 0;
  G.levelElapsed = 0;
  G.oil = keepOil ? Math.min(100, G.oil + 45) : 100;
  markExplored();
  updateHud();
  $("depth-label").textContent = spec.name;
  $("objective").textContent = "Gather the three ember shards to unseal the gate.";
  document.querySelectorAll(".depth-pip").forEach((pip) => {
    const d = Number(pip.dataset.depth);
    pip.className = "depth-pip" + (d === depth ? " current" : d < depth ? " done" : "");
  });
}

function markExplored() {
  // light travels along open passages, not through stone: chart every cell
  // reachable within the lantern's reach, so the map fills corridor by corridor
  const reach = Math.ceil(lightRadius());
  const dist = bfsDistances(G.maze, G.player.cx, G.player.cy);
  for (const [key, d] of dist) if (d <= reach) G.explored.add(key);
}
function mappedPct() {
  return Math.round((G.explored.size / (G.maze.cols * G.maze.rows)) * 100);
}

/* ---------------- sound (all synthesized) ---------------- */
let audio = null;
function ensureAudio() {
  if (!audio) {
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; }
  }
  if (audio && audio.state === "suspended") audio.resume();
}
function tone(freq, dur, type, gain, when, slideTo) {
  if (!G.sound || !audio) return;
  const t = audio.currentTime + (when || 0);
  const osc = audio.createOscillator(), g = audio.createGain();
  osc.type = type || "sine";
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(gain || 0.08, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(audio.destination);
  osc.start(t); osc.stop(t + dur + 0.02);
}
const sfx = {
  step() { tone(140 + Math.random() * 40, 0.07, "triangle", 0.025); },
  bump() { tone(82, 0.12, "sine", 0.07, 0, 55); },
  shard() { [659, 880, 1318].forEach((f, i) => tone(f, 0.34, "sine", 0.07, i * 0.09)); },
  flask() { tone(320, 0.22, "sine", 0.06, 0, 640); tone(960, 0.18, "triangle", 0.04, 0.12); },
  gate() { [196, 294, 392, 587].forEach((f, i) => tone(f, 0.7, "triangle", 0.07, i * 0.13)); },
  locked() { tone(110, 0.2, "square", 0.035); tone(104, 0.26, "square", 0.035, 0.16); },
  win() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.55, "triangle", 0.08, i * 0.15)); },
  drip() { tone(1180, 0.16, "sine", 0.018, 0, 520); },
};

/* ---------------- flow ---------------- */
function show(id) {
  for (const o of ["overlay-title", "overlay-help", "overlay-level", "overlay-win", "overlay-pause"])
    $(o).hidden = o !== id;
  if (!id) for (const o of ["overlay-title", "overlay-help", "overlay-level", "overlay-win", "overlay-pause"]) $(o).hidden = true;
}
function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  G.toastTimer = 2.6;
}
function newRun() {
  G.runSeed = params.has("seed") ? baseSeed : (Date.now() % 2147483647);
  G.steps = 0; G.elapsed = 0; G.totalMapped = 0; G.oil = 100;
  setupDepth(0, false);
  G.mode = "playing";
  show(null);
  toast("Depth I — find the three ember shards");
}
function descend() {
  setupDepth(G.depth + 1, true);
  G.mode = "playing";
  show(null);
  toast(DEPTHS[G.depth].name.split("·")[0].trim() + " — the dark deepens");
}
function finishDepth() {
  G.totalMapped += mappedPct();
  sfx.gate();
  if (G.depth >= DEPTHS.length - 1) {
    G.mode = "won";
    const avgMapped = Math.round(G.totalMapped / DEPTHS.length);
    const score = Math.max(0, Math.round(9000 - G.elapsed * 6 - G.steps * 2 + avgMapped * 22 + G.oil * 4));
    let best = score;
    try {
      best = Math.max(score, Number(localStorage.getItem("lanterndeep-best") || 0));
      localStorage.setItem("lanterndeep-best", String(best));
    } catch (e) { /* storage unavailable offline: fine */ }
    $("win-time").textContent = fmtTime(G.elapsed);
    $("win-steps").textContent = String(G.steps);
    $("win-mapped").textContent = avgMapped + "% average";
    $("win-score").textContent = score.toLocaleString("en-US");
    $("win-best").textContent = best.toLocaleString("en-US");
    sfx.win();
    show("overlay-win");
  } else {
    G.mode = "levelclear";
    $("level-eyebrow").textContent = DEPTHS[G.depth].name + " — cleared";
    $("level-summary").textContent =
      "You slip through the gate in " + fmtTime(G.levelElapsed) + ", " + mappedPct() +
      "% of " + DEPTHS[G.depth].short + " charted. Below, " + DEPTHS[G.depth + 1].short +
      " waits, larger and darker. Your lantern is topped up as you descend.";
    $("btn-next").textContent = "Descend to " + DEPTHS[G.depth + 1].name.split("·")[0].trim();
    show("overlay-level");
  }
}
function fmtTime(sec) {
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return m + ":" + (s < 10 ? "0" : "") + s.toFixed(1);
}

/* ---------------- movement ---------------- */
function tryStep(dx, dy) {
  if (G.mode !== "playing" || G.path.length) return;
  const cell = G.maze.at(G.player.cx, G.player.cy);
  const dir = DIRS.find((d) => d.dx === dx && d.dy === dy);
  if (cell[dir.wall]) { sfx.bump(); nudge(dx, dy); return; }
  G.path = [[G.player.cx + dx, G.player.cy + dy]];
  if (dx) G.player.face = dx;
}
let nudgeAnim = null;
function nudge(dx, dy) { nudgeAnim = { dx, dy, t: 0 }; }

function clickToWalk(cellX, cellY) {
  if (G.mode !== "playing") return;
  if (cellX === G.player.cx && cellY === G.player.cy) return;
  const key = cellY * G.maze.cols + cellX;
  if (!G.explored.has(key)) { toast("Your light has not reached there yet"); return; }
  const path = bfsPath(G.maze, G.player.cx, G.player.cy, cellX, cellY,
    (x, y) => G.explored.has(y * G.maze.cols + x));
  if (!path || !path.length) { toast("No known way there — chart more of the dark"); return; }
  G.path = path;
}

function arriveAt(cx, cy) {
  G.steps++;
  G.oil = Math.max(0, G.oil - 0.55);
  sfx.step();
  markExplored();
  for (const sh of G.shards) {
    if (!sh.got && sh.x === cx && sh.y === cy) {
      sh.got = true; G.shardsGot++;
      burst(cx, cy, "#ffab5e", 26);
      sfx.shard();
      if (G.shardsGot >= 3) {
        toast("The gate is unsealed — make for the gold arch");
        $("objective").textContent = "All shards gathered. The way out stands open — reach the golden gate.";
        sfx.gate();
      } else {
        toast("Ember shard " + G.shardsGot + " of 3 — the lantern burns brighter");
      }
    }
  }
  for (const fl of G.flasks) {
    if (!fl.got && fl.x === cx && fl.y === cy) {
      fl.got = true;
      G.oil = Math.min(100, G.oil + 45);
      burst(cx, cy, "#7fd8cf", 16);
      sfx.flask();
      toast("Oil flask — the lantern steadies");
    }
  }
  if (cx === G.gate.x && cy === G.gate.y) {
    if (G.shardsGot >= 3) { G.path = []; finishDepth(); }
    else {
      toast("Sealed. " + (3 - G.shardsGot) + " ember shard" + (3 - G.shardsGot > 1 ? "s" : "") + " still missing");
      sfx.locked();
    }
  }
  updateHud();
}
function burst(cx, cy, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = 0.6 + Math.random() * 2.2;
    G.particles.push({
      x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.7,
      life: 0.9 + Math.random() * 0.7, age: 0, color, size: 2 + Math.random() * 3,
    });
  }
}

/* ---------------- HUD ---------------- */
function updateHud() {
  $("stat-time").textContent = fmtTime(G.elapsed);
  $("stat-steps").textContent = String(G.steps);
  $("stat-mapped").textContent = G.maze ? mappedPct() + "%" : "0%";
  $("stat-shards").textContent = [0, 1, 2].map((i) => (i < G.shardsGot ? "◆" : "◇")).join(" ");
  $("stat-shards").setAttribute("aria-label", G.shardsGot + " of 3 shards");
  const fill = $("oil-fill");
  fill.style.width = G.oil.toFixed(0) + "%";
  fill.className = G.oil < 25 ? "low" : "";
}

/* ---------------- rendering ---------------- */
function geometry() {
  const pad = 26;
  const tile = Math.floor(Math.min((board.width - pad * 2) / G.maze.cols, (board.height - pad * 2) / G.maze.rows));
  const w = tile * G.maze.cols, h = tile * G.maze.rows;
  return { tile, ox: (board.width - w) / 2, oy: (board.height - h) / 2, w, h };
}
function draw(now) {
  const { tile, ox, oy } = geometry();
  const t = now / 1000;
  // backdrop: flooded stone beyond the walls
  const bg = bctx.createRadialGradient(board.width / 2, board.height / 2, 80, board.width / 2, board.height / 2, 720);
  bg.addColorStop(0, "#101827"); bg.addColorStop(1, "#05080e");
  bctx.fillStyle = bg;
  bctx.fillRect(0, 0, board.width, board.height);

  const flicker = 1 + Math.sin(t * 9.3) * 0.02 + Math.sin(t * 23.7) * 0.015;
  const lightR = lightRadius() * flicker;

  // floor slabs
  for (const c of G.maze.cells) {
    const x = ox + c.x * tile, y = oy + c.y * tile;
    const h1 = hash2(c.x, c.y, G.depth + 3);
    const base = 34 + h1 * 16;
    bctx.fillStyle = `rgb(${base * 0.82 | 0},${base * 1.02 | 0},${base * 1.38 | 0})`;
    bctx.fillRect(x, y, tile, tile);
    bctx.strokeStyle = "rgba(0,0,0,0.35)";
    bctx.lineWidth = 1;
    bctx.strokeRect(x + 0.5, y + 0.5, tile - 1, tile - 1);
    // puddle sheen on some slabs
    if (h1 > 0.68) {
      bctx.fillStyle = "rgba(90,180,190,0.13)";
      bctx.beginPath();
      bctx.ellipse(x + tile * (0.3 + h1 * 0.4), y + tile * 0.68, tile * 0.3, tile * 0.13, 0, 0, Math.PI * 2);
      bctx.fill();
    }
    // cracks
    if (h1 < 0.3) {
      bctx.strokeStyle = "rgba(0,0,0,0.4)";
      bctx.beginPath();
      bctx.moveTo(x + tile * 0.2, y + tile * (0.3 + h1));
      bctx.lineTo(x + tile * 0.5, y + tile * 0.55);
      bctx.lineTo(x + tile * 0.78, y + tile * (0.4 + h1 * 0.5));
      bctx.stroke();
    }
  }

  drawGate(tile, ox, oy, t);
  for (const fl of G.flasks) if (!fl.got) drawFlask(fl, tile, ox, oy, t);
  for (const sh of G.shards) if (!sh.got) drawShard(sh, tile, ox, oy, t);
  drawStart(tile, ox, oy);

  // queued path dots
  if (G.path.length > 1) {
    bctx.fillStyle = "rgba(255,225,160,0.75)";
    for (const [px, py] of G.path) {
      bctx.beginPath();
      bctx.arc(ox + (px + 0.5) * tile, oy + (py + 0.5) * tile, Math.max(2, tile * 0.07), 0, Math.PI * 2);
      bctx.fill();
    }
  }

  drawWalls(tile, ox, oy);
  drawPlayer(tile, ox, oy, t);
  drawParticles(tile, ox, oy);

  // fog of war: explored stays dim, the rest is dark, lantern punches through
  fctx.clearRect(0, 0, fog.width, fog.height);
  fctx.globalCompositeOperation = "source-over";
  fctx.fillStyle = "rgba(4,7,13,0.965)";
  fctx.fillRect(0, 0, fog.width, fog.height);
  fctx.globalCompositeOperation = "destination-out";
  fctx.fillStyle = "rgba(0,0,0,0.64)";
  for (const key of G.explored) {
    const ex = key % G.maze.cols, ey = Math.floor(key / G.maze.cols);
    fctx.fillRect(ox + ex * tile - 1, oy + ey * tile - 1, tile + 2, tile + 2);
  }
  const pcx = ox + (G.player.px + 0.5) * tile, pcy = oy + (G.player.py + 0.5) * tile;
  const hole = fctx.createRadialGradient(pcx, pcy, tile * 0.4, pcx, pcy, lightR * tile);
  hole.addColorStop(0, "rgba(0,0,0,1)");
  hole.addColorStop(0.55, "rgba(0,0,0,0.92)");
  hole.addColorStop(1, "rgba(0,0,0,0)");
  fctx.fillStyle = hole;
  fctx.beginPath();
  fctx.arc(pcx, pcy, lightR * tile, 0, Math.PI * 2);
  fctx.fill();
  bctx.drawImage(fog, 0, 0);

  // warm lantern tint over the lit area
  const warm = bctx.createRadialGradient(pcx, pcy, 0, pcx, pcy, lightR * tile * 1.05);
  warm.addColorStop(0, "rgba(255,190,90,0.20)");
  warm.addColorStop(0.6, "rgba(255,160,60,0.07)");
  warm.addColorStop(1, "rgba(255,140,40,0)");
  bctx.fillStyle = warm;
  bctx.beginPath();
  bctx.arc(pcx, pcy, lightR * tile * 1.05, 0, Math.PI * 2);
  bctx.fill();

  drawMinimap(t);
}

function drawWalls(tile, ox, oy) {
  const thick = Math.max(5, tile * 0.22);
  for (const c of G.maze.cells) {
    const x = ox + c.x * tile, y = oy + c.y * tile;
    const shade = 0.85 + hash2(c.x, c.y, 11) * 0.3;
    const wallFill = `rgb(${52 * shade | 0},${60 * shade | 0},${80 * shade | 0})`;
    const capFill = `rgb(${86 * shade | 0},${98 * shade | 0},${128 * shade | 0})`;
    const segs = [];
    if (c.n) segs.push([x - thick / 2, y - thick / 2, tile + thick, thick]);
    if (c.s) segs.push([x - thick / 2, y + tile - thick / 2, tile + thick, thick]);
    if (c.w) segs.push([x - thick / 2, y - thick / 2, thick, tile + thick]);
    if (c.e) segs.push([x + tile - thick / 2, y - thick / 2, thick, tile + thick]);
    for (const [sx, sy, sw, sh] of segs) {
      bctx.fillStyle = "rgba(0,0,0,0.45)";
      bctx.fillRect(sx + 2, sy + 3, sw, sh);
      bctx.fillStyle = wallFill;
      bctx.fillRect(sx, sy, sw, sh);
      bctx.fillStyle = capFill;
      if (sw > sh) bctx.fillRect(sx, sy, sw, Math.max(2, thick * 0.32));
      else bctx.fillRect(sx, sy, Math.max(2, thick * 0.32), sh);
    }
    // moss flecks on some walls
    if (c.n && hash2(c.x, c.y, 23) > 0.72) {
      bctx.fillStyle = "rgba(84,150,104,0.55)";
      bctx.beginPath();
      bctx.arc(x + tile * hash2(c.x, c.y, 29), y, thick * 0.42, 0, Math.PI * 2);
      bctx.fill();
    }
  }
}

function drawGate(tile, ox, oy, t) {
  const x = ox + G.gate.x * tile, y = oy + G.gate.y * tile;
  const open = G.shardsGot >= 3;
  const pulse = 0.75 + Math.sin(t * 2.6) * 0.25;
  const glow = bctx.createRadialGradient(x + tile / 2, y + tile / 2, 2, x + tile / 2, y + tile / 2, tile * 1.15);
  glow.addColorStop(0, open ? `rgba(255,214,110,${0.55 * pulse})` : "rgba(232,182,76,0.22)");
  glow.addColorStop(1, "rgba(232,182,76,0)");
  bctx.fillStyle = glow;
  bctx.fillRect(x - tile, y - tile, tile * 3, tile * 3);
  // arch
  bctx.strokeStyle = open ? "#ffd76e" : "#a8842f";
  bctx.lineWidth = Math.max(3, tile * 0.11);
  bctx.beginPath();
  bctx.moveTo(x + tile * 0.22, y + tile * 0.92);
  bctx.lineTo(x + tile * 0.22, y + tile * 0.42);
  bctx.quadraticCurveTo(x + tile * 0.5, y + tile * 0.08, x + tile * 0.78, y + tile * 0.42);
  bctx.lineTo(x + tile * 0.78, y + tile * 0.92);
  bctx.stroke();
  // doorway
  bctx.fillStyle = open ? "rgba(255,232,170,0.92)" : "rgba(16,20,30,0.92)";
  bctx.beginPath();
  bctx.moveTo(x + tile * 0.3, y + tile * 0.92);
  bctx.lineTo(x + tile * 0.3, y + tile * 0.45);
  bctx.quadraticCurveTo(x + tile * 0.5, y + tile * 0.18, x + tile * 0.7, y + tile * 0.45);
  bctx.lineTo(x + tile * 0.7, y + tile * 0.92);
  bctx.closePath();
  bctx.fill();
  if (!open) {
    // sealing chains + shard sockets
    bctx.strokeStyle = "rgba(190,200,220,0.8)";
    bctx.lineWidth = Math.max(1.6, tile * 0.045);
    bctx.beginPath();
    bctx.moveTo(x + tile * 0.3, y + tile * 0.42); bctx.lineTo(x + tile * 0.7, y + tile * 0.78);
    bctx.moveTo(x + tile * 0.7, y + tile * 0.42); bctx.lineTo(x + tile * 0.3, y + tile * 0.78);
    bctx.stroke();
    for (let i = 0; i < 3; i++) {
      bctx.save();
      bctx.translate(x + tile * (0.36 + i * 0.14), y + tile * 0.3);
      bctx.rotate(Math.PI / 4);
      bctx.fillStyle = i < G.shardsGot ? "#ff8a3d" : "rgba(120,130,155,0.7)";
      const s = tile * 0.075;
      bctx.fillRect(-s / 2, -s / 2, s, s);
      bctx.restore();
    }
  }
}

function drawShard(sh, tile, ox, oy, t) {
  const cx = ox + (sh.x + 0.5) * tile, cy = oy + (sh.y + 0.5) * tile + Math.sin(t * 2.4 + sh.x) * tile * 0.05;
  const glow = bctx.createRadialGradient(cx, cy, 1, cx, cy, tile * 0.75);
  glow.addColorStop(0, "rgba(255,150,60,0.5)");
  glow.addColorStop(1, "rgba(255,120,40,0)");
  bctx.fillStyle = glow;
  bctx.fillRect(cx - tile, cy - tile, tile * 2, tile * 2);
  bctx.save();
  bctx.translate(cx, cy);
  bctx.rotate(Math.PI / 4 + Math.sin(t * 1.8 + sh.y) * 0.16);
  const s = tile * 0.34;
  const grad = bctx.createLinearGradient(-s / 2, -s / 2, s / 2, s / 2);
  grad.addColorStop(0, "#ffd9a0"); grad.addColorStop(0.5, "#ff8a3d"); grad.addColorStop(1, "#c24e12");
  bctx.fillStyle = grad;
  bctx.fillRect(-s / 2, -s / 2, s, s);
  bctx.strokeStyle = "rgba(255,240,210,0.9)";
  bctx.lineWidth = 1.6;
  bctx.strokeRect(-s / 2, -s / 2, s, s);
  bctx.restore();
}

function drawFlask(fl, tile, ox, oy, t) {
  const cx = ox + (fl.x + 0.5) * tile, cy = oy + (fl.y + 0.56) * tile;
  const bob = Math.sin(t * 2 + fl.x * 1.7) * tile * 0.02;
  bctx.fillStyle = "rgba(63,167,160,0.28)";
  bctx.beginPath(); bctx.arc(cx, cy + bob, tile * 0.3, 0, Math.PI * 2); bctx.fill();
  bctx.fillStyle = "#2e7f78";
  bctx.beginPath();
  bctx.ellipse(cx, cy + bob, tile * 0.15, tile * 0.19, 0, 0, Math.PI * 2);
  bctx.fill();
  bctx.fillStyle = "#9fe8df";
  bctx.beginPath();
  bctx.ellipse(cx, cy + bob + tile * 0.05, tile * 0.1, tile * 0.12, 0, 0, Math.PI * 2);
  bctx.fill();
  bctx.fillStyle = "#c9a35c";
  bctx.fillRect(cx - tile * 0.05, cy + bob - tile * 0.27, tile * 0.1, tile * 0.1);
}

function drawStart(tile, ox, oy) {
  const x = ox + G.start.x * tile, y = oy + G.start.y * tile;
  bctx.strokeStyle = "rgba(160,190,220,0.5)";
  bctx.lineWidth = 2;
  bctx.beginPath();
  bctx.arc(x + tile / 2, y + tile / 2, tile * 0.3, 0, Math.PI * 2);
  bctx.stroke();
  bctx.fillStyle = "rgba(190,215,240,0.75)";
  bctx.font = `${Math.max(10, tile * 0.34)}px Georgia, serif`;
  bctx.textAlign = "center"; bctx.textBaseline = "middle";
  bctx.fillText("↓", x + tile / 2, y + tile / 2 + 1);
}

function drawPlayer(tile, ox, oy, t) {
  let px = G.player.px, py = G.player.py;
  if (nudgeAnim) {
    const k = Math.sin(Math.min(1, nudgeAnim.t / 0.16) * Math.PI) * 0.09;
    px += nudgeAnim.dx * k; py += nudgeAnim.dy * k;
  }
  const cx = ox + (px + 0.5) * tile, cy = oy + (py + 0.5) * tile;
  const bob = G.player.moving ? Math.abs(Math.sin(t * 11)) * tile * 0.045 : Math.sin(t * 2.2) * tile * 0.015;
  const face = G.player.face;
  // shadow
  bctx.fillStyle = "rgba(0,0,0,0.45)";
  bctx.beginPath();
  bctx.ellipse(cx, cy + tile * 0.34, tile * 0.24, tile * 0.09, 0, 0, Math.PI * 2);
  bctx.fill();
  // cloak
  const cloak = bctx.createLinearGradient(cx, cy - tile * 0.4, cx, cy + tile * 0.36);
  cloak.addColorStop(0, "#4d74a8"); cloak.addColorStop(1, "#24395c");
  bctx.fillStyle = cloak;
  bctx.beginPath();
  bctx.moveTo(cx, cy - tile * 0.42 - bob);
  bctx.quadraticCurveTo(cx + tile * 0.3, cy - tile * 0.1 - bob, cx + tile * 0.26, cy + tile * 0.34);
  bctx.quadraticCurveTo(cx, cy + tile * 0.24, cx - tile * 0.26, cy + tile * 0.34);
  bctx.quadraticCurveTo(cx - tile * 0.3, cy - tile * 0.1 - bob, cx, cy - tile * 0.42 - bob);
  bctx.fill();
  bctx.strokeStyle = "rgba(232,182,76,0.75)";
  bctx.lineWidth = Math.max(1.4, tile * 0.04);
  bctx.beginPath();
  bctx.moveTo(cx - tile * 0.2, cy + tile * 0.3);
  bctx.quadraticCurveTo(cx, cy + tile * 0.2, cx + tile * 0.2, cy + tile * 0.3);
  bctx.stroke();
  // hood + face shadow
  bctx.fillStyle = "#16233a";
  bctx.beginPath();
  bctx.arc(cx, cy - tile * 0.26 - bob, tile * 0.17, 0, Math.PI * 2);
  bctx.fill();
  bctx.fillStyle = "#f2d8ae";
  bctx.beginPath();
  bctx.arc(cx + face * tile * 0.045, cy - tile * 0.24 - bob, tile * 0.105, 0, Math.PI * 2);
  bctx.fill();
  bctx.fillStyle = "#20304d";
  bctx.beginPath();
  bctx.arc(cx + face * tile * 0.075, cy - tile * 0.25 - bob, tile * 0.028, 0, Math.PI * 2);
  bctx.fill();
  // lantern in hand
  const lx = cx + face * tile * 0.34, ly = cy + tile * 0.08 - bob + Math.sin(t * 3.1) * tile * 0.02;
  const lg = bctx.createRadialGradient(lx, ly, 1, lx, ly, tile * 0.62);
  lg.addColorStop(0, "rgba(255,224,150,0.95)");
  lg.addColorStop(0.35, "rgba(255,190,90,0.4)");
  lg.addColorStop(1, "rgba(255,170,60,0)");
  bctx.fillStyle = lg;
  bctx.beginPath(); bctx.arc(lx, ly, tile * 0.62, 0, Math.PI * 2); bctx.fill();
  bctx.fillStyle = "#5a421c";
  bctx.fillRect(lx - tile * 0.075, ly - tile * 0.11, tile * 0.15, tile * 0.22);
  bctx.fillStyle = "#ffe6ae";
  bctx.fillRect(lx - tile * 0.045, ly - tile * 0.07, tile * 0.09, tile * 0.14);
  bctx.strokeStyle = "rgba(230,200,140,0.9)";
  bctx.lineWidth = 1.4;
  bctx.beginPath();
  bctx.arc(lx, ly - tile * 0.13, tile * 0.055, Math.PI, 0);
  bctx.stroke();
}

function drawParticles(tile, ox, oy) {
  for (const p of G.particles) {
    const alpha = Math.max(0, 1 - p.age / p.life);
    bctx.fillStyle = p.color;
    bctx.globalAlpha = alpha;
    bctx.beginPath();
    bctx.arc(ox + (p.x + 0.5) * tile, oy + (p.y + 0.5) * tile, p.size, 0, Math.PI * 2);
    bctx.fill();
  }
  bctx.globalAlpha = 1;
}

function drawMinimap(t) {
  const { cols, rows } = G.maze;
  const pad = 8;
  const tile = Math.min((minimap.width - pad * 2) / cols, (minimap.height - pad * 2) / rows);
  const ox = (minimap.width - tile * cols) / 2, oy = (minimap.height - tile * rows) / 2;
  mctx.fillStyle = "#0a0f18";
  mctx.fillRect(0, 0, minimap.width, minimap.height);
  for (const key of G.explored) {
    const x = key % cols, y = Math.floor(key / cols);
    const c = G.maze.at(x, y);
    mctx.fillStyle = "#24334d";
    mctx.fillRect(ox + x * tile, oy + y * tile, tile, tile);
    mctx.strokeStyle = "#7d90b5";
    mctx.lineWidth = Math.max(1, tile * 0.14);
    mctx.beginPath();
    if (c.n) { mctx.moveTo(ox + x * tile, oy + y * tile); mctx.lineTo(ox + (x + 1) * tile, oy + y * tile); }
    if (c.s) { mctx.moveTo(ox + x * tile, oy + (y + 1) * tile); mctx.lineTo(ox + (x + 1) * tile, oy + (y + 1) * tile); }
    if (c.w) { mctx.moveTo(ox + x * tile, oy + y * tile); mctx.lineTo(ox + x * tile, oy + (y + 1) * tile); }
    if (c.e) { mctx.moveTo(ox + (x + 1) * tile, oy + y * tile); mctx.lineTo(ox + (x + 1) * tile, oy + (y + 1) * tile); }
    mctx.stroke();
  }
  const seen = (x, y) => G.explored.has(y * cols + x);
  if (seen(G.gate.x, G.gate.y)) {
    mctx.fillStyle = "#e8b64c";
    mctx.fillRect(ox + G.gate.x * tile + tile * 0.18, oy + G.gate.y * tile + tile * 0.12, tile * 0.64, tile * 0.76);
  }
  for (const sh of G.shards) {
    if (sh.got || !seen(sh.x, sh.y)) continue;
    mctx.save();
    mctx.translate(ox + (sh.x + 0.5) * tile, oy + (sh.y + 0.5) * tile);
    mctx.rotate(Math.PI / 4);
    mctx.fillStyle = "#ff8a3d";
    const s = Math.max(4, tile * 0.52);
    mctx.fillRect(-s / 2, -s / 2, s, s);
    mctx.restore();
  }
  for (const fl of G.flasks) {
    if (fl.got || !seen(fl.x, fl.y)) continue;
    mctx.fillStyle = "#3fa7a0";
    mctx.beginPath();
    mctx.arc(ox + (fl.x + 0.5) * tile, oy + (fl.y + 0.5) * tile, Math.max(2.4, tile * 0.26), 0, Math.PI * 2);
    mctx.fill();
  }
  // keeper dot with pulse ring
  const px = ox + (G.player.px + 0.5) * tile, py = oy + (G.player.py + 0.5) * tile;
  mctx.strokeStyle = `rgba(255,233,176,${0.55 + Math.sin(t * 3.4) * 0.3})`;
  mctx.lineWidth = 1.6;
  mctx.beginPath();
  mctx.arc(px, py, Math.max(5, tile * 0.55) + Math.sin(t * 3.4) * 1.6, 0, Math.PI * 2);
  mctx.stroke();
  mctx.fillStyle = "#ffe9b0";
  mctx.beginPath();
  mctx.arc(px, py, Math.max(3, tile * 0.32), 0, Math.PI * 2);
  mctx.fill();
}

/* ---------------- main loop ---------------- */
let lastNow = performance.now();
let dripTimer = 4;
function frame(now) {
  const dt = Math.min(0.05, (now - lastNow) / 1000);
  lastNow = now;
  if (G.mode === "playing") {
    G.elapsed += dt;
    G.levelElapsed += dt;
    G.oil = Math.max(0, G.oil - dt * 0.32);
    if (G.oil <= 0 && !G._dryWarned) {
      G._dryWarned = true;
      toast("The lantern is dry — find an oil flask, keeper");
    }
    if (G.oil > 5) G._dryWarned = false;
    dripTimer -= dt;
    if (dripTimer <= 0) { dripTimer = 3 + Math.random() * 6; sfx.drip(); }
    // walk the queued path
    if (G.path.length) {
      const [tx, ty] = G.path[0];
      const dx = tx - G.player.px, dy = ty - G.player.py;
      const dist = Math.hypot(dx, dy);
      const step = 6.2 * dt;
      G.player.moving = true;
      if (dx) G.player.face = dx > 0 ? 1 : -1;
      if (dist <= step) {
        G.player.px = tx; G.player.py = ty;
        G.player.cx = tx; G.player.cy = ty;
        G.path.shift();
        arriveAt(tx, ty);
      } else {
        G.player.px += (dx / dist) * step;
        G.player.py += (dy / dist) * step;
      }
      markExplored();
    } else {
      G.player.moving = false;
    }
    updateHud();
  }
  if (nudgeAnim) {
    nudgeAnim.t += dt;
    if (nudgeAnim.t > 0.16) nudgeAnim = null;
  }
  for (const p of G.particles) {
    p.age += dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vy += 1.6 * dt;
  }
  G.particles = G.particles.filter((p) => p.age < p.life);
  if (G.toastTimer > 0) {
    G.toastTimer -= dt;
    if (G.toastTimer <= 0) $("toast").hidden = true;
  }
  draw(now);
  requestAnimationFrame(frame);
}

/* ---------------- input ---------------- */
const KEY_DIRS = {
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
  ArrowRight: [1, 0], KeyD: [1, 0],
};
document.addEventListener("keydown", (ev) => {
  if (KEY_DIRS[ev.code]) {
    ev.preventDefault();
    ensureAudio();
    if (G.mode === "title") { newRun(); return; }
    const [dx, dy] = KEY_DIRS[ev.code];
    tryStep(dx, dy);
  } else if (ev.code === "KeyP" || ev.code === "Escape") {
    togglePause();
  } else if (ev.code === "KeyM") {
    toggleSound();
  } else if (ev.code === "KeyR" && G.mode === "playing") {
    const oil = G.oil;
    setupDepth(G.depth, false);
    G.oil = Math.max(oil, 60);
    toast("Depth reset — the halls rearrange themselves");
    updateHud();
  } else if (ev.code === "Enter" || ev.code === "Space") {
    if (G.mode === "title") { ensureAudio(); newRun(); }
    else if (G.mode === "levelclear") descend();
    else if (G.mode === "won") newRun();
  }
});
board.addEventListener("click", (ev) => {
  ensureAudio();
  if (G.mode !== "playing") return;
  const rect = board.getBoundingClientRect();
  const mx = (ev.clientX - rect.left) * (board.width / rect.width);
  const my = (ev.clientY - rect.top) * (board.height / rect.height);
  const { tile, ox, oy } = geometry();
  const cx = Math.floor((mx - ox) / tile), cy = Math.floor((my - oy) / tile);
  if (cx >= 0 && cy >= 0 && cx < G.maze.cols && cy < G.maze.rows) clickToWalk(cx, cy);
});
let touchStart = null;
board.addEventListener("touchstart", (ev) => {
  touchStart = [ev.touches[0].clientX, ev.touches[0].clientY];
}, { passive: true });
board.addEventListener("touchend", (ev) => {
  if (!touchStart || G.mode !== "playing") return;
  const dx = ev.changedTouches[0].clientX - touchStart[0];
  const dy = ev.changedTouches[0].clientY - touchStart[1];
  touchStart = null;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
  ensureAudio();
  if (Math.abs(dx) > Math.abs(dy)) tryStep(Math.sign(dx), 0);
  else tryStep(0, Math.sign(dy));
}, { passive: true });

function togglePause() {
  if (G.mode === "playing") { G.mode = "paused"; show("overlay-pause"); $("btn-pause").textContent = "Resume"; }
  else if (G.mode === "paused") { G.mode = "playing"; show(null); $("btn-pause").textContent = "Pause"; }
}
function toggleSound() {
  G.sound = !G.sound;
  $("btn-sound").textContent = G.sound ? "Sound on" : "Sound off";
  $("btn-sound").setAttribute("aria-pressed", String(G.sound));
  if (G.sound) ensureAudio();
}
$("btn-start").addEventListener("click", () => { ensureAudio(); newRun(); });
$("btn-new").addEventListener("click", () => { ensureAudio(); newRun(); });
$("btn-again").addEventListener("click", () => { ensureAudio(); newRun(); });
$("btn-next").addEventListener("click", () => { ensureAudio(); descend(); });
$("btn-pause").addEventListener("click", togglePause);
$("btn-resume").addEventListener("click", togglePause);
$("btn-sound").addEventListener("click", toggleSound);
$("btn-help").addEventListener("click", () => show("overlay-help"));
$("btn-title-help").addEventListener("click", () => show("overlay-help"));
$("btn-help-close").addEventListener("click", () => show(G.mode === "title" ? "overlay-title" : null));

/* ---------------- screenshot staging (?shot=…) ----------------
   Real renders of the game's own code, posed deterministically so the
   entry screenshots show the title, a run under way, the third depth,
   and the dawn. Normal play never passes ?shot. */
function stageWalk(targetX, targetY, fraction) {
  const path = bfsPath(G.maze, G.player.cx, G.player.cy, targetX, targetY) || [];
  const steps = Math.floor(path.length * fraction);
  for (let i = 0; i < steps; i++) {
    const [x, y] = path[i];
    G.player.cx = x; G.player.cy = y; G.player.px = x; G.player.py = y;
    G.steps++;
    markExplored();
    for (const sh of G.shards) if (!sh.got && sh.x === x && sh.y === y) { sh.got = true; G.shardsGot++; }
    for (const fl of G.flasks) if (!fl.got && fl.x === x && fl.y === y) fl.got = true;
  }
  return path.slice(steps);
}
function nearestShard() {
  let best = null, bestLen = Infinity;
  for (const sh of G.shards) {
    if (sh.got) continue;
    const p = bfsPath(G.maze, G.player.cx, G.player.cy, sh.x, sh.y);
    if (p && p.length < bestLen) { bestLen = p.length; best = sh; }
  }
  return best;
}
function stageShot(kind) {
  G.runSeed = 20261212;
  if (kind === "title") {
    G.steps = 0; G.elapsed = 0;
    setupDepth(0, false);
    const sh = nearestShard();
    stageWalk(sh.x, sh.y, 0.4);
    G.steps = 0;
    G.mode = "title";
    show("overlay-title");
  } else if (kind === "play") {
    G.steps = 0; G.elapsed = 52.4;
    setupDepth(0, false);
    let sh = nearestShard();
    stageWalk(sh.x, sh.y, 1);
    sh = nearestShard();
    const rest = stageWalk(sh.x, sh.y, 0.35);
    G.path = rest.slice(0, 7);
    G.oil = 78;
    G.mode = "playing";
    show(null);
    toast("Ember shard 1 of 3 — the lantern burns brighter");
    G.toastTimer = 999;
  } else if (kind === "deep") {
    G.steps = 168; G.elapsed = 318.7;
    setupDepth(2, false);
    let sh = nearestShard();
    stageWalk(sh.x, sh.y, 1);
    sh = nearestShard();
    stageWalk(sh.x, sh.y, 1);
    sh = nearestShard();
    const rest = stageWalk(sh.x, sh.y, 0.4);
    G.path = rest.slice(0, 9);
    G.oil = 57;
    G.mode = "playing";
    show(null);
    $("objective").textContent = "Two shards burn in your satchel. One more unseals the Ember Vault gate.";
  } else if (kind === "win") {
    G.steps = 341; G.elapsed = 563.8; G.totalMapped = 71 + 64;
    setupDepth(2, false);
    stageWalk(G.gate.x, G.gate.y, 0.82);
    G.shardsGot = 3;
    G.shards.forEach((s) => { s.got = true; });
    G.oil = 34;
    G.mode = "playing";
    finishDepth();
  }
  updateHud();
}

setupDepth(0, false);
G.mode = "title";
show("overlay-title");
const shot = params.get("shot");
if (shot) stageShot(shot);
window.__lanterndeep = G;
requestAnimationFrame(frame);
