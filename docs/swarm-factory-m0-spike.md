# M0 — The Spike (throwaway, 20–30 h)

## Purpose

Answer one question: **is watching a scripted robot satisfying?**

Everything else — typing, saving, art, missions, multiplayer — is downstream of
that. This milestone exists so you can find out for 25 hours instead of 250.

## Rules

- Throwaway code. No abstractions you plan to keep. No art. No menus.
- No interpreter. The textarea is compiled with `new Function` and swapped in on
  Run. This is fine here because it is a throwaway spike with no shared scripts;
  the real game never does this.
- Because the spike uses `new Function`, scripts are plain `function main(ctx)`
  with no `export`. The real convention adds `export`; note the difference.
- No selection, no camera, no save, no worker. Main thread only.
- Hardcoded single map: 32×32 tiles, one ore patch, one furnace.
- Timebox: 30 hours. If it is not working at 30 hours, cut scope, not time.
- Every `if` in every example uses braces, even for a single statement.

## What must exist

| Thing | Detail |
|---|---|
| Tile grid | 32×32 tiles, 32 px each, drawn as flat rectangles |
| Robot | Continuous position, cargo, current goal, scan radius, interact radius, 1 tile per 100 ms |
| Collision | Robots push each other apart slightly; a robot that is mining cannot be pushed |
| Ore patch | A vein object with an id, covering one or more tiles |
| Furnace | A structure object with an id and an input buffer |
| Loop | Fixed 20 UPS accumulator |
| `main(ctx)` | Called every 50 ms with a fake context object |
| Textarea | Swap the active implementation, no restart |
| Seeded RNG | So two runs are identical |

## The fake context (spike version)

Primitive, target-based, and deliberately smaller than the real API. Enough to
feel the model. Same vocabulary as the real thing: everything it can point at is
an object with an id, and `scan` takes the kind.

```ts
type Hit = {
  id: number;
  pos: { x: number; y: number };
  data: { amount: number };
};

type Ctx = {
  pos: { x: number; y: number };
  carrying(item: "iron_ore"): number;
  capacity: number;
  scanRadius: number;
  interactRadius: number;
  action: { kind: string; progress: number; done: boolean; failed: boolean } | null;
  time: number;
  memory: Record<string, unknown>;
  scan(kind: "iron_vein" | "furnace"): Hit[];        // nearest first, empty if none
  isInRange(id: number): boolean;
  distanceTo(tile: { x: number; y: number }): number;
  doMoveTo(tile: { x: number; y: number }): Intent;
  doMine(id: number): Intent;                          // fails if out of range
  doPut(id: number, item: "iron_ore", n?: number): Intent;
  doWait(ms: number): Intent;
};
```

## Scripts to try, in order

```ts
// 1. The absolute minimum: scan, walk if needed, mine.
function main(ctx) {
  const veins = ctx.scan("iron_vein");
  if (veins.length === 0) {
    return null;
  }
  const vein = veins[0];
  if (!ctx.isInRange(vein.id)) {
    return ctx.doMoveTo(vein.pos);
  }
  return ctx.doMine(vein.id);
}
```

```ts
// 2. Close the loop.
function main(ctx) {
  if (ctx.carrying("iron_ore") > 0) {
    const furnaces = ctx.scan("furnace");
    if (furnaces.length === 0) {
      return null;
    }
    return ctx.doPut(furnaces[0].id, "iron_ore");
  }
  const veins = ctx.scan("iron_vein");
  if (veins.length === 0) {
    return null;
  }
  const vein = veins[0];
  if (!ctx.isInRange(vein.id)) {
    return ctx.doMoveTo(vein.pos);
  }
  return ctx.doMine(vein.id);
}
```

```ts
// 3. Add memory and a condition.
function main(ctx) {
  ctx.memory.trips ??= 0;
  if (ctx.action?.done && ctx.action.kind === "put") {
    ctx.memory.trips++;
  }
  if (ctx.memory.trips > 5) {
    return ctx.doWait(2000);   // go idle for 2 s after 5 trips
  }
  if (ctx.carrying("iron_ore") > 0) {
    const furnaces = ctx.scan("furnace");
    if (furnaces.length === 0) {
      return null;
    }
    return ctx.doPut(furnaces[0].id, "iron_ore");
  }
  const veins = ctx.scan("iron_vein");
  if (veins.length === 0) {
    return null;
  }
  const vein = veins[0];
  if (!ctx.isInRange(vein.id)) {
    return ctx.doMoveTo(vein.pos);
  }
  return ctx.doMine(vein.id);
}
```

```ts
// 4. The one that matters: does extracting helpers feel good?
function mineNearest(ctx) {
  const veins = ctx.scan("iron_vein");
  if (veins.length === 0) {
    return null;
  }
  const vein = veins[0];
  if (!ctx.isInRange(vein.id)) {
    return ctx.doMoveTo(vein.pos);
  }
  return ctx.doMine(vein.id);
}

function deliver(ctx) {
  const furnaces = ctx.scan("furnace");
  if (furnaces.length === 0) {
    return null;
  }
  return ctx.doPut(furnaces[0].id, "iron_ore");
}

function main(ctx) {
  if (ctx.carrying("iron_ore") > 0) {
    return deliver(ctx);
  }
  return mineNearest(ctx);
}
```

Notice that `mineNearest` and `deliver` are not in the API. You wrote them,
because the game gave you `scan`, `mine`, and `put` and let you decide what to
do with them. That is the entire design.

```ts
// 5. The thing "nearest" could never do: prefer the richest vein.
function mineRichest(ctx) {
  let best = null;
  for (const vein of ctx.scan("iron_vein")) {
    if (best === null || vein.data.amount > best.data.amount) {
      best = vein;
    }
  }
  if (best === null) {
    return null;
  }
  if (!ctx.isInRange(best.id)) {
    return ctx.doMoveTo(best.pos);
  }
  return ctx.doMine(best.id);
}
```

Script 5 needs `amount` on the hit, which the fake `Hit` type above carries
under `data` (it is the remaining ore for a vein, 0 for a structure). It is the
fastest way to feel why a list beats a single result.

If script 2 does not feel good to watch, the game does not work. If script 4
does not feel *easier* than script 2, the multi-function design needs rethinking
before M4.

## Questions to answer while playing

Write the answers down; they go into `swarm-factory-NEXT.md`.

1. Is watching it satisfying, or do I want to skip ahead?
2. Do I immediately want to optimise something (path, batch size, target choice)?
3. Does 20 Hz feel responsive, or does the robot feel sluggish?
4. Does the robot read as an agent, or as a cursor I am dragging?
5. Did the move-then-act split feel like *the game*, or like a chore I want
   hidden? This is the make-or-break question for the current API.
6. Did `isInRange` make that split obvious, or did I still reach for distance
   arithmetic?
7. Did the primitive API make me *want* to write a helper, or did it just add
   boilerplate?
8. Did `scan` returning a list feel powerful, or did I always just take `[0]`?
9. What was the first thing I wanted to add?
10. What was the first thing that annoyed me?
11. Does jostling read as *life*, or as interference I want to switch off?

## Gate

| Outcome | Action |
|---|---|
| I would show this to a friend | Proceed to M1 |
| It works but is boring | Re-scope before M1: try higher stakes (scarcity, deadlines), faster robots, or a smaller map |
| Move-then-act feels like busywork | Let one interaction command absorb the walk (start with `mine`), keep the rest explicit |
| Robots feel like they are in the way | Cut repulsion to a visual nudge; keep working robots immovable |
| Primitives feel like boilerplate, not teaching | Restore one or two composite commands and keep the rest primitive |
| I always wrote `scan(...)[0]` | Keep the API, but make mission 3 show a real selection choice |
| It does not work at all | Pivot the core verb. Candidates: scripts control belts instead of robots; turn-based ticks; scripts are declarative rules rather than a per-tick function |

## Explicitly not in scope

Interpreter, type checking, editor, save, workers, selection, minimap,
multiple robots, multiple resources, art, sound, settings, mobile.

## Cleanup

When the gate passes, delete the spike. Do not copy its code into `src/`.
Copy its **learnings** into `swarm-factory-NEXT.md` and its **feel** into the M1
constants (tick rate, walk speed, cargo size, ore density, scan radius,
interact radius).
