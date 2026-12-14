# Swarm Factory

A 2D top-down factory game where you program robots with TypeScript instead of
placing belts. Browser only, no backend.

The design documents live in [`docs/`](./docs): the plan, the scripting API
contract, the M0 spike, and the escape suite.

**Status: v1.0 - shipped.** The worker owns a fixed-step world with a finite
square map, a nine-tile (3×3) starting hub, 3 starting robots (hundreds
supported), structures, fuel, crafting, and executor actions. Items live only in
a robot's holding slot, its module-backed inventory, or structure buffers. A sandboxed TypeScript subset interpreter
runs one module per robot: helpers, closures, arrays, module state, seeded
randomness, logs, and typed intents. The in-app CodeMirror editor uses a
TypeScript language-service worker for diagnostics, completions, and an
outline, and runs the selected robot's own script. Robots can build more
robots, five missions teach the loop, and the whole world saves to IndexedDB or a
JSON file.
The static build ships with a strict CSP, a relative base, and an itch.io zip.

## Run

```
npm install
npm run dev        # http://127.0.0.1:5173
```

| Script | What it does |
|---|---|
| `npm run dev` | Vite dev server with HMR |
| `npm run build` | Type-check, then build to `dist/` |
| `npm run preview` | Serve the production build on :4173 |
| `npm test` | Unit tests (Vitest) |
| `npm run test:stress` | 512-robot scripted stress test |
| `npm run e2e` | Browser smoke tests on Chromium, Firefox, and WebKit |
| `npm run e2e:chromium` | Browser tests on Chromium only |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run verify` | Typecheck, unit tests, build, and dist security checks |
| `npm run package` | Build and zip `dist/` for itch.io |

`dist/` is a static bundle with a relative base, so it can be dropped on
itch.io as-is. `npm run package` writes `swarm-factory.zip` with `index.html` at
the archive root. Set `E2E_PORT=5181` to run the Playwright suite on another
port; install the browser matrix once with `npx playwright install`.

## Controls

| Input | Action |
|---|---|
| Left click | Select a robot or a world object; click empty ground to clear |
| Left drag | Box select all robots, else all buildings, else all ore in the box |
| Middle drag | Pan the camera |
| Right click | Ore: move and mine. Structure with selected robots: every robot moves there and each one carrying items tries to put them. One empty robot reaching a structure with takeable items opens the take interaction view. Other ground: move. |
| Wheel | Zoom |
| `Mod-Enter` | Run or stop the selected robot's script |
| horizontal / vertical | Switch the world view/information view split; drag the bar to resize |
| save / load | Write or restore the local autosave slot |
| export / import | Download or load a JSON save file |
| settings | Colorblind palette, UI scale, autosave, keybind reference |

On launch, the opening menu offers **new game** or **load game** and summarizes
the local autosave when one exists: elapsed world time, when it was last saved,
and its tick. The world stays paused behind the menu.

The world view shows the map, buildings, and robots. The information view shows
one **selection view** for the current selection:
**no selection view** when nothing is selected, a **robot selection view** for
one robot, a **multiple robots selection view** for more than one robot, and the
matching object selection view for a building or ore vein, such as the **hub
selection view** or **iron vein selection view**. When more than one building or
vein is selected it is the **multiple structures selection view** or **multiple
ore veins selection view**. Clicking a robot card or target row in a multiple
selection view selects that object alone and centres the camera on it;
right-clicking removes that object from the selection. The no selection view
holds the world panel, world
information, and missions. The world panel holds simulation speed,
save/load/export/import/settings, plan-placement buttons for furnace,
assembler, workbench, and chest, and diagnostics. Placing a plan is free;
scripts deliver the materials and construct it. Every context method that
returns an intent is prefixed with `do`; read-only and check helpers such as
`scan`, `check`, and `isInRange` are not. Both views share one workspace: the
information view is always docked, a single draggable bar sets the split, and
the editor header switches between a horizontal (stacked) and vertical
(side-by-side) orientation. The chosen layout is remembered in localStorage.

Selections are homogeneous by type. A box selects every robot inside it and
ignores buildings and ore; if it contains no robots, it selects every building
inside it and ignores ore; only when it contains neither does it select ore.
Clicking a robot, building, or ore vein narrows the selection to that one
object. The robot selection view and multiple robots selection view show the
held item, the separate inventory, and the current executor action. A selected
robot displays its scan radius on the map; selecting the hub shows its larger
40-tile scan field. Structure and ore selection views are
informational: they show buffers, storage contents, fuel, progress, recipe, and
plan progress. Right-click a structure with robots selected to send every
selected robot there; each robot carrying items tries to put them into that
structure, while empty robots just move into range. Use scripts for building,
supplying, and construction.

When exactly one empty robot right-clicks a hub, chest, plan, furnace,
assembler, or another structure with takeable items, the robot walks there and
the robot selection view becomes the **take interaction view**. It lists the
items the take command can withdraw: storage contents, plan input, or producer
output. Clicking one sends a take order. The view closes when the robot cannot
carry more, the items are gone, the robot leaves range, or the selection
changes.

## Economy

- **Items.** Iron ore, copper ore, coal, stone, iron plate, copper plate, iron
  gear, copper wire, circuit. Every item lives in a robot's holding slot, its separate
  inventory, or a structure's input, output, or fuel buffer. There is no player
  inventory and no ground storage.
- **Resources.** Iron, copper, coal, and stone form 1-7 tile veins that block
  movement and building placement. Node size scales with distance from the starting hub:
  single-tile nodes nearby, growing to seven-tile nodes at the map edge. Each
  tile adds 200 capacity. A vein starts full, never regenerates, and disappears
  forever when depleted. Robots mine from an entirely free square beside the
  vein. A multi-tile vein is one selectable object: clicking any covered tile
  highlights the whole vein. Veins render as one connected rounded mass with no
  internal grid lines; a single-tile vein is a circle.
- **Structures.** The fixed starting hub (3×3 tiles, 600 storage), furnace (6
  stone), assembler (8 iron plate + 4 iron gear + 2 circuit), workbench (4 stone
  + 6 iron plate), chest (4 iron plate, 200 storage). Every structure tile blocks
  pathfinding and robot movement; the hub cannot be built or deconstructed. A
  robot uses a structure from an entirely free neighbouring square whose centre
  is within one tile width of its nearest covered centre. At square centres, a
  single-tile structure therefore has four orthogonal approach slots, but its
  one busy flag allows only one robot to interact at a time; the others wait.
  Multi-tile
  structures are one selectable object: clicking any covered tile targets the
  structure. Footprints render as one connected rounded mass with no internal
  grid lines.
- **Busy and interaction time.** Each structure or ore tile has its own busy
  flag. One robot interacts at a time; other robots wait or use another tile of
  the same multi-tile structure. Mining takes 3s, taking 2s, putting 1s,
  constructing 2s, and building 1s, with a 0.2s floor. Robots expose `ctx.busy`
  and scan hits expose `data.busy`.
- **Construction plans.** `ctx.doBuild(kind, point)` places a plan, not a finished
  building. Plans occupy their tile, block other plans, and accept only the
  exact build-cost items up to their recipe amounts. Once every material is
  delivered, `ctx.doConstruct(id)` finishes the plan; the stored materials are
  consumed and the building starts working.
- **Recipes.** Furnace: iron/copper ore → plate. Assembler: iron gear, copper
  wire, circuit. Assemblers fix their recipe at build time. Producers keep their
  output in a capped buffer and pause when it is full; items never spill onto
  the ground.
- **Fuel.** Coal is 10 fuel units. Furnaces consume 1 fuel per craft;
  assemblers do not burn fuel. Coal goes to the fuel slot automatically.
- **Crafting.** There is no player crafting. Robots hand-craft through
  `ctx.doCraft(recipe)`, and assemblers automate their installed recipe. A robot
  can use inputs from its holding slot, its inventory, or storage containers in
  interaction range. Its hands must be empty or holding one of the recipe
  inputs, and the product ends up in its holding slot. Multi-unit recipes put
  the overflow into inventory if there is room. Hand-crafting ignores station
  and fuel requirements; assemblers remain the automated option.
- **Deconstruction.** There is no deconstruction command. Finished structures
  stay in place with their stored input, output, and fuel.
- **Robots.** A new robot costs 8 iron plate, 4 iron gear, 1 circuit, and
  2 copper wire. `ctx.doBuild("robot", point)` pays from the building robot's
  cargo. New robots start idle with their own blank script, ready to be selected
  and programmed. Each new robot takes the first free human name from a fixed
  list (three female and three male per initial); names can be changed in the
  inspector.
- **Holding and inventory.** Every robot has one holding slot and a separate
  inventory. The base chassis has **zero inventory spaces**: inventory space is
  an upgrade module, not a base stat. Picking up a new item automatically stows
  the currently held item first when there is inventory room; otherwise the
  pickup fails. The held item is drawn ahead of the robot in its movement
  direction and shown in the inspector. Saving and loading preserves the holding slot, inventory, and
  installed spaces.
- **Starting state.** New games start with an empty nine-tile hub and three
  robots on the ring around it. The first plates come from mining iron ore and
  hand-crafting with `ctx.doCraft`. Once a structure holds items, right-clicking it
  with one empty robot opens the take interaction view; with items in hand,
  right-click the same structure to unload. Scripts use `ctx.doTake` and `ctx.doPut`
  for exact amounts.

## Balance

New games start with an empty hub. Mining 6 stone funds the first furnace, then
the furnace turns ore into plates. The base robots can carry only one item each.
Right-clicking a stocked structure with one empty robot opens the take
interaction view; scripts can move exact amounts with `ctx.doTake` and `ctx.doPut`.
Inventory modules are the upgrade path for larger loads; the module item and
installation UI are not in this build yet, so treat the current build order as
work in progress. The second robot still needs a working plate/gear/circuit
line, which is the intended mid-game goal.

| Item | Cost |
|---|---|
| Furnace | 6 stone |
| Assembler | 8 iron plate, 4 iron gear, 2 circuit |
| Workbench | 4 stone, 6 iron plate |
| Chest | 4 iron plate |
| Robot | 8 iron plate, 4 iron gear, 1 circuit, 2 copper wire |

Coal is 10 fuel units. Furnaces burn one unit per craft; assemblers do not burn
fuel. Ore is finite: each vein tile adds 200 capacity, and a fully depleted vein
is removed for good.

A **workbench** has one pattern: any craftable intermediate item. Setting a
pattern exposes its recursively expanded base resources as scannable `required`
and `stored` lists. Deliver those items, then a robot can use `ctx.doCraftAt` to
make the pattern. Crafting takes one second per recursive base-resource item;
smelting coal is not counted. A robot can set the pattern with
`ctx.doSetPattern`, or the player can choose it in the workbench selection view.

## Executor

Robot orders carry a target identity, progress, and done/failed reason. A
different target preempts the current action; re-issuing the same target
preserves progress. Script intents are atomic: they never walk toward their
target. If the robot is not standing in an entirely free square next to the
target and within one tile width of its nearest covered centre, the intent
fails immediately with "out of range"; the script must move
first.

Manual right-click orders are contextual: ore is mined, every selected robot
walks to a structure, robots carrying items try to put them, and empty robots
move into range; empty ground is a move. When a structure or vein covers
several tiles, the clicked tile is the target if it is reachable; otherwise the
robot falls back to another reachable tile of the same target. A right-click
command flashes a green square outline rotated 45 degrees and sized to 80% of a
tile at the target:
centered on the clicked tile for structures and ore, or at the exact point for
a ground move. One empty robot
reaching a structure with takeable items opens the take interaction view.
Context actions walk to a free orthogonal approach square first and then finish
the task; if the target tile is busy, the robot waits for it to free up.
Working
robots are immovable, and actions are visible in the information view.

## Scripting

Each robot owns one file named `<robot name>.ts` with exactly one exported
`main(ctx: RobotContext): Intent | null` and any number of helpers. Helpers are
hoisted, may recurse, and close over per-robot top-level state. Each robot gets
its own module instance; two robots running the same source never share state.

The API is deliberately primitive: `scan(kind)`, `carrying()`, `has(item, n)`,
`isInRange`, `distanceTo`, `moveTo`, `mine`, `put`, `take`, `build`, `construct`,
`stop`, `craft`, `error`, `check`, `wait`, `log`, `random`, `busy`, `time`, and
`memory`.
`ctx.carrying()` returns the item in the holding slot or null; `ctx.has` counts
the holding slot plus inventory. `moveTo` and scan positions are exact
points; robots stop anywhere, and integer coordinates are square centres.
`isInRange(point)` means an entirely free neighbouring square within one square
step of that point's centre, and `build` uses the square containing its point
argument. `put` can omit the item to offer
every carried item the target accepts, and can omit the count to offer them
all. `ctx.doStop(id, message?)` stops another robot in range, clearing its path
and current action and writing a timestamped line to its log that names the
stopping robot and the optional message. `ctx.error(message)` halts the calling
robot with that message; the hub selection view lists every robot stopped by an
error and centres the camera on the one you click. `ctx.busy` and each scan hit's
`data.busy` show interaction locks. `build`
accepts structures and `"robot"`. The script chooses targets and timing; the
executor runs one intent per robot and preserves progress when the same intent
is returned again. `ctx.log(value)`
accepts any value: strings print as-is, other values print as indented JSON,
and every line is prefixed with the simulation time. Every script-visible object
also has an informative `toString()` that renders its properties as compact
JSON, with cycle markers for circular references. `ctx.scan("iron_vein")`
returns one hit per ore structure; `data.amount` is the current ore and
`data.max` is its capacity, while `pos` is the nearest vein tile. The hub
projects a 40-tile scan field: while a robot stands inside it, scan also
returns everything in that field, and when the robot's own 16-tile disc is
wholly inside it the hub field alone is queried. `ctx.scan("plan")` returns
construction plans; `data.kind` names the planned building, and `data.required`
/ `data.stored` show the exact build cost and the materials delivered so far.

Only a Running script is polled for intents. Run starts polling the selected
robot's file, and Stop halts it. The header's Format button, or Alt+Shift+F
while the editor is focused, rewrites the current buffer through the TypeScript
document formatter with two-space indentation. The editor inserts a literal tab
rendered two columns wide, and hovering a function or property shows its
signature and documentation. Editing the file stops a running script
immediately, releasing its current action; press Run to compile and start the
edited source. A manual move or tool action sets that robot to Controlled and
stops the script; when the action finishes the robot becomes Stopped. It does
not resume automatically. The status dot is green while Running, red while
Stopped, and yellow while Controlled.

`ctx.check(intent)` returns `{ ok, possible, reason }` using the same range,
material, hand, capacity, target-busy, and plan rules as the executor, without
issuing the intent. `ok` is true when the intent can run; otherwise `reason`
names the blocker, such as `"out of range"`, `"target busy"`,
`"target storage full"`, `"robot full"`, or `"target empty"`. `possible` remains
an alias of `ok`. Scripts use it to decide whether to move first or choose
another task.

The editor shows TypeScript diagnostics (syntax, types, and missing API names),
completions from the API contract (including `ctx.` members), and a function
outline. Run compiles the
buffer, resets top-level state, preserves memory, and starts it. Saved programs
live in a local library and can be loaded into the editor or run directly on the
selected robot. The robot selection view shows the file name, run status, error
line, a memory snapshot, and a rename field. Its **Log** section has a
scrollable read-only textbox with timestamped `ctx.log` lines and returned
intents, a Clear button, and two per-robot options: **Keep only most recent**
clears the log before each `main` call, and **Log intent** records the intent
`main` returns. Both are checked by default; unchecking Keep only most recent
appends new lines instead of replacing the previous call's lines.

Safety is structural rather than a name blocklist:

- Player code is parsed and validated against an AST whitelist, then executed
  by our tree-walking interpreter. There is no `eval`, `new Function`, or JS
  `Function` constructor path.
- Values handed to code are wrapper objects with no JavaScript prototype.
  `constructor`, `prototype`, and `__proto__` always read as undefined.
- `ctx`, `ScanHit`, `pos`, `data`, and `action` are frozen snapshots rebuilt per
  evaluation; writes to them are inert. Writes persist only through
  `ctx.memory` and top-level bindings, each capped at 1 KB serialized.
- Budgets: 5,000 AST nodes per call, call depth 200, strings 64 KB, arrays
  10,000 elements, 20 log lines per second.
- `Date`, `performance.now`, and `Math.random` are absent; `ctx.random()` is a
  per-robot seeded PRNG and `ctx.time` is the only clock.

The escape suite in `tests/unit/escape.test.ts` covers ambient capabilities,
dynamic construction, prototype pollution, live-reference mutation, resource
limits, determinism, and module semantics.

## Missions, saves, and settings

Five missions teach the loop in order: build a furnace with a script, smelt a
plate, run a robot script, build an assembler, and grow the swarm. Each mission
has a hint and captures a checkpoint when it starts; retry restores that
snapshot.

The simulation can be captured as a versioned JSON document: seed, tick, ore
structures, structures, every robot's position/holding/inventory/path/action, script
sources, top-level state, memory, and PRNG state. Saves are validated before restore, and scripts are recompiled
through the same whitelist validator. The main thread stores autosaves in
IndexedDB every 30 seconds with a wall-clock timestamp; the opening menu shows
that timestamp and the save's elapsed world time. Save/load and JSON
export/import are also in the HUD. Loading a save reconstructs paths and resumes
the fixed-step timeline.

Settings persist in localStorage: colorblind-safe robot tints, UI scale, and
autosave. The keybind reference lives in the same panel.

## Architecture

```
src/
  content/   JSON items/recipes/structures + validator
  sim/       worker: terrain, robots, spatial hash, A*, economy, executor
  vm/        TypeScript validator, interpreter, sandbox values, built-ins
  lang/      TypeScript language-service worker + main-thread client
  render/    Pixi chunks, structures, ghost, camera, interpolation, minimap
  ui/        React world view, selection views, recipes, missions
  save/      versioned save schema and IndexedDB storage
  client.ts  main-thread glue: worker <-> scene <-> React
docs/        design documents
tests/       unit (Vitest) and e2e (Playwright)
```

The simulation is authoritative and lives in a worker. The main thread never
mutates game state; it sends orders and receives snapshots.

```
sim worker                               main thread
  fixed 20 UPS accumulator
  applyOrders -> scripts -> executor -> movement
  structures -> resources -> crafting
  postMessage(snapshot + state + scripts, [transferables])
        ───────────────────────────────▶  interpolate at 60 fps (Pixi)
                                          React HUD, information view, minimap
        ◀───────────────────────────────  orders: move/mine/context/take/put/
                                          build; run/stop/write/rename

lang worker
  real TypeScript parser + checker over virtual lib/api/script files
        ───────────────────────────────▶  diagnostics, completions, outline
```

- **Fixed timestep.** Every tick is 50 ms and identical. Speed multiplies how
  many ticks run, never the tick size, so 1× and 4× reach the same state at the
  same tick.
- **Chunked terrain.** The map is 16 chunks of 32×32 square tiles. Blocking is
  a tile lookup; the renderer culls chunks outside the viewport and draws each
  chunk as a pre-rendered half-resolution square texture.
- **Columnar robots.** Positions, states, goals, paths, holding slots,
  inventories, and action fields
  live in parallel typed arrays. Robot sprites match the 0.3-tile collision
  radius. Snapshots are a packed `Float32Array`; the
  world-state message carries the smaller economy payload.
- **Spatial hash.** Rebuilt from a tick-start snapshot, so separation is
  order-independent. Neighbours are visited by `(distance, id)`. Nearby robots
  scale desired speed down and add a smoothed repulsion term, so crowds
  compress and flow instead of stopping dead. Repulsion that pushes directly
  against the chosen route is discarded, so a crowd cannot cancel forward
  progress. Movement targets are exact points; A* remains an internal route
  planner around blocked tiles, and robots skip waypoints instead of snapping
  onto them.
- **Square A* + cache.** Eight-connected square tiles with an octile heuristic
  and `(f, h, node)` tie-breaking. Structures feed a blocking predicate and a
  path cache version. Eight searches run per tick. Movement ignores the waypoint
  chain whenever the final goal is in a clear straight line: robots steer
  directly at the target and only follow tile waypoints to get around an
  obstacle.
- **Interpolation.** The renderer blends the previous and newest snapshot, which
  lags one tick but never stutters.
- **Determinism.** No `Math.random`, no `Date`, no trig in the sim. Seeded
  `mulberry32`, `+ - * / sqrt` only, and `hashWorld` covers robots, economy,
  scripts, and PRNG state. The replay test drives the same input log twice and
  compares hashes.
- **Security.** The production build injects a CSP with `script-src 'self'` and
  no `unsafe-eval`; Pixi's CSP polyfill removes its shader-time `new Function`
  requirement. `npm run check:dist` fails on dynamic-execution tokens in
  first-party chunks, a missing CSP, or absolute asset paths. Third-party
  chunks (`vendor-*`) are audited separately because their fallback code is
  inert in this build.
- **Performance.** The stress test runs 512 scripted robots for 120 ticks in
  about 2–3 s on this machine (~18–24 ms/tick, under the 50 ms budget). The
  headed browser holds 60 fps with 200 robots.

## M7 checklist

- [x] 512-robot scripted stress test in the unit suite
- [x] Performance pass: ~18 ms/tick at 512 robots; 60 fps at 200 in a headed window
- [x] Chromium, Firefox, and WebKit Playwright matrix (27 tests)
- [x] CSP with no `unsafe-eval` for first-party code; Pixi CSP polyfill
- [x] Dist check for dynamic execution, CSP, and relative asset paths
- [x] Relative-base static build and `swarm-factory.zip`
- [x] Balance pass and documented costs
- [x] itch.io store copy in `docs/itch.md`
- [ ] Trailer GIF capture (storyboard and build are ready; capture is manual)

## M6 checklist

- [x] Five missions with world-state predicates, hints, and retry checkpoints
- [x] Versioned save schema with validation before restore
- [x] Save/load, JSON export/import, and IndexedDB autosave
- [x] Deterministic restore: resources, structures, robots, paths, scripts, top-level state, memory, and PRNG state
- [x] "Why did my robot stop" diagnostics with concrete next steps
- [x] Settings: colorblind palette, UI scale, autosave, keybind reference

## M5 checklist

- [x] Robot build cost paid from cargo (`ctx.doBuild("robot", tile)`)
- [x] New robots spawn idle with their own blank script
- [x] Run a saved program on the selected robot
- [x] Local program library (localStorage)
- [x] Robot renaming and memory viewer
- [x] Economy tuned so the first robot is an early goal and the second needs a working plate/gear/circuit line
- [x] Unit coverage for scripted robot production

## M4 checklist

- [x] API contract as ambient global types
- [x] Language-service worker with diagnostics, completions, and outline
- [x] Interpreter: expressions, statements, functions, arrays, objects, closures
- [x] Module semantics: hoisting, helper functions, one exported main
- [x] Per-robot top-level state and memory, serializable for saves
- [x] Subset validator with specific unsupported-syntax messages
- [x] Frozen context/scan snapshots, memory cap, step budget, log limit, seeded RNG
- [x] Line/column errors and inspector integration
- [x] CodeMirror editor with lint, completion, outline, Run/Stop, library
- [x] Per-robot logs and memory viewer
- [x] Escape suite green
- [x] 100 scripted robots under budget
- [x] A three-helper script matches its inlined form
- [x] A robot mines and delivers unattended for 10 simulated minutes

M2–M6 remain green: chunked terrain, columnar robots, A*, separation, selection,
inspection, minimap, deterministic replay, economy, structures, scripting,
missions, saves, and 200 robots at 60 fps in a headed window. The browser matrix
passes in Chromium, Firefox, and WebKit. Remaining after v1.0: the trailer GIF,
localization, and any post-launch content.

## Notes

- There is no React StrictMode. Its double effect invocation would boot two Pixi
  renderers and two workers in development; the canvas is owned imperatively.
- Robots render as batched, tinted sprites rather than per-frame `Graphics`
  circles. Rebuilding 200 circle meshes every frame cost most of the frame
  budget; sprites keep the 200-robot scene at 60 fps.
- Robot hand-crafting deliberately ignores station and fuel requirements.
  Structures still use their real station recipes; assemblers trade automation
  and fuel-free processing for a fixed installation.
- The interpreter executes the TypeScript AST directly; type annotations are
  erased by the validator. The language worker uses the real TypeScript
  language service, but its output is advisory: Run re-validates the whitelist
  in the simulation worker.
- PixiJS is retained after an ExcaliburJS 1.0 evaluation. The benchmark and
  decision are in [`docs/swarm-factory-plan.md`](./docs/swarm-factory-plan.md)
  §12.
- Headless Chromium caps `requestAnimationFrame` at ~30 fps on this machine, so
  performance numbers must come from a headed window.
