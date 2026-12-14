# Assumptions

## Working rule

Do not stop to ask for an implementation choice. Pick the recommended option, or
the most conservative option consistent with existing behaviour, and continue.

When a request would otherwise need a choice, record it here:

- the options that were considered
- the option that was chosen
- a short reason for the choice

## Log

### 2026-12-13 — Workbench production flow

Options:

1. **Robot craft action** — robots deliver materials, then one robot performs a
   timed craft and receives the product.
2. **Automatic station** — the workbench crafts into an output buffer like a
   furnace or assembler.

Chosen: **Robot craft action**. It matches the requirement that a robot finishes
the product at the workbench.

### 2026-12-13 — Workbench required items

Options:

1. **Recursive base resources** — a pattern lists the fully expanded raw
   resources, and those are delivered to the bench.
2. **Immediate recipe inputs** — a pattern lists only its direct recipe inputs;
   only the craft time uses the recursive tree.

Chosen: **Recursive base resources**. It makes the workbench behave like a plan
and makes the scannable required/current lists match the craft cost.

### 2026-12-13 — Log option scope

Options:

1. **Per robot** — each robot remembers its own Keep only most recent and Log
   intent settings.
2. **Global** — one pair of settings applies to every robot.

Chosen: **Per robot**. The Log section is part of the single-robot selection
view, and the clearing rule is described in terms of that robot's main call.

### 2026-12-14 — Right-click target indicator

Options:

1. **Transient flash** — show the indicator for a short time after the command.
2. **Persistent marker** — leave it visible until the next command or selection
   change.

Chosen: **Transient flash**. It lasts one second, fading during the last 300 ms,
and right-clicking ore uses the clicked tile centre like a structure because
mining also targets that tile.

### 2026-12-14 — Unreachable clicked structure tile

Options:

1. **Fallback to another reachable tile** — prefer the clicked tile, but use
   another tile of the same structure or vein when the clicked tile has no free
   approach slot.
2. **Fail when the clicked tile is unreachable** — do nothing or report out of
   range for interior tiles such as the centre of the 3×3 hub.

Chosen: **Fallback to another reachable tile**. It keeps the clicked tile
specific whenever it can be used without breaking right-clicks on interior tiles.
