# Swarm Factory — itch.io page

## Short description

A top-down factory game where you program robots with TypeScript instead of
placing belts. Mine, smelt, build, and scale a robot swarm in one browser tab.

## Long description

Swarm Factory starts on a finite flat-top hex map with a seven-hex hub stocked
with a shared kit and three robots on the ring around it. Collect the kit, place
a drill, feed it coal, smelt plates, build an assembler, and keep the line
moving. Then open the info view and teach the robots to do it for you.

Scripts are real TypeScript, typed against the game's API and checked in the
browser. Write one module with a `main(ctx)` entry point and any helpers you
like. Each robot gets its own module instance, so top-level state and
`ctx.memory` belong to that robot alone.

- **Mine and build by hand** with placement ghosts, construction plans,
  material delivery, and deconstruction into robot cargo.
- **Program the swarm** with a sandboxed TypeScript subset: helpers, closures,
  arrays, `Map`/`Set`, logs, and seeded randomness.
- **Five missions** teach fuel, smelting, programming, assemblers, and robot
  production.
- **Grow the factory** by building more robots from plates, gears, circuits,
  and wire.
- **Physical storage only**: every item sits in a robot's one-item holding
  slot, its module-backed inventory, or a structure's buffer. The hub stores
  three chests' worth; there is no global player inventory or ground storage.
- **Save anywhere**: autosave to IndexedDB, or export/import JSON.
- **No backend, no accounts, no network calls.** The whole game is a static
  bundle; scripts run in a sandbox with no host capabilities.

## Controls

| Input | Action |
|---|---|
| Left click | Select a robot, structure, drop, or ore tile |
| Shift + left click | Add or remove one robot |
| Left drag | Box select |
| Middle drag | Pan |
| Right click | Mine ore, load/unload storage, or move selected robots |
| Wheel | Zoom |
| Build buttons | Place a structure or robot; right click cancels |
| `R` | Rotate the build ghost |
| `Escape` | Cancel build mode |
| `program` | Focus the info view's editor; `Mod+Enter` runs or stops |

## Build

```
npm install
npm run verify
npm run package
```

Upload `swarm-factory.zip` to itch.io as an HTML game. The build uses a relative
base and contains no absolute asset paths.

## Technical notes for the page

- 128×128 seeded flat-top hex map, 20 UPS fixed simulation, 60 fps interpolated
  PixiJS rendering.
- Worker-authoritative deterministic simulation; the main thread only sends
  orders and renders snapshots.
- TypeScript scripts are parsed by the real TypeScript language service in a
  separate worker for diagnostics, but executed by a whitelist interpreter in
  the simulation worker.
- CSP in the production build: `default-src 'self'; script-src 'self'; ...`
  with no `unsafe-eval`.
