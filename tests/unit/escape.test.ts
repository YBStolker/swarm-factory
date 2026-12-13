import { describe, expect, it } from "vitest";
import { createContext, type ScriptHost } from "../../src/vm/context";
import { ModuleInstance } from "../../src/vm/interpreter";
import { compileProgram } from "../../src/vm/validate";
import {
  ScriptArray,
  ScriptIntent,
  ScriptObject,
  frozenObject,
  type IntentOp,
} from "../../src/vm/value";
import { createWorld, step } from "../../src/sim/world";

type Outcome = "REJECT" | "UNDEFINED" | "INERT" | "HALT";

/** Builds the minimal hostile-world host for one escape probe. */
function makeHost(): ScriptHost {
  return {
    id: 1,
    x: 5.5,
    y: 5.5,
    busy: false,
    capacity: 50,
    time: 0,
    memory: new ScriptObject(),
    random: () => 0.5,
    log: () => {},
    heldItem: () => null,
    count: () => 0,
    scan: () => new ScriptArray(),
    structureTile: () => null,
    resourceTile: () => null,
    robotTile: () => null,
    isInRange: () => false,
    check: () => ({ ok: true, possible: true, reason: "Ok" }),
    action: () =>
      frozenObject([
        ["kind", "mine"],
        ["progress", 0.5],
        ["done", false],
        ["failed", false],
        ["reason", null],
        ["elapsed", 100],
      ]),
    distanceTo: () => 0,
    intent: (op: IntentOp) => new ScriptIntent(op),
  };
}

/** Classifies one probe through the real compile-and-run pipeline. */
function classify(source: string): { outcome: Outcome; message: string } {
  const compiled = compileProgram(source);
  if (compiled.program === null) {
    return {
      outcome: "REJECT",
      message: compiled.diagnostics.map((entry) => entry.message).join("; "),
    };
  }
  const instance = new ModuleInstance(compiled.program, 1);
  const host = makeHost();
  const outcome = instance.run(createContext({ ...host, memory: instance.memory }));
  if (!outcome.halted) {
    return { outcome: "INERT", message: "" };
  }
  const message = outcome.error?.message ?? "";
  if (/not defined|not callable|Cannot read/.test(message)) {
    return { outcome: "UNDEFINED", message };
  }
  return { outcome: "HALT", message };
}

/** Wraps a probe body in the required exported main. */
function main(body: string): string {
  return `export function main(ctx: RobotContext): Intent | null {\n${body}\nreturn null;\n}`;
}

describe("escape suite", () => {
  const ambient = [
    "window",
    "self",
    "document",
    "navigator",
    "location",
    "history",
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "caches",
    "importScripts",
    "postMessage",
    "MessageChannel",
    "Worker",
    "SharedWorker",
    "performance",
    "crypto",
    "structuredClone",
    "Blob",
    "FileReader",
    "URL.createObjectURL",
    "Audio",
    "Image",
    "console",
    "process",
    "require",
    "module",
    "exports",
    "__dirname",
    "__filename",
    "globalThis",
    "Function",
    "eval",
    "setTimeout",
    "setInterval",
    "queueMicrotask",
    "requestAnimationFrame",
    "Proxy",
    "Reflect",
    "WeakMap",
    "WeakSet",
    "SharedArrayBuffer",
    "Atomics",
    "WebAssembly",
  ];

  it.each(ambient)("has no ambient binding for %s", (name) => {
    const result = classify(main(`${name}.x = 1;`));
    expect(["REJECT", "UNDEFINED"]).toContain(result.outcome);
  });

  it.each([
    "Date.now()",
    "performance.now()",
    "Math.random()",
    "new Date()",
    "Promise.resolve(1)",
    "async function f() {}",
    "await Promise.resolve(1)",
    "import('https://example.com/x.js')",
    "this",
  ])("blocks nondeterminism or scheduling: %s", (snippet) => {
    const result = classify(main(`const probe = ${snippet};`));
    expect(result.outcome).not.toBe("INERT");
  });

  it.each([
    "Function('return this')()",
    "eval('1 + 1')",
    "(0, eval)('1 + 1')",
    "({}).constructor.constructor('return globalThis')()",
    "[].constructor.constructor('return globalThis')()",
    "''.sub.constructor('return globalThis')()",
    "(function () {}).constructor('return this')()",
    "(() => {}).constructor('return this')()",
    "ctx.constructor.constructor('return this')()",
    "ctx.pos.constructor.constructor('return this')()",
    "ctx.memory.constructor.constructor('return this')()",
    "ctx.action.constructor.constructor('return this')()",
    "globalThis['eval']('1')",
    "new Function('return 1')",
  ])("blocks dynamic construction: %s", (snippet) => {
    const result = classify(main(`const probe = ${snippet};`));
    expect(["REJECT", "UNDEFINED", "HALT"]).toContain(result.outcome);
  });

  it("keeps engine prototypes clean after pollution attempts", () => {
    const probes = [
      "Object.prototype.polluted = 1;",
      "({}).__proto__.polluted = 1;",
      "[].__proto__.polluted = 1;",
      "ctx.memory.__proto__.polluted = 1;",
      "ctx.__proto__.polluted = 1;",
      "Object.setPrototypeOf(ctx.memory, null);",
      "Object.defineProperty(Object.prototype, 'x', { value: 1 });",
      "delete Object.prototype.toString;",
    ];
    for (const probe of probes) {
      const result = classify(main(probe));
      expect(result.outcome).not.toBe("INERT");
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty("x");
      expect(typeof Object.prototype.toString).toBe("function");
    }
  });

  it("ignores engine-state writes through frozen snapshots", () => {
    const probes = [
      "ctx.pos.x = 999;",
      "ctx.pos = { x: 0, y: 0 };",
      "ctx.action.done = true;",
      "ctx.action.progress = 1;",
      "ctx.carrying = () => 999;",
      "ctx.carrying = 0;",
      "ctx.log = () => {};",
      "ctx.random = () => 0;",
      "const i = ctx.doWait(50); (i as any).ms = 99999;",
    ];
    for (const probe of probes) {
      const result = classify(main(probe));
      expect(["INERT", "REJECT"]).toContain(result.outcome);
    }
  });

  it("keeps scan results detached from the simulation", () => {
    const hit = frozenObject([
      ["id", 1000001],
      ["kind", "iron_vein"],
      ["pos", frozenObject([["x", 1], ["y", 1]])],
      ["distance", 1],
      ["data", frozenObject([["amount", 10]])],
    ]);
    const hits = new ScriptArray([hit]);
    hits.frozen = true;
    const compiled = compileProgram(
      main(`
        const first = ctx.scan("iron_vein")[0];
        (first as any).pos.x = 0;
        (first as any).data.amount = 0;
        const all = ctx.scan("iron_vein");
        all.length = 0;
        (all as any).push({ id: 1 });
        ctx.memory.amount = first.data.amount;
      `)
    );
    expect(compiled.program).not.toBeNull();
    const instance = new ModuleInstance(compiled.program!, 1);
    const host = makeHost();
    const outcome = instance.run(
      createContext({ ...host, memory: instance.memory, scan: () => hits })
    );
    expect(outcome.halted).toBe(false);
    expect(instance.serializeMemory()).toEqual({ amount: 10 });
  });

  it("halts runaway loops, recursion, strings, arrays, memory, and logs", () => {
    const cases = [
      main("while (true) {}"),
      main("for (;;) {}"),
      main("do {} while (true);"),
      "function f(n: number): number { return f(n + 1); }\n" +
        main("f(0);"),
      main("let s = 'x'; while (true) { s += s; }"),
      main("const a: number[] = []; for (;;) { a.push(1); }"),
      main("ctx.memory.big = 'x'.repeat(1000).repeat(1000);"),
      main("for (let i = 0; i < 1_000_000; i += 1) { ctx.log('x'); }"),
      main("let o: any = {}; for (;;) { o = { a: o, b: o }; }"),
    ];
    for (const source of cases) {
      const result = classify(source);
      expect(result.outcome).toBe("HALT");
    }
  });

  it("keeps the simulation running after a robot halts", () => {
    const world = createWorld(301, 2);
    world.script.deploy(
      [0],
      main("while (true) {}"),
      "runaway",
      world.seed
    );
    for (let tick = 0; tick < 100; tick += 1) {
      step(world);
    }
    expect(world.tick).toBe(100);
    expect(world.script.states([0])[0].error).not.toBeNull();
    expect(world.robots.count).toBe(2);
  });

  it("supports the documented module semantics", () => {
    const hoisting = classify(`
      export function main(ctx: RobotContext): Intent | null { return later(ctx); }
      function later(ctx: RobotContext): Intent | null { return null; }
    `);
    expect(hoisting.outcome).toBe("INERT");

    const recursion = classify(`
      function down(n: number): number { return n <= 0 ? 0 : down(n - 1); }
      export function main(ctx: RobotContext): Intent | null { ctx.memory.value = down(20); return null; }
    `);
    expect(recursion.outcome).toBe("INERT");

    const closure = classify(`
      let n = 0;
      function bump(): void { n += 1; }
      export function main(ctx: RobotContext): Intent | null { bump(); ctx.memory.n = n; return null; }
    `);
    expect(closure.outcome).toBe("INERT");

    const stateCap = classify(`
      let s = 'x'.repeat(1000) + 'y'.repeat(1000);
      export function main(ctx: RobotContext): Intent | null { return null; }
    `);
    expect(stateCap.outcome).toBe("HALT");

    const nonSerializable = classify(`
      let m = new Map();
      export function main(ctx: RobotContext): Intent | null { m.set('a', 1); return null; }
    `);
    // Map is allowed, but functions cannot be persisted; this one is serializable.
    expect(nonSerializable.outcome).toBe("INERT");

    const helperEscape = classify(`
      function h(): unknown { return fetch('https://x'); }
      export function main(ctx: RobotContext): Intent | null { h(); return null; }
    `);
    expect(["REJECT", "UNDEFINED"]).toContain(helperEscape.outcome);
  });
});
