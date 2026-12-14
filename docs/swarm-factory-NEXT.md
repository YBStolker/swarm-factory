# NEXT — read this before every session

Updated: 2026-12-06
Current milestone: **v1.0 shipped — trailer GIF and post-launch ideas remain**

## Session start ritual

1. Read this file top to bottom.
2. Run the test suite. If it is red, fix that first — nothing else.
3. Pick the first unchecked task below.
4. Work in one sitting. Do not start a second milestone.

## Next three tasks

- [ ] Capture the trailer GIF from a scripted factory run
- [ ] Post-launch: more missions/content
- [ ] Post-launch: localization and accessibility polish

## M7 definition of done (met except trailer)

- 512 scripted robots run for 120 ticks in ~2–3 s (~18–24 ms/tick).
- Chromium, Firefox, and WebKit all pass the eleven-test Playwright suite.
- The production build injects a CSP with no `unsafe-eval`; Pixi uses its CSP
  polyfill. `npm run check:dist` verifies no dynamic-execution tokens in
  first-party chunks, a present CSP, and relative asset paths.
- `npm run package` produces an itch.io-ready zip with `index.html` at the root.
- Balance costs are documented; store copy lives in `docs/itch.md`.
- The trailer GIF is the only deferred deliverable.

## M6 definition of done (met)

- Five missions check world predicates, show hints, and capture a retry
  checkpoint.
- Saves are versioned and validated; they include resources, structures,
  robots, paths, actions, scripts, memory, top-level state, and PRNG state.
- Save/load, JSON export/import, and 30-second IndexedDB autosave work.
- Save/load is deterministic across another 200 ticks in tests.
- The inspector explains why a robot stopped and what to do next.
- Settings persist colorblind tints, UI scale, and autosave.
- Malformed saves are rejected before the world is touched.

## M5 definition of done (met)

- `ctx.doBuild("robot", tile)` walks to the tile, consumes the robot cost from
  cargo, and spawns an idle scriptless robot.
- The build tool can place a robot from selected robot cargo.
- Saved programs can be applied directly to the current selection; the local
  library persists in localStorage.
- Robots can be renamed and their memory is visible in the inspector.
- Robot cost is 8 iron plate, 4 iron gear, 1 circuit, 2 copper wire: the first
  robot is an early goal, the second requires a working plate/gear/circuit line.
- Unit and browser tests cover robot production.

## M4 definition of done (met)

- A script is one module with exactly one exported `main(ctx)` and any number of
  helpers; helpers hoist, recurse, and close over shared state.
- The interpreter runs the validated TypeScript AST with arrays, objects,
  templates, `Map`/`Set`, optional chaining, nullish coalescing, destructuring
  rejected, and no host access.
- Every robot has its own module instance, top-level state, memory, and seeded
  PRNG. Redeploying resets top-level state and preserves memory.
- `ctx`, scan hits, positions, data, and actions are frozen snapshots; writes to
  them are inert. `ctx.memory` and top-level state are capped at 1 KB each.
- Budgets halt one robot without stopping the simulation: 5,000 AST nodes, call
  depth 200, strings 64 KB, arrays 10,000, logs 20/s.
- Errors carry a line and column into the inspector and editor.
- The language-service worker returns TypeScript diagnostics, completions, and
  a function outline; the CodeMirror editor deploys to selected robots.
- The escape suite is green, 100 scripted robots stay under budget, a
  three-helper script matches its inlined form, and one robot mines and delivers
  unattended for 10 simulated minutes.

## M3 definition of done (met)

- JSON content files for items, recipes, structures, and the starting inventory,
  validated at load.
- Finite iron, copper, and coal tiles; drills mine them into output buffers.
- Furnaces smelt ore with coal fuel; assemblers run a chosen recipe; chests
  store items.
- Structure input/output buffers, storage buildings, and a coal fuel slot.
- Build mode places construction plans. Plans reserve their tile, accept only
  their exact build cost, and become working buildings when a robot finishes
  them. Deconstruction refunds a finished building's cost but destroys stored
  contents; cancelling a plan loses delivered materials.
- Robot hand-crafting through `ctx.doCraft`, using hands, inventory, or storage
  containers in range. The product lands in the holding slot.
- Manual tools for mine/harvest, put, take, and deconstruct, plus direct
  structure deposit/collect.
- Executor actions have target identity, progress/done/failed state, are
  preempted by a different target, and preserve progress when the same target is
  re-issued.
- Every executor action is atomic: mine, put, take, build, construct, and craft
  never walk toward their target. They fail immediately when out of range.
  `ctx.check(intent)` previews the executor's verdict as
  `{ ok, possible, reason }`.
- Playable by hand with zero scripts.

## M2 definition of done (met)

- One 128×128 chunked map with blocking tiles.
- 200 robots in a columnar store with a per-tick spatial hash.
- A* pathfinding with a bounded cache, continuous movement and separation.
- Click select, box select, hover highlight, inspector, minimap.
- Working robots are immovable and do not receive separation.
- Same seed + input log produces the same replay hash.
- 200 robots render at 60 fps in a headed Chromium window.

## M0 definition of done (historical)


- One robot, one ore patch, one furnace, one `<textarea>`.
- Pressing Run swaps the active `main()` implementation.
- The robot mines ore, carries it, and fills the furnace unattended.
- A script using a helper function runs identically to one that inlines it.
- Two runs from the same seed produce the same result.
- I have played it for ten minutes and written down whether it is fun.

## Decisions made (append-only)

- 2026-12-12 — Only one object is selectable at a time. Selecting a robot
  clears any structure/ore target and every other robot; selecting a structure
  or ore vein clears the robot selection. Box select chooses the first robot in
  the box (lowest id), and shift no longer adds or removes selections. Target
  actions (collect, withdraw, deposit, construct, deconstruct) use the last
  selected robot as the active robot, and build mode keeps that robot for
  funding while a placement site is targeted.
- 2026-12-12 — Ore node size now scales with distance from the starting hub.
  Nodes within about 22 tiles are single hexes, then grow through two, three,
  four, five, and six hexes, reaching seven hexes around the map edge and
  corners. The generator places compact connected nodes directly instead of
  carving large blobs into many seven-hex veins. The opening iron node stays at
  tile (79, 62) as a single hex for the tutorial and smoke tests.
- 2026-12-12 — Structures and robots now have busy flags. Each structure or ore
  hex locks independently while a robot interacts with it, so a multi-hex
  structure can serve different hexes concurrently but only one robot per hex.
  Robots wait in place for a busy hex instead of failing. Interaction time is
  `max(0.2s, 1s × multiplier)`: mining 3x, taking 2x, putting 1x, constructing
  2x, building 1x, and robot-to-robot 2x reserved. `ctx.busy` exposes the
  robot's own state and scan hits expose `data.busy`; save schema is version 10.
- 2026-12-12 — Multi-hex structures are one selectable object. Clicking any
  covered hex targets the structure anchor, and the selection outline covers the
  whole footprint. A full hexagonal footprint (the 7-hex hub) renders as one
  larger pointy-top hexagon whose corners touch the outer sides of the
  surrounding grid hexes. Other multi-hex footprints fill as one connected mass
  with no internal strokes.
- 2026-12-12 — Multi-hex ore veins follow the same rule as structures. The
  client receives one resource entry per vein with its full tile list, clicking
  any covered hex highlights the whole vein, and ore is drawn above the terrain
  as one shape. Full hexagonal veins render as one larger turned hexagon; other
  compact veins render as a connected mass with only an outer outline. The baked
  terrain keeps grass under ore so no internal grid lines show through.
- 2026-12-12 — Selection sets are now homogeneous by type. A box selects every
  robot inside it and ignores buildings and ore; if it contains no robots it
  selects every building structure and ignores ore; only when it contains
  neither does it select ore veins. Click selection uses the same priority and
  narrows to one object. Multiple structures or veins are listed in the target
  panel, and target actions require a single target. This supersedes the earlier
  one-object box selection rule.
- 2026-12-12 — The hub projects a 40-tile scan field, 2.5 times the robot's
  16-tile radius. While a robot stands inside the field, scan covers the union
  of its own disc and the hub field; multi-hex targets are included when any
  covered tile is in range. When the robot disc lies wholly inside the hub field
  (distance + 16 <= 40), the hub range test runs first and the robot disc check
  is skipped, so points outside the larger field avoid the second distance
  calculation. Selecting the hub draws the 40-tile field.
- 2026-12-12 — `ctx.check` now returns `{ ok, possible, reason }`. `ok` is the
  primary verdict, `possible` stays as a backward-compatible alias, and `reason`
  is `"Ok"` or a specific blocker such as `"out of range"`, `"target busy"`,
  `"target storage full"`, `"robot full"`, or `"target empty"`. The executor's
  own failure labels are unchanged.
- 2026-12-12 — Editing a robot's script in the editor stops a running script
  immediately, using the same control release as Stop: the current action and
  movement are cleared and the status becomes Stopped. The edited source is kept
  as a draft; Run recompiles and starts it.
- 2026-12-12 — `ctx.scan("plan")` returns construction plans as their own scan
  kind. Each plan hit has `kind: "plan"` and `data` with the planned structure
  (`kind`), exact `required` build cost, currently `stored` materials,
  `complete`, and `busy`. The hit id works with `ctx.doConstruct`. Scanning a
  structure kind such as `"drill"` still returns drill plans with `data.plan`
  true.
- 2026-12-12 — The world panel (title, speed, save/load/export/import/settings,
  diagnostics, build tools, and hint) moved from the world view into the info
  view. It is shown only when nothing is selected; robot selections show robot
  and script details, and structure/ore selections show target details instead.
  The world view now contains only the canvas, minimap, and notices.
- 2026-12-12 — `ctx.carrying` is now parameterless and returns the item in the
  robot's holding slot, or null when its hands are empty. `ctx.has(item, n)`
  still counts the holding slot plus the separate inventory. The old
  `carrying(item): number` query is removed, and the examples use `carrying()`
  for the held item and `has()` for counts.
- 2026-12-12 — The script editor header has a Format button between Run and
  Save. It formats the buffer through the TypeScript language service's document
  formatter with two-space indentation and tabs converted to spaces, then
  applies the result as one undoable editor change. Formatting a changed buffer
  stops a running script through the normal editor-change path.
- 2026-12-13 — Inventories are now sparse arrays of `{ item, count }` stacks.
  Helpers keep one positive stack per item and drop a stack when its count
  reaches zero. Iteration in saves, the UI, and hashes follows item order. Robot
  cargo storage stays columnar internally, while scans, save files, the UI, and
  scripts use the sparse shape. Save schema is version 11.
- 2026-12-13 — Alt+Shift+F formats the focused script buffer through the same
  language-service formatter as the Format button, as one undoable change.
- 2026-12-13 — `ctx.isInRange(point)` now takes a position instead of a scan id,
  so scripts can check any point without retaining the hit. It applies the same
  free-adjacent-hex and one-hex-step rule as the executor and returns false for
  points outside the map.
- 2026-12-13 — The script editor renders a tab as two columns wide, matching
  the formatter's two-space indentation.
- 2026-12-13 — Hovering a function or property in the script editor asks the
  TypeScript language service for quick info and shows the signature and JSDoc
  in a tooltip. The tooltip hides when the buffer changes.
- 2026-12-13 — `ctx.doPut(id, item?, n?)` can omit the item to put every carried
  item the target accepts, and can omit the count to offer every carried unit.
  Items the target does not accept stay in the robot.
- 2026-12-13 — Drills are removed. Ore is mined only by robot actions and
  scripts. The opening mission is now "Build a furnace", and the smelting
  mission only asks for a plate. Structures can no longer be placed on ore;
  save validation rejects old saves that contain drills.
- 2026-12-13 — `ctx.doStop(id, message?)` stops another robot in interaction
  range. It clears the target's script status, path, current action, and manual
  orders, and appends a timestamped line to the target's log naming the caller
  and the optional message. Stopping an already stopped robot is a no-op. The
  reserved robot-to-robot interaction delay is removed because stopping is
  immediate.
- 2026-12-13 — The map is square again. Tile `(x, y)` is centred exactly at world
  position `(x, y)`, so integer coordinates are square centres and each square
  spans ±0.5. The hub is a 3×3 footprint, movement and A* are eight-connected,
  ore nodes remain 1-7 tiles, and interaction range is one square step including
  diagonals. Save schema is version 12.
- 2026-12-13 — `ctx.error(message)` halts the calling robot with a script error
  carrying the message. The hub selection view lists every stopped robot with an
  error and its message; clicking an entry centres the camera on that robot.
- 2026-12-13 — The information view contains one selection view for the current
  selection. It is the "no selection view" when nothing is selected, a singular
  object name such as "hub selection view" or "robot selection view" for one
  object, and a "multiple ... selection view" such as "multiple robots selection
  view" when more than one is selected. The UI heading, container label, and
  documentation use these terms.
- 2026-12-13 — The hidden last-selected-robot executor is removed. Structure and
  ore selection views are informational: withdraw, deposit, collect, construct,
  and deconstruct buttons are gone. Manual build buttons, build mode, plan
  placement, and robot production are also removed; building, plan funding, and
  robot production are left to scripts through `ctx.doBuild`, `ctx.doPut`,
  `ctx.doTake`, and `ctx.doConstruct`.
- 2026-12-13 — With one empty robot selected, right-clicking a structure with
  takeable items moves the robot there and replaces the robot selection view
  with the take interaction view. It lists storage contents, plan input, or
  producer output; clicking an item sends a take order. The view closes when the
  robot cannot carry more, the items run out, the robot leaves range, or the
  selection changes. The take action now also withdraws delivered materials
  from construction plans.
- 2026-12-13 — Right-clicking any structure with one or more robots selected
  sends every selected robot to it. Each robot carrying items sets a put action
  for that structure; empty robots move into range. The take interaction view
  remains the explicit way for one empty robot to withdraw items; storage no
  longer auto-takes on an empty-handed right-click.
- 2026-12-13 — New games start with an empty hub. The starting inventory is
  empty, so the three robots must mine and hand-craft their first plates before
  a furnace can be funded. Tests that need stored materials seed the hub
  explicitly.
- 2026-12-13 — Structure and ore silhouettes now round the corners of their
  tile-union outline. Ore corners use half a tile, so a single-tile resource is
  a circle; building corners use 15% of a tile. Both convex and concave corners
  are filleted, and selection highlights follow the same outline.
- 2026-12-13 — The take interaction view lists stock in a table with count, item,
  and action columns; each row's action is a "Take" button.
- 2026-12-13 — Clicking one robot card in the multiple robots selection view
  replaces the selection with that robot and centres the camera on it. The same
  applies to each structure or ore row in the other multiple selection views.
- 2026-12-13 — Right-clicking a robot card or target row in a multiple selection
  view removes that object from the selection without moving the camera.
- 2026-12-13 — Generated gray rock patches are removed. The map now contains
  only grass and ore obstacles; `ROCK` remains the internal out-of-bounds tile
  kind and is still blocked.
- 2026-12-13 — Ore veins no longer regenerate. Mining permanently lowers a
  vein's amount, and a depleted vein disappears for good. The per-vein `regen`
  timer is removed from the simulation, save shape, and hash.
- 2026-12-13 — Stone is added as a fourth natural resource. Stone veins generate
  with the other nodes, yield the `stone` item, appear in scans as
  `stone_vein`, block movement and placement, and persist in saves.
- 2026-12-13 — A furnace now costs 6 stone instead of 6 iron plate, so the
  opening mission starts by mining stone rather than hand-crafting plates.
- 2026-12-13 — Every `ctx` method that returns an Intent now uses a `do` prefix:
  `doWait`, `doMoveTo`, `doMine`, `doPut`, `doTake`, `doBuild`, `doConstruct`,
  `doCraft`, `doStop`, `doSetPattern`, and `doCraftAt`. Helpers that do not
  return an intent keep their names.
- 2026-12-13 — The workbench costs 4 stone and 6 iron plate. Each bench stores
  one pattern, set by the player in its selection view or by a robot with
  `ctx.doSetPattern`. A pattern exposes recursively expanded base resources as
  scan `required` / `stored`, and `ctx.doCraftAt` consumes them to put the product
  in the robot. The craft takes one second per recursive base-resource unit;
  coal is excluded.
- 2026-12-13 — The no selection view has plan-placement buttons for every
  buildable structure: furnace, assembler, and chest. Selecting a button arms
  the map tool, clicking a free square places a free plan, and the assembler
  recipe can be chosen before placing. The tool stays armed after placement so
  several plans can be laid out, and cancel or Escape leaves placement mode.
- 2026-12-13 — Page load now opens a menu with "new game" and "load game"
  instead of restoring the autosave automatically. The simulation stays paused
  until a choice, and no autosave is written while the menu is open. The menu
  summarizes the local save's elapsed world time and wall-clock save time.
  Autosaves are stored as `{ save, savedAt }`; legacy raw saves still load and
  report an unknown save time.
- 2026-12-12 — Interaction range is now exactly one hex step, the distance
  between adjacent hex centres (sqrt(3) tiles), measured from the robot centre
  to the nearest covered hex centre. The free adjacent-hex slot rule and the
  six-robot limit still apply; the range only rejects robots standing near the
  far edge of a neighbouring hex. `ctx.interactRadius` exposes the range again.
- 2026-12-12 — New robots are auto-named from a fixed list of 156 human names:
  three female and three male names for every initial A-Z. Assignment walks the
  alphabet alternating female/male, then repeats with each initial's second
  name, then its third. After all 156 are taken it repeats the same order with
  ` (1)`, then ` (2)`, and so on. Renaming a robot frees its old name; automatic
  naming always picks the first name not currently used. Legacy `robot N` names
  are upgraded on restore.
- 2026-12-12 — Movement is now continuous and independent of the hex grid.
  Move orders and `ctx.doMoveTo` take exact points, robots stop there, and A*
  remains only an internal route planner around blocked hexes. Interaction is
  still hex-based: using a structure or vein requires standing in an entirely
  free adjacent hex, so a single-hex structure serves at most six robots from
  six distinct neighbour hexes. `ctx.pos` and scan `pos` are exact points;
  `build` uses the containing hex. Save schema is version 9.
- 2026-12-12 — Ore is now made of finite 1-7 hex structures instead of
  per-tile resources. Ore blocks movement and most placement; drills may sit on
  it. Each hex contributes 200 capacity. Veins regenerate one unit every 100
  ticks while non-empty, but a vein that reaches zero is removed permanently and
  its hexes become walkable. Scan returns one hit per vein with `amount` and
  `max`; `pos` is the nearest vein hex. Save schema is version 8.
- 2026-12-12 — Editor autocomplete now triggers immediately after a dot and
  asks the TypeScript language service for member completions. The completion
  token stops before the dot, so the query prefix is the member name rather than
  `ctx.`.
- 2026-12-12 — Every script-visible game object now has an informative
  `toString()`: object properties and arrays render as compact JSON, maps and
  sets include their sizes, intents name their command and target, functions
  name their kind, and circular references use `[Circular]`.
- 2026-12-12 — Every `ctx.log` line is prefixed with `[<seconds>s]` using the
  deterministic simulation clock, so logs stay replay-stable.
- 2026-12-12 — `ctx.log` accepts any value. Strings print verbatim, primitives
  print directly, and objects, arrays, maps, and sets print as indented JSON.
  Functions and intents use their string form. Values that cannot be serialized,
  including circular objects, fall back to a safe label instead of halting the
  robot.
- 2026-12-11 — The select, mine, take, put, and deconstruct tool buttons were
  removed. Right-click is now contextual: ore walks into range and mines; a
  storage structure walks into range and unloads all carried items when the
  robot is carrying anything, otherwise it takes as many items as fit; other
  ground or structures are a move order. Context actions approach first, mark
  the robot Controlled, and finish Stopped. The target panel keeps direct
  collect/deposit and deconstruct actions.
- 2026-12-11 — Each robot now owns a separate script file named
  `<robot name>.ts`. Run starts polling that robot's script and Stop halts it;
  only Running scripts are evaluated. Status is Running (green), Stopped (red),
  or Controlled (yellow). A manual move or tool order stops the script and marks
  the robot Controlled until that order finishes, after which it becomes
  Stopped. It never resumes automatically. The deploy command is replaced by
  Run, and save schema is version 7 with per-robot sources and run states.
- 2026-12-11 — The info view is the selection panel. With nothing selected it
  shows the world information moved out of the world view: missions and, when a
  tile is targeted, target details. Multiple robots show aggregate counts plus a
  per-robot data list. One robot shows its details, diagnostics, actions, target,
  and the code editor. The inspector no longer overlays the world view. The
  editor stays mounted but hidden unless exactly one robot is selected.
- 2026-12-11 — The code editor is only visible when exactly one robot is
  selected. Zero or multiple selections keep the info view docked with a hint
  instead, preserving the editor buffer and the split layout. Deploy therefore
  applies to that single robot.
- 2026-12-11 — The two docked work areas are named the **world view** and the
  **info view**. The world view shows the game world, buildings, and robots. The
  info view shows information about the world and currently contains only the
  code editor. Pane classes, split labels, hints, and docs use these names;
  "map" still refers to the terrain itself, and "editor" to the CodeMirror
  control inside the info view.
- 2026-12-11 — Manual move and tool orders pause a robot's deployed script until
  the robot is idle again. Previously a script that returned `moveTo` every tick
  re-issued its intent on the same tick as the order, so right-click movement was
  immediately overwritten. Script memory and top-level state are preserved across
  the pause, and the script resumes by itself when the manual task finishes.
- 2026-12-11 — The scan-range disc is only shown when exactly one robot is
  selected. Multi-robot selections keep the map clear; individual ranges remain
  available by selecting one robot at a time.
- 2026-12-08 — Selecting robots now draws their 16-tile scan radius as a
  translucent dashed disc on the map. The discs are shared-texture sprites so
  large selections do not rebuild vector geometry every frame.
- 2026-12-08 — The held-item pip follows the robot's most recent movement
  direction instead of a fixed corner offset. A one-tick position delta drives
  the direction; when the robot pauses, the last direction is retained so the
  pip does not snap back.
- 2026-12-06 — Robot actions are atomic. `mine`, `put`, `take`, `build`,
  `construct`, and `craft` only run when their target is already in interaction
  range; they never move the robot first. `moveTo` is the only movement command.
  `ctx.check(intent | null)` returns `{ possible, reason }` using the same
  validation as the executor without issuing the action.
- 2026-12-06 — Structures are now built in two stages. Player placement and
  `ctx.doBuild(kind, tile)` create a plan; plans block their tiles and store only
  the exact build-cost item counts, capped per item. Materials are delivered by
  robots or player deposit orders. A robot in range finishes a complete plan
  with `ctx.doConstruct(id)` or the target panel's Build action, consuming the
  stored cost and activating the building. Cancelling a plan loses delivered
  materials. Save schema is version 6.
- 2026-12-06 — Player crafting and the recipe browser were removed. Crafting is
  performed by robots through `ctx.doCraft(recipe)` or by assemblers. A robot can
  draw recipe inputs from its holding slot, its inventory, and any storage
  container within interaction range. It must have empty hands or hold an input
  of that recipe, and it finishes holding the product. Hand-crafting ignores
  station and fuel requirements. The client no longer sends a craft order.
- 2026-12-06 — Robots now have a one-item holding slot plus a separate
  inventory whose base capacity is zero. Inventory spaces come only from
  upgrade modules. Picking up a new item automatically stows the held item first
  when inventory space exists; otherwise the pickup fails. The held item is
  rendered beside the robot and shown in the inspector. Save schema is version
  5; old saves are rejected. The module item and installation UI remain future
  work.
- 2026-12-06 — Items never exist on the ground. Producers store their output in
  a capped buffer and pause when full instead of spilling. Deconstructing a
  structure refunds only its build cost; stored inputs, outputs, and fuel are
  destroyed with the building. The refund is still blocked if selected robots
  cannot carry it.
- 2026-12-06 — The script editor is now a permanently docked pane beside the
  map instead of a modal. One draggable separator resizes the two panes, and the
  editor header has buttons for a horizontal (stacked) or vertical
  (side-by-side) split. The split orientation and ratio persist in
  localStorage. The scene observes its host so Pixi resizes while the separator
  is dragged.
- 2026-12-06 — New games start with a fixed seven-hex hub at the map centre.
  The hub is built from the centre hex plus its six neighbours, stores 600 items
  (three chests), holds the starting kit, and cannot be built or deconstructed.
  The three starting robots spawn evenly on the twelve-tile perimeter and get
  their kit by collecting it. Every hub tile blocks placement, pathfinding, and
  movement, and take/put interaction targets the nearest hub tile. Save schema
  is version 4; version 3 saves are rejected.
- 2026-12-06 — Crowd collision is now soft: the nearest neighbour scales desired
  speed down to a 25% floor, repulsion is capped and smoothed over time, and a
  group move order claims distinct nearby hexes instead of sending every robot
  to the same tile. This removes the stop-start jitter in large selections.
- 2026-12-06 — The player inventory and ground-stack storage were removed. Every
  item now lives in a robot's cargo or a structure's input/output/fuel buffer.
  Placement, crafting, deconstruction, collection, and direct deposit are funded
  by the selected robots' combined cargo. The starting kit is split across the
  starting robots. Save schema is version 3; old saves are rejected.
- 2026-12-06 — The world is now a flat-top odd-q hex grid. Logical tiles keep
  the 128×128 rectangular index, while simulation centres and rendering use hex
  geometry. A* uses six neighbours, placement and interaction convert world
  positions through `hexTileAt`, and terrain chunks render half-resolution hex
  textures. Interaction radius is 1.8 to reach adjacent hex centres.
- 2026-12-06 — New games start with 3 robots instead of 200. The 200/512 robot
  counts remain available for tests and stress runs through `createWorld`.
- 2026-12-06 — Middle-drag pans the camera; right-click remains the move order.
- 2026-12-06 — Robot sprites now match their 0.3-tile collision radius.
- 2026-12-06 — Robot movement now steers straight at the final target whenever
  the segment is clear. A* remains only as an obstacle detour; the path's tile
  waypoints are followed only when a wall blocks the direct line. This removes
  the visible grid-following without giving up reachability around structures
  and rock.
- 2026-12-06 — M7 splits vendor code into named chunks so the deployment audit
  can distinguish first-party code from library fallbacks. The production CSP
  keeps `script-src 'self'` with no `unsafe-eval`; Pixi's
  `pixi.js/unsafe-eval` subpath installs static shader polyfills without
  enabling eval.
- 2026-12-06 — The Playwright matrix runs Chromium, Firefox, and WebKit with one
  worker. Three parallel browser workers starved the dev server and produced
  false boot failures on slower engines.
- 2026-12-06 — Shipping is a static zip with a relative base; the itch page copy
  lives in `docs/itch.md`. The trailer GIF is deferred because it is a manual
  capture task, not a code deliverable.
- 2026-12-06 — M6 saves the full deterministic world rather than replaying an
  input log. Paths are stored as tile points, the world PRNG state is explicit,
  and scripts serialize top-level bindings plus `ctx.memory`. Restore recompiles
  every script through the whitelist before instantiating it.
- 2026-12-06 — Imported saves are validated before restore. The schema check is
  structural; script sources still pass the interpreter validator, so a save can
  never inject an API capability. Autosave is trusted local data.
- 2026-12-06 — Missions are pure predicates over the last world-state message
  plus entity/script counts. Completion latches in the UI, so collecting a
  furnace output cannot un-complete a mission. Retry uses an in-memory checkpoint
  captured when the mission starts, not the autosave slot.
- 2026-12-06 — Settings are presentation-only and persist in localStorage. UI
  scale uses CSS zoom; the simulation and save data are unaffected.
- 2026-12-06 — M5 sets the robot cost to 8 iron plate, 4 iron gear, 1 circuit,
  and 2 copper wire. Starting inventory can build one robot and still afford an
  assembler; the second robot requires smelting and assembly, making production
  the mid-game goal. New robots spawn idle and scriptless so the player chooses
  their program explicitly.
- 2026-12-06 — M4 executes the TypeScript AST directly in a tree-walking
  interpreter instead of transpiling to JavaScript and evaluating it. This keeps
  the sandbox structural: no `eval`, no `Function`, null-prototype values, and a
  whitelist validator in both the sim worker and the editor. The real TypeScript
  language service still powers diagnostics in a separate worker.
- 2026-12-06 — The script AST whitelist rejects `var`, destructuring, spread,
  `new` (except `Map`/`Set`), classes, async/await, generators, try/catch, and
  imports with specific messages. Iteration is `for...of` over arrays/strings;
  array methods are the selection language.
- 2026-12-06 — Scan returns one hit per resource tile rather than grouping
  contiguous veins. Ids are stable (`1_000_000 + tileKey`), distance ties break
  by id, and the scanner radius is 16 tiles. This keeps the runtime simple and
  deterministic; grouping can be added later without changing `ScanHit`.
- 2026-12-06 — Script deployment re-validates in the simulation worker even
  after the editor type-check passes. The editor is advisory; the worker is the
  authority.
- 2026-12-06 — M3 economy is in the worker. Content is JSON under `src/content`
  with runtime validation; the worker owns player inventory, finite resource
  tiles, structures, ground stacks, fuel, crafting, and executor actions. The
  main thread renders `state` messages and sends orders.
- 2026-12-06 — Structure model: drills mine the resource tile under them;
  furnaces choose iron or copper ore automatically; assemblers fix their recipe
  at build time; chests are generic storage. Coal is 10 fuel units, and drills
  and furnaces burn 1 unit per craft. Assemblers do not burn fuel.
- 2026-12-06 — Hand-crafting can make every item recipe from the player
  inventory, with no station requirement. Structures are built by the placement
  tool and consume their cost directly. This keeps M3 playable without scripts;
  M4 can tighten station rules once machines have real jobs.
- 2026-12-06 — Manual `harvest` approaches a resource, while the executor `mine`
  command is strictly range-checked and fails if the robot is already too far.
  Put, take, and build approach first. Re-issuing the same action target
  preserves progress; a different target preempts.
- 2026-12-06 — Renderer: keep PixiJS. The separate ExcaliburJS 1.0 M2 project
  was benchmarked and deleted; full results are in plan §12. Pixi held 60 fps
  and 20 UPS at 512²/3,200 robots, while Excalibur’s main-thread TileMap/A*
  fell to 4–11 fps and 11.9 UPS. The engine-native branch also needed a custom
  soft-separation fix because hard Arcade robot collisions deadlocked. M3
  proceeds on the Pixi worker architecture.
- 2026-12-05 — M2 robots render as batched, tinted sprites. Rebuilding 200
  `Graphics` circles per frame spent most of the frame budget; sprites keep the
  scene at 60 fps in a headed browser.
- 2026-12-05 — Pathfinding is budgeted at eight searches per tick behind a
  512-entry LRU. Two hundred wander goals therefore spread over 25 ticks instead
  of landing on one frame.
- 2026-11-27 — Script model: `export function main(ctx): Intent | null`,
  re-evaluated constantly, same goal is a no-op.
- 2026-11-27 — Scripts may define any number of helper functions; exactly one
  exported `main` is required. (`do` is a reserved word in JS/TS and cannot be
  used as a function name.)
- 2026-11-27 — Each robot owns its own module instance; top-level `let`/`const`
  persist between calls and are saved with the robot.
- 2026-11-27 — API is primitive and target-based: `moveTo`, `mine`, `put`,
  `take`, `build`, `wait`. No `mineNearest`, `deliverTo`, or `craft`; those are
  the player's first helpers.
- 2026-11-28 — `nearest`/`nearestMachine` replaced by `scan(kind)`, which
  returns every object of that kind within the scanner's own `scanRadius`.
  Range is a robot stat, never a script argument.
- 2026-11-28 — `doMine(id)` no longer walks. It fails with "out of range" unless
  the vein is within `ctx.interactRadius`; the script must `moveTo` first.
  `isInRange(id)` answers the same test, so scripts can check before acting.
- 2026-11-28 — `mineRadius` renamed to `interactRadius`, because `isInRange`
  is a general interaction test, not a mining one.
- 2026-11-28 — World objects and items are separate id spaces: veins are
  `iron_vein`/`copper_vein`/`coal_vein`, and they yield `iron_ore`/
  `copper_ore`/`coal`. `scan` takes a `WorldKind`, `carrying(item)` takes an
  `ItemKind`.
- 2026-11-28 — Terminology is one word, object, with two handles: `ObjectKind`
  (what it is, what you scan for) and `ObjectId` (which one, what you act on).
  Four kinds: `ItemKind` (carried), `StructureKind` (placed, occupies tiles),
  `EntityKind` (placed, moves, occupies no tile), `ResourceKind` (natural,
  occupies tiles, never built). "Machine" is retired in favour of "structure".
  `scan` takes `WorldKind` = structure | entity | resource, so `scan("iron_ore")`
  is a compile error.
- 2026-11-28 — `ScanHit` is generic over the scanned kind and carries `data`,
  typed by `ObjectDataMap[K]`. The kind argument drives inference, so player
  code never writes a type argument: `ctx.scan("furnace")[0].data.progress`
  autocompletes. `any` was rejected: it compiles, suggests nothing, and turns
  typos into runtime errors. Bare `ScanHit` (default `K = WorldKind`) still
  works for helpers, with `data` as the union of shapes.
- 2026-11-28 — Code style for every example: braces on every `if`, even for a
  single statement. Applies to the `.d.ts` header, the spike, and missions.
- 2026-11-28 — Movement is continuous and robots collide, superseding "no robot
  collision". Position is a float in tile units; `ctx.pos` stays the containing
  tile. Collision is separation steering from a tick-start snapshot, with
  repulsion capped below desired speed, so a robot always keeps ≥30% of its
  speed toward its target: jams slow the factory but cannot stop it, and no
  command can hang, so `ctx.action` needs no `blocked` flag. Working robots are
  immovable. Structures block by tile; only robot-vs-robot needs a neighbour
  query, and a per-tick uniform grid keeps it O(k). Same-engine determinism is
  maintained by fixed sub-steps, `+ - * / sqrt` only, `(distance, id)` ordering,
  and a deterministic coincident-position fallback; cross-engine bit equality is
  best-effort and the replay hash is pinned to one engine.
- 2026-11-28 — `ctx.carrying` is a method, `carrying(item: ItemKind): number`,
  superseding the zero-filled record. Returns 0 for an item you carry none of,
  so reads are total by construction rather than by keeping the type and the
  fill in sync. It also matches the context's grammar: properties are scalars
  with no argument (`pos`, `capacity`, `scanRadius`), methods are questions with
  a subject (`scan`, `has`, `distanceTo`, `carrying`). The record's only
  remaining advantage was enumerating the hold, which nothing needs yet; add
  `ctx.items()` if that changes. `RobotData.carrying` stays a record because it
  is snapshot payload, not a query. Autocomplete is unaffected: a string-literal
  union parameter completes in the editor.
- 2026-11-28 — Ranges are Euclidean circles measured centre to centre, not
  Chebyshev tile counts. `interactRadius` starts at 1.5 so the eight surrounding
  tiles stay reachable; `ScanHit.distance` and `distanceTo` are Euclidean.
  Movement is straight-line at a constant speed, so the drawn circle and the
  tested radius are the same shape.
- 2026-11-28 — `ctx.tick` removed. `ctx.time` is the only clock and is in
  milliseconds since world creation, so it survives save/load. `doWait(ms)` and
  `RunningAction.elapsed` (was `since`) follow the same unit. Ticks remain an
  engine detail — fixed timestep is still how determinism works — but nothing
  in the scripting API counts them.
- 2026-11-28 — Robot upgrades are designed but **parked until after v1.0**
  (plan §11). One upgrade slot per robot; one module fills it; an adapter is
  itself a module that holds 2+ modules; adapters cannot nest. Upgrades change
  stats the script already reads (`ctx.capacity`, eval interval), so there is no
  API surface and no script migration. v1.0 only owes it two cheap things:
  derived stats rather than hardcoded constants, and a versioned robot record.
- 2026-11-28 — `ScanHit.data` stays a plain property, deep-cloned and frozen at
  scan time. A lazy getter was considered and rejected: reading the live entity
  turns a retained hit into a live window (out-of-range reads, dangling refs,
  saves that depend on when they were taken), and reading a scan-time copy
  saves nothing. Only a per-tick immutable world view would be both lazy and
  safe, and that is an architecture change. The clone is ~100 ns; the worst
  realistic case is under 1% of the sim budget. Revisit only if scan cloning
  exceeds ~5% of the sim budget at 100 robots, and then fix it with the
  per-tick view, not a getter.
- 2026-11-28 — Also rejected: `getData(id)` (cannot be typed without either an
  explicit type argument or narrowing on a kind you do not have; range-free
  reads defeat `scanRadius`) and `scanFilter(kind, fn)` (it is
  `scan("...").filter(...)`, and a named version is `mineNearest` one step
  away). Selection is taught with array methods, not API verbs. Subset must
  guarantee `.filter`, `.find`, `.sort`, `.map`, `.reduce`.
- 2026-11-27 — `ctx.carrying` is a full record (every key present, zero-filled)
  so scripts never need `?? 0` just to read a count.
- 2026-11-27 — Typed TS subset, real `typescript` package as parser + checker.
- 2026-11-27 — No belts in MVP; robots are the transport layer.
- 2026-11-27 — No backend, no accounts, IndexedDB + JSON export.
- 2026-11-27 — No `SharedArrayBuffer`; transferable snapshots only.
- 2026-12-13 — The manual "Pin as working" / "Resume work" control is removed.
  Robots are only immovable while a timed action is in its work phase. The
  `work` order, `pinned` robot flag, snapshot slot, save field, and hash input
  are removed. Old saves still load because extra fields are ignored.
- 2026-12-13 — Manual wandering is removed. The "Resume/Stop wandering" control
  and the `wander` order are gone, along with the robot `wander` and `waitTicks`
  state, the idle wander-goal scheduler, snapshot slots, save fields, and hash
  inputs. Idle robots now stay put until ordered or controlled by a script.
- 2026-12-13 — The "Cancel order" control is removed. Right-clicking a point and
  issuing a move order replaces the current action, so a dedicated cancel order
  and its client/worker plumbing are no longer needed.
- 2026-12-13 — Diagnostics becomes the per-robot Log section. It shows a
  scrollable read-only textbox of retained `ctx.log` lines, every returned
  intent, and external notices, each prefixed with world time. Clear empties the
  history. "Keep only most recent" (default on) clears the log before each main
  call; otherwise lines append. "Log intent" (default on) records the returned
  intent through the same rate-limited log path. Both settings are stored per
  robot. The duplicate log lists in the robot details and script panel are
  removed.
- 2026-12-14 — A successful right-click robot command flashes a green square
  outline rotated 22.5 degrees and sized to 90% of a tile. Ground moves center
  it on the exact clicked point; structure and ore targets center it on the
  clicked tile. The marker lasts one second and fades during its last 300 ms,
  rendered on a topmost world layer.
- 2026-12-14 — Robot interaction range is now one tile width (1) from the
  nearest covered tile centre instead of the diagonal square step (√2).
  `ctx.interactRadius` is 1, diagonal neighbour centres are out of range, and
  approach-slot selection only chooses slots whose centres are within range, so
  a single-tile structure has four orthogonal approach slots.
- 2026-12-14 — Right-click commands on multi-tile structures and veins target
  the clicked tile when it is reachable. Approach slots, moves, puts, takes,
  and mining prefer that tile and fall back to another reachable tile of the
  same target when the clicked tile has no free approach slot. The take
  interaction view preserves the clicked tile for its take order, and mining
  updates the busy tile rather than always mining the action's nominal tile.
- 2026-12-14 — The right-click target indicator is now rotated 45 degrees and
  sized to 80% of a tile, superseding the earlier 22.5-degree, 90% version.

## Blocked on

(nothing)

## Don't forget

- The interpreter must never hand a live engine object to user code. Pass frozen
  clones; accept writes only through `ctx.memory` and top-level state.
- Determinism from the first commit: fixed timestep, entity-id order, seeded RNG.
- Helper functions are a first-class feature, not a nicety. If they are awkward
  in the interpreter, the educational goal is not met.
- Do not polish the spike. It gets deleted.

## Parking lot

Post-MVP ideas go here, not into the current milestone.

-
