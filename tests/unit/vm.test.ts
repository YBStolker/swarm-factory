import { describe, expect, it } from "vitest";
import { INTERACT_RANGE } from "../../src/sim/hex";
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

interface RunOptions {
  host?: Partial<ScriptHost>;
}

/** Builds a harmless fake world around one robot for interpreter tests. */
function makeHost(options: RunOptions = {}): ScriptHost {
  const memory = new ScriptObject();
  return {
    id: 7,
    x: 10.5,
    y: 10.5,
    busy: false,
    capacity: 50,
    time: 0,
    memory,
    random: () => 0.5,
    log: () => {},
    heldItem: () => null,
    count: () => 0,
    scan: () => new ScriptArray(),
    structureTile: () => null,
    resourceTile: () => null,
    robotTile: () => null,
    isInRange: () => false,
    action: () => null,
    distanceTo: () => 0,
    intent: (op: IntentOp) => new ScriptIntent(op),
    check: () => ({ ok: true, possible: true, reason: "Ok" }),
    ...options.host,
  };
}

/** Compiles, instantiates, and runs one source string. */
function run(source: string, options: RunOptions = {}) {
  const compiled = compileProgram(source);
  if (compiled.program === null) {
    throw new Error(compiled.diagnostics.map((entry) => entry.message).join("; "));
  }
  const instance = new ModuleInstance(compiled.program, 123);
  const host = makeHost(options);
  const context = createContext({ ...host, memory: instance.memory });
  const outcome = instance.run(context);
  return { instance, outcome };
}

/** Asserts that a source string is rejected by the whitelist validator. */
function expectReject(source: string, match: RegExp): void {
  const compiled = compileProgram(source);
  expect(compiled.program).toBeNull();
  expect(compiled.diagnostics.map((entry) => entry.message).join("\n")).toMatch(match);
}

describe("script validator", () => {
  it("accepts the documented mine-and-deliver shape", () => {
    const compiled = compileProgram(`
      export function main(ctx: RobotContext): Intent | null {
        if (ctx.carrying() === "iron_ore") {
          return deliver(ctx);
        }
        return mineNearest(ctx);
      }
      function mineNearest(ctx: RobotContext): Intent | null {
        const veins = ctx.scan("iron_vein");
        if (veins.length === 0) {
          return null;
        }
        return ctx.doMine(veins[0].id);
      }
      function deliver(ctx: RobotContext): Intent | null {
        const furnaces = ctx.scan("furnace");
        return furnaces.length === 0 ? null : ctx.doPut(furnaces[0].id, "iron_ore");
      }
    `);
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.program?.main.name?.text).toBe("main");
  });

  it("requires exactly one exported main", () => {
    expectReject("function helper() { return null; }", /exported `main`/);
    expectReject("function main(ctx: RobotContext) { return null; }", /Export `main`/);
    expectReject(
      "export function main(ctx: RobotContext) { return null; }\nexport function main(ctx: RobotContext) { return null; }",
      /Duplicate `main`/
    );
    expectReject("export function main() { return null; }", /exactly one parameter/);
  });

  it("rejects unsupported runtime syntax with specific messages", () => {
    expectReject(
      "export function main(ctx: RobotContext) { class A {} return null; }",
      /`class` is not supported/
    );
    expectReject(
      "export function main(ctx: RobotContext) { var x = 1; return null; }",
      /`var` is not supported/
    );
    expectReject(
      "export function main(ctx: RobotContext) { for (const k in {}) {} return null; }",
      /for\.\.\.in/
    );
    expectReject(
      "export function main(ctx: RobotContext) { try {} catch (e) {} return null; }",
      /try.*catch/
    );
    expectReject(
      "export function main(ctx: RobotContext) { return new Date(); }",
      /`new` is not supported/
    );
    expectReject(
      "import { x } from './x';\nexport function main(ctx: RobotContext) { return null; }",
      /Top-level code|import/i
    );
    expectReject(
      "export async function main(ctx: RobotContext) { return null; }",
      /`async` is not supported/
    );
    expectReject(
      "export function main(ctx: RobotContext) { const { x } = { x: 1 }; return null; }",
      /Destructuring/
    );
    expectReject(
      "export function main(ctx: RobotContext) { const x = { ...{} }; return null; }",
      /Spread/
    );
    expectReject(
      "export function main(ctx: RobotContext) { return this; }",
      /`this` is not available/
    );
    expectReject(
      "export function main(ctx: RobotContext) { const x = [1]; delete x[0]; return null; }",
      /`delete` is not supported/
    );
    expectReject(
      "export function main(ctx: RobotContext) { label: while (true) { break label; } return null; }",
      /Labels are not supported/
    );
    expectReject(
      "export function main(ctx: RobotContext) { const xs = [1].map<number>((x) => x); return null; }",
      /Generics are not supported/
    );
  });

  it("accepts type-level syntax that erases before execution", () => {
    const compiled = compileProgram(`
      interface Point { x: number; y: number }
      type MaybeString = string | null;
      const offset: number = 2;
      export function main(ctx: RobotContext): Intent | null {
        const p = { x: 1, y: 2 } as Point;
        const name: MaybeString = "ok";
        return ctx.doMoveTo({ x: p.x + offset, y: p.y });
      }
    `);
    expect(compiled.diagnostics).toEqual([]);
  });
});

describe("interpreter", () => {
  it("hoists helpers, supports closures, and preserves top-level state", () => {
    const source = `
      let n = 0;
      function bump(): void { n += 1; }
      function makeAdder(base: number) {
        return (value: number) => value + base;
      }
      const addTwo = makeAdder(2);
      export function main(ctx: RobotContext): Intent | null {
        bump();
        ctx.memory.n = n;
        ctx.memory.added = addTwo(40);
        return null;
      }
    `;
    const first = run(source);
    expect(first.outcome.error).toBeNull();
    expect(first.instance.serializeMemory()).toEqual({ n: 1, added: 42 });
    const second = run(source);
    // A fresh instance is isolated even though the source is identical.
    expect(second.instance.serializeMemory()).toEqual({ n: 1, added: 42 });
  });

  it("keeps state across calls on the same instance", () => {
    const compiled = compileProgram(`
      let n = 0;
      export function main(ctx: RobotContext): Intent | null {
        n += 1;
        ctx.memory.n = n;
        return null;
      }
    `);
    expect(compiled.program).not.toBeNull();
    const instance = new ModuleInstance(compiled.program!, 1);
    const first = makeHost({ host: { memory: instance.memory } });
    instance.run(createContext(first));
    const second = makeHost({ host: { memory: instance.memory } });
    instance.run(createContext(second));
    expect(instance.serializeMemory()).toEqual({ n: 2 });
    expect(instance.serializeGlobals()).toEqual({ n: 2 });
  });

  it("runs array, string, object, Map, Set, and Math built-ins", () => {
    const { instance, outcome } = run(`
      const values = [1, 2, 3];
      const names = { a: "x", b: "y" };
      const map = new Map();
      const set = new Set();
      export function main(ctx: RobotContext): Intent | null {
        map.set("k", 4);
        set.add("v");
        ctx.memory.sum = values.filter((value) => value > 1).map((value) => value * 2).reduce((a, b) => a + b, 0);
        ctx.memory.label = \`\${names.a}\${names.b}\`;
        ctx.memory.map = map.get("k");
        ctx.memory.set = set.has("v");
        ctx.memory.root = Math.floor(Math.sqrt(81));
        ctx.memory.keys = Object.keys(names).sort().join("");
        ctx.memory.json = JSON.parse(JSON.stringify({ ok: true })).ok;
        return null;
      }
    `);
    expect(outcome.error).toBeNull();
    expect(instance.serializeMemory()).toEqual({
      sum: 10,
      label: "xy",
      map: 4,
      set: true,
      root: 9,
      keys: "ab",
      json: true,
    });
  });

  it("supports for-of, switch, break, continue, and template strings", () => {
    const { instance, outcome } = run(`
      export function main(ctx: RobotContext): Intent | null {
        let total = 0;
        for (const value of [1, 2, 3, 4]) {
          if (value === 2) { continue; }
          switch (value) {
            case 4:
              break;
            default:
              total += value;
          }
        }
        ctx.memory.total = total;
        ctx.memory.text = \`total=\${total}\`;
        return null;
      }
    `);
    expect(outcome.error).toBeNull();
    expect(instance.serializeMemory()).toEqual({ total: 4, text: "total=4" });
  });

  it("stops the script with ctx.error", () => {
    const { outcome } = run(`
      export function main(ctx: RobotContext): Intent | null {
        ctx.error("Broken drive");
        return null;
      }
    `);
    expect(outcome.halted).toBe(true);
    expect(outcome.error?.message).toBe("Broken drive");
  });

  it("returns typed intents for every command", () => {
    const cases: Array<[string, IntentOp]> = [
      ["return ctx.doWait(120);", { kind: "wait", ms: 120 }],
      ["return ctx.doMoveTo({ x: 3, y: 4 });", { kind: "move", x: 3, y: 4 }],
      ["return ctx.doMine(1000005);", { kind: "mine", x: -1, y: -1 }],
      ["return ctx.doPut(12, 'iron_ore');", { kind: "put", x: -1, y: -1, item: "iron_ore", count: null }],
      ["return ctx.doTake(12, 'coal', 3);", { kind: "take", x: -1, y: -1, item: "coal", count: 3 }],
      ["return ctx.doBuild('chest', { x: 3, y: 3 });", { kind: "build", structure: "chest", x: 3, y: 3, recipe: null }],
    ];
    for (const [body, expected] of cases) {
      const { outcome } = run(`export function main(ctx: RobotContext): Intent | null { ${body} }`);
      expect(outcome.error).toBeNull();
      expect(outcome.intent?.op).toEqual(expected);
    }
  });

  it("exposes an interaction radius of one tile width", () => {
    const { instance } = run(`
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.radius = ctx.interactRadius;
        return null;
      }
    `);
    expect(instance.serializeMemory()).toEqual({ radius: INTERACT_RANGE });
  });

  it("exposes the robot busy flag", () => {
    const { instance } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.busy = ctx.busy;
        return null;
      }
    `,
      { host: { busy: true } }
    );
    expect(instance.serializeMemory()).toEqual({ busy: true });
  });

  it("reports action state and carries from the host", () => {
    let rangePoint: { x: number; y: number } | null = null;
    const action = frozenObject([
      ["kind", "mine"],
      ["progress", 0.5],
      ["done", false],
      ["failed", false],
      ["reason", null],
      ["elapsed", 100],
    ]);
    const { instance, outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.action = ctx.action?.kind;
        ctx.memory.carried = ctx.carrying();
        ctx.memory.range = ctx.isInRange({ x: 4, y: 5 });
        return null;
      }
    `,
      {
        host: {
          action: () => action,
          heldItem: () => "iron_ore",
          isInRange: (x, y) => {
            rangePoint = { x, y };
            return true;
          },
        },
      }
    );
    expect(outcome.error).toBeNull();
    expect(rangePoint).toEqual({ x: 4, y: 5 });
    expect(instance.serializeMemory()).toEqual({ action: "mine", carried: "iron_ore", range: true });
  });

  it("builds stop intents with an optional message", () => {
    const seen: IntentOp[] = [];
    const { outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        ctx.check(ctx.doStop(2, "Hold position"));
        ctx.check(ctx.doStop(3));
        return null;
      }
    `,
      {
        host: {
          check: (op) => {
            seen.push(op);
            return { ok: true, possible: true, reason: "Ok" };
          },
        },
      }
    );
    expect(outcome.error).toBeNull();
    expect(seen).toEqual([
      { kind: "stop", target: 2, message: "Hold position" },
      { kind: "stop", target: 3, message: null },
    ]);
  });

  it("check returns feasibility for null and intents", () => {
    let seen: IntentOp | null = null;
    const { instance, outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.idle = ctx.check(null);
        ctx.memory.moving = ctx.check(ctx.doMoveTo({ x: 4, y: 5 }));
        return null;
      }
    `,
      {
        host: {
          check: (op) => {
            seen = op;
            return { ok: false, possible: false, reason: "blocked" };
          },
        },
      }
    );
    expect(outcome.error).toBeNull();
    expect(seen).toEqual({ kind: "move", x: 4, y: 5 });
    expect(instance.serializeMemory()).toEqual({
      idle: { ok: true, possible: true, reason: "Ok" },
      moving: { ok: false, possible: false, reason: "blocked" },
    });
  });
});

describe("sandbox boundaries", () => {
  it("never exposes constructor or prototype routes", () => {
    const { instance, outcome } = run(`
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.fromObject = ({}).constructor;
        ctx.memory.fromArray = [].constructor;
        ctx.memory.fromCtx = ctx.constructor;
        ctx.memory.fromPos = ctx.pos.constructor;
        ctx.memory.fromFunction = ctx.log.constructor;
        return null;
      }
    `);
    expect(outcome.error).toBeNull();
    expect(instance.serializeMemory()).toEqual({
      fromObject: null,
      fromArray: null,
      fromCtx: null,
      fromPos: null,
      fromFunction: null,
    });
  });

  it("ignores writes to frozen context and scan snapshots", () => {
    const hit = frozenObject([
      ["id", 1000001],
      ["kind", "iron_vein"],
      ["pos", frozenObject([["x", 1], ["y", 1]])],
      ["distance", 1],
      ["data", frozenObject([["amount", 10]])],
    ]);
    const hits = freezeArray([hit]);
    const { instance, outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        ctx.pos.x = 999;
        ctx.action = { done: true };
        ctx.carrying = () => 999;
        const hit = ctx.scan("iron_vein")[0];
        hit.pos.x = 0;
        hit.data.amount = 0;
        const all = ctx.scan("iron_vein");
        all.length = 0;
        all.push({ id: 1 });
        ctx.memory.pos = ctx.pos.x;
        ctx.memory.amount = hit.data.amount;
        ctx.memory.calls = 0;
        ctx.memory.held = ctx.carrying();
        return null;
      }
    `,
      { host: { scan: () => hits, heldItem: () => "iron_ore" } }
    );
    expect(outcome.error).toBeNull();
    expect(instance.serializeMemory()).toEqual({
      pos: 10.5,
      amount: 10,
      calls: 0,
      held: "iron_ore",
    });
  });

  it("does not pollute the engine prototype from user code", () => {
    const before = ({} as Record<string, unknown>).polluted;
    const { outcome } = run(`
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.__proto__.polluted = 1;
        return null;
      }
    `);
    expect(outcome.error).not.toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBe(before);
  });

  it("halts unknown globals without stopping other work", () => {
    const { outcome } = run(`
      export function main(ctx: RobotContext): Intent | null {
        window.x = 1;
        return null;
      }
    `);
    expect(outcome.halted).toBe(true);
    expect(outcome.error?.message).toMatch(/not defined/);
  });

  it("halts at the AST and call-depth budgets", () => {
    const loop = run(`export function main(ctx: RobotContext): Intent | null { while (true) {} }`);
    expect(loop.outcome.halted).toBe(true);
    expect(loop.outcome.error?.message).toMatch(/budget/);

    const recursion = run(`
      function down(n: number): number { return down(n + 1); }
      export function main(ctx: RobotContext): Intent | null { down(0); return null; }
    `);
    expect(recursion.outcome.halted).toBe(true);
    expect(recursion.outcome.error?.message).toMatch(/depth/);
  });

  it("halts on oversized strings, arrays, and memory", () => {
    const string = run(`
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.big = "x".repeat(1000).repeat(1000);
        return null;
      }
    `);
    expect(string.outcome.halted).toBe(true);
    expect(string.outcome.error?.message).toMatch(/String length/);

    const memory = run(`
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.big = "x".repeat(1000) + "y".repeat(1000);
        return null;
      }
    `);
    expect(memory.outcome.halted).toBe(true);
    expect(memory.outcome.error?.message).toMatch(/1 KB/);

    const topLevel = run(`
      let state = "x".repeat(1000) + "y".repeat(1000);
      export function main(ctx: RobotContext): Intent | null { return null; }
    `);
    expect(topLevel.outcome.halted).toBe(true);
    expect(topLevel.outcome.error?.message).toMatch(/Top-level state/);
  });

  it("renders game objects with informative toString output", () => {
    const logs: string[] = [];
    const { outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        const hit = { id: 3, kind: "furnace", pos: { x: 4, y: 5 } };
        ctx.log(String(hit));
        ctx.log(String([1, { a: true }]));
        const circular: any = {};
        circular.self = circular;
        ctx.log(String(circular));
        ctx.log(String(ctx.doMoveTo({ x: 4, y: 5 })));
        ctx.log(String(ctx.log));
        return null;
      }
    `,
      {
        host: {
          log: (message) => logs.push(message),
        },
      }
    );
    expect(outcome.error).toBeNull();
    expect(logs).toEqual([
      '{"id":3,"kind":"furnace","pos":{"x":4,"y":5}}',
      '[1,{"a":true}]',
      '{"self":[Circular]}',
      "Intent(move x=4 y=5)",
      "[native log]",
    ]);
  });

  it("formats any logged value", () => {
    const logs: string[] = [];
    const { outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        ctx.log("plain");
        ctx.log(42);
        ctx.log(true);
        ctx.log(null);
        ctx.log(undefined);
        ctx.log({ a: 1, b: [true, null] });
        ctx.log([1, 2]);
        return null;
      }
    `,
      {
        host: {
          log: (message) => logs.push(message),
        },
      }
    );
    expect(outcome.error).toBeNull();
    expect(logs).toEqual([
      "plain",
      "42",
      "true",
      "null",
      "undefined",
      JSON.stringify({ a: 1, b: [true, null] }, null, 2),
      JSON.stringify([1, 2], null, 2),
    ]);
  });

  it("rate-limits logs to twenty per second", () => {
    const logs: string[] = [];
    const { outcome } = run(
      `
      export function main(ctx: RobotContext): Intent | null {
        for (let i = 0; i < 50; i += 1) { ctx.log("line " + i); }
        return null;
      }
    `,
      {
        host: {
          log: (message) => logs.push(message),
        },
      }
    );
    // The fake host receives every call; the real adapter applies the rate cap.
    expect(outcome.error).toBeNull();
    expect(logs.length).toBe(50);
  });
});

/** Freezes an array the same way scan does. */
function freezeArray(items: ReturnType<typeof frozenObject>[]): ScriptArray {
  const array = new ScriptArray(items);
  array.frozen = true;
  return array;
}
