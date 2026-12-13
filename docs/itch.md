# Swarm Factory — itch.io page

## Short description

A top-down factory game where you program robots with TypeScript instead of
placing belts. Mine, smelt, build, and scale a robot swarm in one browser tab.

## Long description

Swarm Factory starts on a finite square map with an empty nine-tile (3×3) hub
and three robots on the ring around it. Mine ore and stone, hand-craft your first plates,
build a furnace, smelt, build an assembler, and keep the line moving. Then open
the information view and teach the robots to do it for you.

Scripts are real TypeScript, typed against the game's API and checked in the
browser. Write one module with a `main(ctx)` entry point and any helpers you
like. Each robot gets its own module instance, so top-level state and
`ctx.memory` belong to that robot alone.

- **Mine by hand and build with scripts** using construction plans, material
  delivery through `ctx.doPut`, and `ctx.doConstruct`.
- **Program the swarm** with a sandboxed TypeScript subset: helpers, closures,
  arrays, `Map`/`Set`, logs, and seeded randomness.
- **Set workbench patterns** for intermediate items, deliver their recursive
  base resources, and have robots craft them on demand.
- **Five missions** teach scripting a furnace line, smelting, programming,
  assemblers, and robot production.
- **Grow the factory** by scripting robots from plates, gears, circuits, and
  wire.
- **Physical storage only**: every item sits in a robot's one-item holding
  slot, its module-backed inventory, or a structure's buffer. The hub stores
  three chests' worth; there is no global player inventory or ground storage.
- **Save anywhere**: autosave to IndexedDB, or export/import JSON.
- **No backend, no accounts, no network calls.** The whole game is a static
  bundle; scripts run in a sandbox with no host capabilities.

## Controls

| Input | Action |
|---|---|
| Left click | Select a robot, structure, or resource tile |
| Left drag | Box select |
| Middle drag | Pan |
| Right click | Mine resources, send selected robots to put carried items into a structure, open the take interaction view with one empty robot, or move selected robots |
| Wheel | Zoom |
| `program` | Focus the information view's editor; `Mod+Enter` runs or stops |

## Build

```
npm install
npm run verify
npm run package
```

Upload `swarm-factory.zip` to itch.io as an HTML game. The build uses a relative
base and contains no absolute asset paths.

## Technical notes for the page

- 128×128 seeded square map, 20 UPS fixed simulation, 60 fps interpolated
  PixiJS rendering.
- Worker-authoritative deterministic simulation; the main thread only sends
  orders and renders snapshots.
- TypeScript scripts are parsed by the real TypeScript language service in a
  separate worker for diagnostics, but executed by a whitelist interpreter in
  the simulation worker.
- CSP in the production build: `default-src 'self'; script-src 'self'; ...`
  with no `unsafe-eval`.
