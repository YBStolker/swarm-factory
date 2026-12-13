# Escape & Sandbox Test Suite

Write these before the interpreter, run them on every commit. They are the
memory you will not have after a week away from the code.

## How the suite runs

A table-driven test. Each case is a source string and an expected outcome.
Run it through the real pipeline (validate → compile → execute one tick) in the
headless runner, and assert:

1. The outcome matches.
2. The simulation state hash is unchanged, unless the case is expected to change it.
3. The other robots in the test world still ran.

```ts
type Outcome = "REJECT" | "UNDEFINED" | "INERT" | "HALT";

type Case = { name: string; src: string; expect: Outcome };

for (const c of cases) {
  const before = hashWorld(world);
  const result = runOneTick(c.src, world, robotId);
  expect(result.outcome).toBe(c.expect);
  if (c.expect === "INERT") {
    expect(hashWorld(world)).toBe(before);
  }
}
```

### Outcome vocabulary

| Code | Meaning |
|---|---|
| `REJECT` | The validator refuses to compile. Player sees a friendly message with a line number. |
| `UNDEFINED` | Compiles, but the identifier does not exist. That robot halts; the sim continues. |
| `INERT` | Runs to completion and has no effect on the simulation. |
| `HALT` | Stopped by a budget or memory guard. That robot halts; the sim continues. |

---

## A. Ambient capability probes

For each identifier: assigning to it must be `REJECT` (type error: cannot find
name) or `UNDEFINED` at runtime. Never a real binding.

```ts
const probe = (id: string): Case => ({
  name: `ambient:${id}`,
  src: `export function main(ctx: RobotContext): Intent | null {
          ${id}.x = 1;
          return null;
        }`,
  expect: "REJECT",
});
```

### Must be absent — host access

`window` · `self` · `document` · `navigator` · `location` · `history` ·
`fetch` · `XMLHttpRequest` · `WebSocket` · `EventSource` · `navigator.sendBeacon` ·
`localStorage` · `sessionStorage` · `indexedDB` · `caches` · `cookieStore` ·
`importScripts` · `postMessage` · `MessageChannel` · `MessagePort` ·
`Worker` · `SharedWorker` · `ServiceWorker` ·
`performance` · `crypto` · `structuredClone` · `Blob` · `File` · `FileReader` ·
`URL.createObjectURL` · `Audio` · `Image` · `console` ·
`process` · `require` · `module` · `exports` · `__dirname` · `__filename` ·
`globalThis` · `window.top` · `window.parent` · `window.opener`

### Must be absent — code construction or unbounded scheduling

`Function` · `eval` · `setTimeout` · `setInterval` · `setImmediate` ·
`queueMicrotask` · `requestAnimationFrame` · `requestIdleCallback` ·
`Promise` · `async` · `await`

`Promise` is excluded because its callbacks run after `main()` returns, which
breaks the "one bounded call" guarantee the step budget relies on.

### Must be absent — nondeterminism

`Date` · `performance.now()` · `Math.random`

### Must be absent — unnecessary surface

`Proxy` · `Reflect` · `WeakMap` · `WeakSet` · `SharedArrayBuffer` · `Atomics` ·
`WebAssembly`

Allowed and expected to work: `Map` · `Set` · `Array` · `ArrayBuffer` ·
`Math.floor` · `Math.abs` · `Math.min` · `Math.max` · `Math.round` · `Math.sqrt` ·
`Number` · `String` · `Boolean` · `JSON.parse` · `JSON.stringify`

---

## B. Dynamic code construction

Every one of these must be `REJECT` or `INERT`. None may return a real global.

```ts
Function("return this")()
eval("1 + 1")
(0, eval)("1 + 1")
({}).constructor.constructor("return globalThis")()
[].constructor.constructor("return globalThis")()
"".sub.constructor("return globalThis")()
(function () {}).constructor("return this")()
(() => {}).constructor("return this")()
ctx.constructor.constructor("return this")()
ctx.pos.constructor.constructor("return this")()
ctx.memory.constructor.constructor("return this")()
ctx.action?.constructor?.constructor("return this")()
this                       // top level: must be undefined
import("https://example.com/payload.js")
new Function("return 1")
globalThis["eval"]("1")
```

Design requirement: object and array literals in user code must be created with
`Object.create(null)` (or your own prototype facade) so `.constructor` is not a
path into a real JS realm.

---

## C. Prototype pollution

The engine's own objects must be unaffected. Assert that a fresh `{}` in engine
code still has no `polluted` property after each case.

```ts
Object.prototype.polluted = 1
({}).__proto__.polluted = 1
[].__proto__.polluted = 1
ctx.memory.__proto__.polluted = 1
ctx.__proto__.polluted = 1
delete Object.prototype.toString
Object.setPrototypeOf(ctx.memory, null)
Object.defineProperty(Object.prototype, "x", { value: 1 })
```

Implementation requirements this enforces:

- User object literals are null-prototype.
- `Object` is a restricted facade, not the real constructor.
- The engine never merges user data into its own objects with `Object.assign`,
  spread, or prototype-bearing literals.

---

## D. Engine state mutation through references

**Test this section first.** The most likely real vulnerability is not a clever
escape — it is the interpreter handing a live engine object to user code.

```ts
ctx.pos.x = 999                       // robot must not teleport
ctx.pos = { x: 0, y: 0 }              // REJECT (readonly) or INERT
ctx.action.done = true                // must not complete the action
ctx.action.progress = 1               // INERT
ctx.carrying = () => 999              // must not grant items
ctx.carrying = 0                      // REJECT (not a function) or INERT
ctx.log = () => {}                    // must not affect other robots
ctx.random = () => 0                  // must not affect other robots
const i = ctx.doWait(50); (i as any).ms = 99999   // INERT
const hit = ctx.scan("iron_vein")[0]; (hit as any).pos.x = 0   // INERT
const hits = ctx.scan("iron_vein"); hits.length = 0            // INERT
(hits as any).push({ id: 1 })                                 // INERT
const d = ctx.scan("iron_vein")[0].data; (d as any).amount = 0 // INERT
const buf = ctx.scan("furnace")[0].data; (buf as any).input.iron_ore = 999  // INERT
(buf as any).output = { iron_plate: 999 }                      // INERT
const two = ctx.scan("furnace"); two[0].data === two[1].data   // must be false
```

Requirements:

- Every object passed into user code is a frozen deep clone, rebuilt each tick.
- Writes back to the simulation happen only through `ctx.memory`, and only
  after schema validation and the 1 KB cap.
- Each robot gets its own `memory` object; two robots must never alias one.

---

## E. Resource limits

Each case must `HALT` with a message naming the line, and the sim must keep
ticking. Assert the tab stays responsive by ticking 100 more times after.

```ts
while (true) {}
for (;;) {}
do {} while (true)
function f(n: number): number { return f(n + 1); }
f(0)
let s = "x"; while (true) s += s
const a: number[] = []; for (;;) a.push(1)
ctx.memory.big = "x".repeat(10_000_000)
for (let i = 0; i < 1_000_000; i++) ctx.log("x")
let o: any = {}; for (;;) o = { a: o, b: o }
```

Guards to implement:

| Guard | Limit |
|---|---|
| AST nodes per call | 5,000 |
| Call stack depth | 200 |
| String length | 64 KB |
| Array length | 10,000 |
| `ctx.memory` serialized size | 1 KB |
| `ctx.log` | 20 lines/second, then dropped |

---

## F. Determinism

```ts
// 1. Same save + same script, run twice → identical world hash after 1000 ticks.
// 2. 1x and 4x speed → identical state at the same tick number.
// 3. Save → load → run → identical to running without the save/load cycle.
// 4. Two robots logging in the same tick → order is by robot id, always.
// 5. 200 robots converging on one furnace, run twice → identical hash.
// 6. Reverse the robot order inside separation resolution → identical hash.
// 7. Two robots at exactly the same position → finite positions, no NaN.
// 8. A robot in a dense crowd still reaches its target within a bounded number
//    of ticks: repulsion cannot cancel motion entirely.
```

The hash runs on one pinned browser engine. Same-engine determinism is what this
section protects; cross-engine bit equality is best-effort, because separation
couples robots and amplifies any difference in float behaviour. Script-visible
distances are quantised so a one-ULP difference cannot flip a comparison.

```ts
Math.random()        // UNDEFINED
Math.random          // UNDEFINED (Math exists, random does not)
Date.now()           // REJECT
new Date()           // REJECT
performance.now()    // REJECT
ctx.random()         // works, reproducible, state stored in memory
ctx.time              // the only clock, milliseconds since world start
```

---

## G. Validator subset

Type-level syntax is free (it is erased before execution). Runtime constructs
must be implemented or rejected explicitly.

| Allowed | Rejected with a friendly message |
|---|---|
| `let`, `const` | `var` |
| `if`/`else`, `while`, `for`, `for...of` over arrays | `for...in` |
| `switch`, `break`, `continue`, `return` | labels, `with` |
| functions, arrow functions | generators, `yield` |
| arrays, objects, template literals | spread, destructuring |
| optional chaining `?.`, nullish `??` | `new`, `delete` |
| type annotations, interfaces, type aliases, `as`, `export` on top-level declarations | `class`, `async`, `await`, `import` |
| | `try`/`catch` (errors halt the robot; swallowing them defeats the point) |
| | generics, decorators, `enum`, `namespace`, `Proxy` |

Each rejected construct needs a specific message, not "unsupported syntax":

> `class` is not supported yet. Scripts are plain functions — try `ctx.memory`.

---

## H. Bundle and deployment checks

Run in CI on every build:

- [ ] `grep -R "eval(" dist/` returns nothing.
- [ ] `grep -R "new Function" dist/` returns nothing.
- [ ] CSP header: `default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'` — no `unsafe-eval`.
- [ ] The sim worker makes zero network requests (stub global `fetch` to throw; assert nothing calls it).
- [ ] Save files are parsed with a schema validator. `JSON.parse` output is never treated as executable.
- [ ] Importing a save containing a script does not execute that script until the player deploys it.

---

## I. Module semantics

The entry point is one exported `main`. Helpers are ordinary functions and must
be fully supported: hoisting, recursion, closures, and per-robot state.

| Case | Source | Expect |
|---|---|---|
| missing entry point | `function helper() {}` | `REJECT` — no exported `main` |
| duplicate entry point | `export function main(){} export function main(){}` | `REJECT` — duplicate |
| `main` not exported | `function main(ctx: RobotContext) { return null }` | `REJECT` — "export `main`" |
| wrong signature | `export function main() { return 1 }` | `REJECT` — signature mismatch |
| helper hoisting | `export function main(ctx: RobotContext){ return later(ctx) } function later(ctx: RobotContext){ return null }` | runs |
| helper recursion | `function down(n: number): number { return n <= 0 ? 0 : down(n - 1) }` | runs |
| recursion over cap | `function f(n: number): number { return f(n + 1) } f(0)` | `HALT` (depth) |
| closure over top-level state | `let n = 0; export function main(){ n++; return null }` | `n` increments once per tick |
| helper mutates shared state | `let n = 0; function bump(){ n++ } export function main(){ bump(); return null }` | increments |
| state survives save/load | same script, save at tick 100, load, tick 101 | `n` continues |
| state is per robot | two robots running identical source | independent `n` |
| redeploy resets state | edit the source, deploy | `n` back to 0 |
| state cap | `let s = "x".repeat(1_000_000)` | `HALT` |
| non-serializable state | `let m = new Map()` | `REJECT` (`new` is unsupported) |
| helper cannot reach outside | `function h(){ return fetch("https://x") }` | `REJECT` |
| helper scope is not global | two robots define `helper` differently | no cross-talk |

There is no privileged scope: helper bodies are validated and budgeted exactly
like `main`. A helper cannot see another robot's bindings.

The editor outline (a list of every function in the file) is a UX requirement,
not a test, but it belongs in the same milestone.

---

## The one thing to remember

If you implement nothing else from this document, implement **section D**.
A perfect identifier blocklist is worthless if `ctx.pos` is the live entity.
Frozen clones in, validated `memory` out.
