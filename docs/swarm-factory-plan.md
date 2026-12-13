# Swarm Factory — MVP Plan

Status: v1.0 shipped (trailer GIF deferred). Written 2026-11-27.
Companion files in this folder:

- `swarm-factory-NEXT.md` — session-start checklist, updated every work session
- `swarm-factory-api.d.ts` — the scripting API contract (source of truth for types)
- `swarm-factory-m0-spike.md` — the throwaway spike that gates the whole project
- `swarm-factory-escape-tests.md` — sandbox test suite, written before the interpreter

---

## 1. Locked decisions

| Decision | Choice |
|---|---|
| Team / pace | Solo, 4–8 h/week (weekend project) |
| Script language | TypeScript subset, typed from day one |
| Language front end | The real `typescript` package (parser + type checker), own interpreter |
| Script shape | One module, one exported `main(ctx)` entry point, any number of helper functions |
| Entry point | `export function main(ctx: RobotContext): Intent \| null` |
| Action model | Primitive, target-based commands. The script decides what and when. |
| Object model | One word, object. `ObjectKind` to scan, `ObjectId` to act. Kinds: item, structure, entity, resource. |
| Transport | No belts. Robots carry items. |
| Art | Programmer art, 32 px flat-top hexes |
| Backend | None. IndexedDB + JSON export. No accounts. |
| Sim rate | 20 UPS fixed, render interpolated at 60 fps |
| Map | Single 128×128 seeded hex map, hand-tuned ore patches |
| Renderer | PixiJS 8. ExcaliburJS 1.0 was evaluated and rejected on scalability; see §12. |

The API answers **how** to act on a target. The script answers **which** target,
**when**, and **why**. No `mineNearest`, no `deliverTo`, and no `craftNearest`:
those are the first helpers the player writes, and shipping them would remove
the lesson. `doCraft(recipe)` itself is a primitive command.

Deliberate simplifications for MVP: no electricity, no fluids, no belts, no
combat, no procedural generation, no tech tree UI, no multiplayer, no mods,
no localization, no mobile.

---

## 2. Capacity math

Total estimate: **195–270 h**.

| Pace | Calendar |
|---|---|
| 8 h/week | ~6 months |
| 6 h/week | ~8 months |
| 4 h/week | ~12 months |

The first playable proof lands at ~130 h (end of M4). That is too long to
wait for a fun check, which is why **M0 exists and is throwaway**.

---

## 3. Architecture decisions

| Area | Decision | Rationale |
|---|---|---|
| Process split | One Web Worker: sim + interpreter + parser. Main thread: Pixi + React + CodeMirror | Zero per-tick marshalling between sim and scripts |
| Type checking | Separate `lang` worker holding the TS language service | Debounced checks never stall the sim |
| Frame data | `postMessage` with transferables; **no `SharedArrayBuffer`** | No COOP/COEP headers, no Safari pain |
| Determinism | Fixed 20 UPS, entity-id evaluation order, seeded PRNG, snapshot-based resolution | Replays, speed controls, regression hashes |
| Arithmetic | `+ - * / sqrt` only in the sim; no `hypot`, no trig | IEEE-754 basic ops are bit-identical across engines; the rest are not |
| Movement | Continuous float positions, velocity integrated at the fixed step | Smooth motion without tile snapping |
| Collision | Robots repel each other from a tick-start snapshot; structures block by tile | Jostling, never deadlock; no command can be permanently blocked |
| Collision queries | Uniform grid rebuilt each tick | O(k) neighbours; all-pairs only matters past ~500 robots |
| Script time | `ctx.time` only, in milliseconds since world start. No tick counter is exposed. | One unit for players; ticks stay an engine detail |
| Persistence | IndexedDB autosave + JSON export/import, versioned schema | No server |
| Language execution | Tree-walking interpreter over `ts.Node` with a node-kind whitelist | Safe by construction; no `eval` anywhere |
| Script scope | One object containing only the API. No globals. | No ambient capabilities to escape |
| Snapshot rule | Every object handed to a script is a deep-frozen clone; an id is the only durable handle | No live references into the sim, so a retained value cannot leak state |
| Scanning | `scan(kind)` over the spatial hash; range comes from the scanner's `scanRadius` stat | One query replaces per-purpose "nearest" helpers and teaches arrays |
| Object state | `ScanHit.data`, typed per kind by `ObjectDataMap[K]` and inferred from the scanned kind | Autocomplete with no `any` and no casts in player code |
| Script instance | One module instance per robot, even for identical source | No cross-talk between robots |
| State | `ctx.memory` plus top-level `let`/`const`, 1 KB each, serialized per robot | Helpers can share state naturally |
| Budgets | 5,000 AST nodes per call; heap caps on strings/arrays; 20 log lines/sec | Bounded work per tick |

Repo shape:

```
src/
  sim/      worker: world, entities, systems, executor, tick loop
  vm/       ts front end, validator, interpreter, module state, budgets
  render/   pixi layers, atlas, camera, minimap
  ui/       react panels, inspector, editor, mission UI
  content/  items, recipes, missions, map seed (JSON)
  save/     schema, migrations
  lang/     language-service worker
```

### Movement and collision

Robots move continuously; they do not step tile to tile. Positions are floats in
tile units and the tick has a fixed duration. `ctx.pos` is still a tile — the one
containing the robot's centre — because that is the unit scripts reason in.

Collision is a velocity bias, never a constraint:

1. snapshot every robot's position at the start of the tick;
2. evaluate scripts in id order, reading that snapshot;
3. derive a desired velocity from each robot's current action;
4. add separation from nearby robots, computed from the same snapshot;
5. integrate once, with a fixed sub-step count.

Consequences that are deliberately not negotiable:

- **Robots never block each other.** Nearby robots scale desired speed down to
  25% and add a smoothed repulsion term, so a crowded robot still progresses
  toward its target. Jams slow the factory; they cannot stop it, and no action
  can hang.
- **No deadlock, so no API to detect it.** `moveTo` always arrives eventually and
  scripts never handle congestion. That is why `ctx.action` has no `blocked`
  flag.
- **A working robot is immovable.** Mining, putting and taking pin the robot;
  being shoved off its tile would fight the executor and could invalidate a
  range check that was true at the start of the tick.
- **Structures block by tile**, so robot-vs-structure is one array lookup. Only
  robot-vs-robot needs a neighbour query.
- **Resolution is order-independent.** With a snapshot, visiting robots in any
  order yields the same result, which is what keeps the replay hash stable when
  code is refactored.
- **Coincident positions are handled explicitly.** Two robots at the same point
  produce a zero-length separation vector; push along an axis chosen by id, never
  by randomness or an angle.

Collision makes these determinism rules load-bearing: `+ - * / sqrt` only in the
sim (no `Math.hypot`, no trig), neighbour lists sorted by `(distance, id)`, a
fixed sub-step count, and script-visible distances quantised so a one-ULP
difference cannot flip a script's comparison.

---

## 4. Milestones

| # | Milestone | Hours | Exit criteria |
|---|---|---|---|
| M0 | Spike (throwaway) | 20–30 | One robot mines, walks, deposits into one furnace, driven by a swappable function. **Kill/go gate.** |
| M1 | Skeleton | 10–15 | Worker sim at 20 UPS, pause/1x/2x/4x, Pixi grid + camera, tests green, static deploy |
| M2 | World & robots | 25–35 | A* movement, separation steering, selection, inspector, minimap; 200 robots at 60 fps; replay hash stable |
| M3 | Economy & executor | 35–45 | Items, structures, fuel, placement, hand-crafting. **Playable by hand with no scripts.** |
| M4 | Language & editor | 45–60 | Typed TS subset, helpers, module state, budgets, diagnostics, deploy, escape suite green |
| M5 | Close the loop | 15–20 | Robot build cost + `build`; program copy; economy tuned; robot #2 at ~15 min |
| M6 | Onboarding & content | 25–35 | Mission system + 5 missions, 10 items, save/load, diagnostics panel, settings |
| M7 | Ship | 15–25 | Perf, browser matrix, balance, itch.io page |

---

## 5. Milestone detail

### M0 — Spike (throwaway, 20–30 h)

No interpreter. No selection. No art. One screen, one robot, one ore patch,
one furnace, one `<textarea>` holding a hardcoded function that gets swapped
in on "Run".

- [ ] Vite + TS strict + Vitest; single page (2 h)
- [ ] 32×32 tile grid, fixed camera, canvas or Pixi (3 h)
- [ ] Robot with a continuous position, moving toward a target tile, plus robot-robot separation (5 h)
- [ ] One ore tile with a finite quantity; mining drains it over ticks (2 h)
- [ ] One furnace with an input buffer; depositing fills it (2 h)
- [ ] `main(ctx)` executed each sim tick against a fake context (3 h)
- [ ] `<textarea>` + Run that swaps the active function (2 h)
- [ ] One script variant that extracts a helper, to feel the difference (1 h)
- [ ] Fixed timestep + seeded RNG so runs are repeatable (2 h)
- [ ] Play for 10 minutes, write down what felt good and what didn't (1 h)

**Gate:** if watching this for ten minutes isn't satisfying, stop and re-scope.
Do not polish it. Do not keep it. See `swarm-factory-m0-spike.md`.

### M1 — Skeleton (10–15 h)

- [ ] Worker with accumulator loop, 20 UPS, pause, 1x/2x/4x (4 h)
- [ ] Snapshot buffer + transferable `postMessage`, render interpolation (4 h)
- [ ] Pixi init, grid layer, camera pan/zoom (3 h)
- [ ] Vitest unit test + Playwright smoke (2 h)
- [ ] Static deploy (1 h)

### M2 — World & robots (25–35 h)

- [ ] Chunked tilemap, terrain render, blocking tiles (6 h)
- [ ] Columnar entity store + spatial hash (5 h)
- [ ] A* with path cache, continuous movement, separation steering, immovable working robots (10 h)
- [ ] Click select, box select, hover highlight, inspector panel (6 h)
- [ ] Minimap (3 h)
- [ ] Determinism replay test: same seed + input log → same state hash (3 h)

### M3 — Economy & executor (35–45 h)

- [x] Item/recipe JSON schema, loader, validation (4 h)
- [x] Ground stacks, structure buffers, fuel slots (8 h)
- [x] Structures that run themselves: drill mines into its buffer, furnace smelts, assembler runs its recipe (10 h)
- [x] Placement mode: snap, ghost, validity, rotate, deconstruct (6 h)
- [x] Hand-crafting, inventory UI, recipe browser (6 h)
- [x] **Executor**: target identity, preemption, progress/done/failed, commitment window (8 h)
- [x] **Commands**: atomic range checks for `mine`, `put`, `take`, `build`,
  `construct`, and `craft`; movement is separate (6 h)

**Exit:** you can play the whole game by hand, with zero code.

> Post-v1.0 revision: the player inventory and ground stacks were removed.
> Items now live only in robot cargo or structure buffers, and every economy
> action is funded by the selected robots' combined cargo.

### M4 — Language & editor (45–60 h)

- [x] `swarm-factory-api.d.ts` as ambient global types (3 h)
- [x] `lang` worker: in-memory compiler host, diagnostics, completions (10 h)
- [x] Interpreter over `ts.Node`: expressions, statements, functions, arrays (14 h)
- [x] Module semantics: hoisting, helper functions, closures, exactly-one-`main` validation (5 h)
- [x] Top-level state: serialize `let`/`const` bindings with the save, per robot (4 h)
- [x] Subset validator + friendly unsupported-syntax errors (4 h)
- [x] Runtime boundary: deep-frozen `ctx`/`ScanHit` clones per evaluation, memory cap, step budget, log limit, seeded RNG (5 h)
- [x] Error reporting: line/column, halt reason, inspector integration (5 h)
- [x] CodeMirror 6: highlighting, diagnostics, completions, function outline, deploy (7 h)
- [x] Per-robot log and memory viewer; pause/step one robot is covered by the global pause (5 h)
- [x] Headless runner: `ModuleInstance` + `createContext` used by all unit tests (3 h)
- [x] Escape suite from `swarm-factory-escape-tests.md` (3 h)

**Exit:** escape suite green, including module semantics; 100 robots under budget
at 20 UPS; a script using three helpers runs identically to the inlined version;
a robot mines and delivers unattended for 10 simulated minutes.

### M5 — Close the loop (15–20 h)

- [x] Robot build cost, `doBuild("robot", tile)` (5 h)
- [x] Apply program to selection, local program library (4 h)
- [x] Economy tuning: robot #2 as a mid-goal, robot production as mid-goal (6 h)
- [x] Robot renaming, memory viewer in inspector (3 h)

### M6 — Onboarding & content (25–35 h)

- [x] Mission system: world-state predicates, hints, retry with restore (10 h)
- [x] Five missions authored (8 h)
- [x] Save/load/autosave, versioned schema, migration stub (6 h)
- [x] "Why did my robot stop" diagnostics panel (4 h)
- [x] Settings: colorblind palette, UI scale, autosave, keybind reference (4 h)

### M7 — Ship (15–25 h)

- [x] Perf pass, 512-robot stress test in CI, budget check (5 h)
- [x] Chrome / Firefox / Safari pass (5 h)
- [x] Balance pass (5 h)
- [x] itch.io page and build pipeline (4 h)
- [ ] Trailer gif capture (1 h, manual)

---

## 6. Content

Objects come in four kinds:

| Kind | Placed by | Occupies tiles | Moves | MVP members |
|---|---|---|---|---|
| Item | nobody — it is carried | no | with its holder | iron_ore, copper_ore, coal, iron_plate, copper_plate, iron_gear, copper_wire, circuit |
| Structure | the player | yes | no | drill, furnace, assembler, chest |
| Entity | the player | no | yes | robot |
| Resource | the map generator | yes | no | iron_vein, copper_vein, coal_vein |

Every object has an `ObjectKind` (what it is, used to scan) and an `ObjectId`
(which one it is, used to act on it). Resources yield items: `iron_vein` →
`iron_ore`, `copper_vein` → `copper_ore`, `coal_vein` → `coal`.

Recipes:

| Output | Inputs | Station |
|---|---|---|
| iron_plate | 1 iron_ore | furnace (coal) |
| copper_plate | 1 copper_ore | furnace (coal) |
| iron_gear | 2 iron_plate | assembler |
| copper_wire | 1 copper_plate → 2 | assembler |
| circuit | 1 copper_wire + 1 iron_plate | assembler |

Drills and furnaces burn coal. Assemblers do not — deliberate MVP simplification.
Structures run themselves once built and fuelled; robots only move items and
build things. A resource is an object with an id and may cover one or more
tiles; `mine` walks nothing, it works on the nearest tile of the vein.

Missions:

1. **Scan, walk, mine** — `scan`, a `length` check, `isInRange`, `moveTo`, and
   `mine`. The smallest useful script, and the first encounter with both an
   empty list and the move-then-act habit.
2. **Deliver** — a condition on `carrying`, `scan("furnace")`, and `put`.
3. **Extract a helper** — mission 2 now repeats the "scan, guard empty, act"
   pattern. Name it `mineNearest`, call it twice.
4. **Build a drill** — `build`, carrying the cost, then `take` from the drill's
   buffer.
5. **Two robots, two jobs** — separate module instances, separate state, and
   `scan("robot")` so they stop doubling up on the same vein.

---

## 7. MVP is done when

1. Five testers finish mission 5 unaided.
2. Time to first working loop under 8 minutes.
3. At least one tester extracts a helper function without being told to.
4. 60 fps with 50 robots jostling and 5k ground items; sim tick under 8 ms.
5. Save → refresh → load round-trips with no loss, including robot state.
6. Escape suite green: no `constructor`, `__proto__`, `Function`, `eval`,
   `globalThis`, `import`, or `postMessage` reachable or effective.
7. Chrome, Firefox, Safari; static build live on itch.io.

---

## 8. Cut line

If M4 or M6 overruns, ship without these, in order:

1. Assembler tier → hand-craft only
2. Coal fuel → structures run free
3. `build` → place structures manually
4. Missions down to 3

Never cut: the interpreter, the step budget, save/load, the inspector.
Never cut: helper functions. They are the educational product.

---

## 9. Working rules

- End every session by updating `swarm-factory-NEXT.md` with the next three tasks.
- Start every session by reading it.
- Tests are the memory you don't have after a week away. Keep the replay test
  and the escape suite green at all times.
- Never end a session with a red build.
- One demo-able build per milestone. Post at M5.
- If extracting a helper function is ever more awkward than copy-pasting the
  same block, stop and fix the language before adding content.
- Every `if` in every example, tutorial, and starter script uses braces, even
  for a single statement. The examples are the style guide; a player copying
  one should be copying a habit that survives the next edit.

---

## 10. Parking lot (post-MVP)

Electricity, conveyors as a throughput unlock, shared program objects
(reference instead of copy), structure state readout (`structureInfo`),
`drop`/ground logistics, script versioning and diffing, blueprint sharing via
URL, a "this looks repeated — extract a function?" nudge, async co-op,
classroom mode, mod API, Steam via Tauri, **robot upgrades (§11)**.

---

## 11. Post-v1.0: robot upgrades

**Status: partially landed.** The base robot now has a one-item holding slot and
zero inventory spaces, so inventory space is explicitly an upgrade-module stat.
The module item, installation UI, and the other upgrade stats remain future
work.

### The model

- A robot has exactly **one upgrade slot**.
- The slot takes one **upgrade module**, which improves one stat.
- The base chassis carries one item in its holding slot. A separate inventory
  starts at zero spaces; inventory modules add those spaces.
- Upgradeable stats: walk speed, mine speed, inventory space, script clock speed.
- These four are the initial set. The mechanism generalises to any chassis stat;
  `ctx.scanRadius` and `ctx.interactRadius` are the obvious next candidates,
  since they are already read-only robot properties.
- An **adapter** is also a module. It occupies the robot's one slot but holds
  **two or more** modules.
- Adapters cannot hold adapters. Depth is exactly one, always.

```
robot ── slot ──> module                  walk speed +30%
robot ── slot ──> adapter ──> module      walk +20%, capacity +20%
                           └─> module
robot ── slot ──> adapter ──> adapter     FORBIDDEN
```

("Adapter" is a suggestion for the in-game name. The technical description is
"upgrade slot module"; it is shorter, and it says what it does.)

### Why one slot

It keeps the choice legible and the balance flat. With one slot, every robot is
a statement about what it is for. With three, every robot gets a bit of
everything and the decision disappears.

### Why adapters cannot nest

Nesting makes the slot count unbounded — an adapter of adapters is just "more
slots with extra steps", and every balance question becomes a question about the
deepest legal tree. Depth one keeps the number of installed modules bounded by
the adapter's fixed size, so the stat ceiling is a constant you can reason about
and test.

### The balance rule an adapter must satisfy

An adapter holding two full-strength modules is **strictly better** than one
module: same slot, more effects. So the adapter has to cost something. Pick one:

- modules inside an adapter run at reduced effect (e.g. 60% each) — "one strong
  or two moderate", the cleanest and most legible option;
- the adapter adds mass, reducing base walk speed;
- the adapter is expensive enough that the early game cannot afford it.

The first is recommended: a pure tradeoff the player can feel without reading a
tooltip.

### Upgrades are invisible to scripts

This is the design payoff. Every upgraded stat is already a read-only property
on `ctx`:

| Upgrade | Visible to scripts as |
|---|---|
| inventory space | `ctx.capacity` |
| script clock speed | how often `main` is called |
| walk speed | nothing yet — movement is executor-side |
| mine speed | nothing yet — mining is executor-side |

So no new API surface and no script migration. The same script runs on a fast
robot and a slow one; the numbers it reads simply differ. That is also why the
script evaluation interval should be per-robot from M4 even though v1.0 ships a
single global value: a clock-speed module should be a value change, not a
refactor.

### What v1.0 must do now (about 2 h in total)

- **Derive stats, do not hardcode them.** `walkSpeed`, `mineSpeed`, `capacity`
  computed as `base + sum(modifiers)`. If the movement system reads a constant,
  retrofitting is a refactor of the movement system.
- **Version the robot record.** Adding `upgrades: []` later must be a migration,
  not a save-breaking change.
- **Keep the evaluation interval per-robot-capable** (already planned for M4).

### Open questions

1. **How is a module represented?** A module is carried, so by the object model
   it is an `ItemKind`. But an adapter holding modules is a *nested item*, and
   `ctx.carrying(item)` returns a flat count — it cannot represent "one
   adapter containing two speed modules". Options: install with a payload
   (`install(robotId, "adapter", ["speed", "capacity"])`), or consume the parts
   on install and record the result in `robot.upgrades`. The second keeps items
   flat.
2. **Where are modules made?** Assembler recipes are the obvious answer, and
   they give the assembler a reason to exist beyond gears and circuits.
3. **Can a module be removed?** Refitting is friendlier for experimentation, and
   it means the slot is live state in the save rather than a build-time
   constant.
4. **Does the slot drop on robot death?** Robots cannot die in MVP, so this only
   matters if combat or decay arrives.

### UI

One slot in the robot inspector. Drag a module from the inventory onto it and
see the stat delta before committing. With an adapter, show the nested modules
indented. Roughly 10–15 h including balance — which is exactly why it is parked.

---

## 12. Renderer evaluation — ExcaliburJS (2026-12-06)

**Decision: keep PixiJS.** A separate ExcaliburJS 1.0 project was built through
M2, benchmarked against the Pixi build, and then deleted. This section records
the result so the evaluation does not get repeated from memory.

### What was tested

The Excalibur project was deliberately engine-native, not a renderer swap. The
simulation moved out of the worker onto the main thread:

- terrain as a 128×128 Excalibur `TileMap`, scaled to 256², 384², and 512²;
- 200 to 3,200 robots as `Actor`s with `MotionComponent`;
- Arcade physics for robot-rock collision, soft steering for robot-robot
  separation;
- Excalibur pointer input, camera, `ScreenElement` marquee, and collision
  queries;
- no Web Worker and no replay-hash guarantee; the displayed hash was diagnostic
  only.

The Pixi build kept its worker simulation, chunked terrain textures, batched
sprite renderer, and deterministic snapshot path.

### Bug found during the port

Hard Arcade circle collisions deadlocked as soon as A* paths converged on the
same waypoint. The solver zeroed both bodies' velocities while the AI continued
pushing into the contact. After a 4× run, roughly 100 of 200 robots had near-zero
displacement over multiple seconds.

The fix was a `robots` collision group that excludes robot-robot hard contacts,
plus a soft separation term fed by `scene.physics.query` and capped at 65% of
desired speed. TileMap rocks remained hard Arcade collisions. This fixed the
stuck robots, but it also showed that the engine-native branch needed custom
traffic logic that the Pixi build already had in the worker.

### Benchmark setup

- Windows 11, Intel Core i7-10750H, NVIDIA RTX 2070.
- Headed Chromium, 1600×900, uncapped rAF
  (`--disable-gpu-vsync --disable-frame-rate-limit`).
- Temporary copies of both projects; the originals were untouched. The Pixi
  copy had `MAX_ROBOTS` raised from 512 to 4,096 for the stress cases.
- Map size and robot count were increased together: 128²/200, 256²/400,
  384²/800, 512²/1,600, 512²/3,200.
- Pixi numbers are stable 6-second samples. Excalibur’s default-view cases were
  bursty, so those were also probed per second for 30–45 seconds after a
  25-second warm-up. The ranges below reflect that.
- FPS is uncapped throughput, not display refresh. Values above 60 mean headroom
  at a normal 60 Hz cap; values below 60 mean real frame drops.

### Default camera (0.9×)

| Map | Robots | Pixi FPS | Pixi UPS | Pixi main-thread ms/frame | Excalibur FPS | Excalibur UPS | Excalibur main-thread ms/frame |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 128² | 200 | 3,498 | 20.0 | 0.26 | 275 | 20.3 | 3.6 |
| 256² | 400 | 3,433 | 20.0 | 0.28 | ~270 | 19.9 | ~3.7 |
| 384² | 800 | 2,262 | 20.2 | 0.43 | ~185 | 20.1 | ~4.5 |
| 512² | 1,600 | 1,010 | 20.2 | 0.98 | 9–95, bursty | ~20.2 | 9–70 |
| 512² | 3,200 | 585 | 20.2 | 1.69 | 4–11 | 11.9 | ~96 |

### Zoomed-out camera (0.2×)

| Map | Robots | Pixi FPS | Excalibur FPS | Excalibur UPS |
|---:|---:|---:|---:|---:|
| 128² | 200 | 4,245 | 69 | 20.6 |
| 256² | 400 | 3,162 | 34 | 20.3 |
| 384² | 800 | 2,156 | 31.5 | 19.6 |
| 512² | 1,600 | 917 | 18 | 19.5 |
| 512² | 3,200 | 516 | 6.4 | 10.2 |

Pixi held 20 UPS in every case. Startup time was similar for both builds,
about 1.1–1.8 s. Excalibur’s main-thread heap grew from roughly 81 MB at 200
robots to 841 MB at 3,200; Pixi’s page heap stayed around 13–22 MB, excluding its
worker.

### Interpretation

- At the M2 target size (128²/200), both are comfortable. Pixi has much more
  headroom; Excalibur is still above 60 fps in the default view, but only 69 fps
  zoomed out.
- Pixi scales to the largest stress case: 585 fps uncapped and 20 UPS at
  512²/3,200. It stays above 500 fps even zoomed out.
- Excalibur’s default view holds 60 fps through 384²/800. At 512²/1,600 it
  alternates between good windows and multi-second stalls of 9–18 fps. At
  512²/3,200 it cannot sustain the frame rate or the 20 UPS simulation rate.
- Zooming out is the worst case for Excalibur because `TileMap` draws many
  individual tiles. It drops below 60 fps at 256²/400 when zoomed out.
- The cold-start A* queue also hurts: at 512²/1,600 the first ~10 s run at
  9–18 fps while the main thread processes the initial path requests. The Pixi
  worker absorbs the same burst without affecting render FPS.

### Why

Pixi batch-renders chunk textures and sprites, and its simulation, A*, and
separation run in a Web Worker. The main thread stays nearly idle: 0.26 ms per
frame at baseline and 1.69 ms at 3,200 robots.

Excalibur ran A*, separation queries, and physics on the main thread. Every
wander path walks a full map-sized A* grid; at 512² that is 262k nodes per
search, eight searches per tick. Path waves therefore become multi-second frame
stalls. TileMap’s per-tile drawing compounds the problem at wide zoom. The soft
separation queries also scale with robot count.

### Decision

Keep PixiJS and the worker architecture. The separate Excalibur project was
deleted; M3 (economy and executor) proceeds on the Pixi build. Do not spend
milestone time on a renderer migration unless the requirements change.

If Excalibur is ever revisited, the minimum changes are: keep the simulation and
pathfinding in a worker, use chunked/batched terrain instead of TileMap for wide
views, and replace per-robot physics queries with the existing spatial hash.
Those changes would make it a different architecture, not a renderer swap.

### Caveats

- Pixi’s worker CPU is not included in the main-thread metrics; its 20 UPS tick
  rate confirms the worker kept up, but total CPU was not measured.
- Map and robot counts were increased together. The map-size effect is mostly
  startup, memory, A* cost, and zoomed-out rendering; robot count drives most of
  the frame cost.
- Excalibur’s numbers are ranges because main-thread pathfinding makes FPS
  bursty; a single short sample can land in a good or bad window.
- These results are from one machine and one browser. The relative result is
  strong enough to decide the renderer; exact numbers will vary.

