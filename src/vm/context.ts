import {
  BUILD_KINDS,
  ITEM_KINDS,
  RECIPES_BY_ID,
  RESOURCE_KINDS,
  SCAN_RADIUS,
  STRUCTURE_KINDS,
  type ItemKind,
  type RecipeId,
  type StructureKind,
} from "../content";
import { INTERACT_RANGE, hexTileAt } from "../sim/hex";
import { formatLogValue } from "./serialize";
import {
  ScriptArray,
  ScriptIntent,
  ScriptNative,
  ScriptObject,
  frozenObject,
  type IntentOp,
  type ScriptValue,
} from "./value";

/** A tile coordinate returned by a host lookup. */
export interface TilePoint {
  x: number;
  y: number;
}

/** The result of asking whether an intent can run right now. */
export interface CheckResult {
  /** True when the intent can run now. */
  ok: boolean;
  /** Alias of `ok`, kept for scripts written against the first API. */
  possible: boolean;
  /** "Ok" when possible; otherwise a short reason such as "out of range". */
  reason: string;
}

/** The simulation services the context exposes to one robot. */
export interface ScriptHost {
  id: number;
  x: number;
  y: number;
  busy: boolean;
  capacity: number;
  time: number;
  memory: ScriptObject;
  random(): number;
  log(message: string): void;
  /** The item in the robot's holding slot, or null when hands are empty. */
  heldItem(): ItemKind | null;
  /** Total units of one item across the holding slot and inventory. */
  count(item: ItemKind): number;
  scan(kind: string): ScriptArray;
  structureTile(id: number): TilePoint | null;
  resourceTile(id: number): TilePoint | null;
  robotTile(id: number): TilePoint | null;
  isInRange(x: number, y: number): boolean;
  action(): ScriptObject | null;
  distanceTo(x: number, y: number): number;
  intent(op: IntentOp): ScriptIntent;
  check(op: IntentOp): CheckResult;
}

/**
 * Builds the frozen `ctx` object for one evaluation. Every command closes over
 * the host adapter, so user code never receives a live entity or a host
 * function it can inspect.
 */
export function createContext(host: ScriptHost): ScriptObject {
  const context = new ScriptObject();
  context.props.set("id", host.id);
  context.props.set("pos", frozenObject([["x", host.x], ["y", host.y]]));
  context.props.set("busy", host.busy);
  context.props.set("capacity", host.capacity);
  context.props.set("scanRadius", SCAN_RADIUS);
  context.props.set("interactRadius", INTERACT_RANGE);
  context.props.set("time", host.time);
  context.props.set("memory", host.memory);
  context.props.set("action", host.action());
  context.props.set("carrying", new ScriptNative("carrying", () => host.heldItem()));
  context.props.set("has", new ScriptNative("has", (interpreter, args) => {
    const item = itemArg(interpreter, args[0], "has");
    const count = interpreter.number(args[1] ?? 0, "has");
    return host.count(item) >= count;
  }));
  context.props.set("scan", new ScriptNative("scan", (interpreter, args) => {
    const kind = interpreter.string(args[0], "scan");
    if (!isWorldKind(kind)) {
      interpreter.halt(`scan cannot find \`${kind}\`; pass a structure, plan, robot, or resource kind`);
    }
    return host.scan(kind);
  }));
  context.props.set("isInRange", new ScriptNative("isInRange", (interpreter, args) => {
    const point = pointArg(interpreter, args[0], "isInRange");
    return host.isInRange(point.x, point.y);
  }));
  context.props.set("distanceTo", new ScriptNative("distanceTo", (interpreter, args) => {
    const point = pointArg(interpreter, args[0], "distanceTo");
    return host.distanceTo(point.x, point.y);
  }));
  context.props.set("log", new ScriptNative("log", (_interpreter, args) => {
    host.log(formatLogValue(args[0]));
    return undefined;
  }));
  /** Stops this robot with a script error carrying the supplied message. */
  context.props.set(
    "error",
    new ScriptNative("error", (interpreter, args) => {
      const message = interpreter.string(args[0], "error");
      return interpreter.halt(message);
    })
  );
  context.props.set("random", new ScriptNative("random", () => host.random()));
  /**
   * Exposes feasibility checks so scripts can inspect range, materials, and
   * capacity without accidentally issuing the intent.
   */
  context.props.set(
    "check",
    new ScriptNative("check", (interpreter, args) => {
      const value = args[0];
      if (value === null || value === undefined) {
        return frozenObject([
          ["ok", true],
          ["possible", true],
          ["reason", "Ok"],
        ]);
      }
      if (!(value instanceof ScriptIntent)) {
        interpreter.halt("check expects an Intent returned by a ctx do* command, or null");
      }
      const intent = value as ScriptIntent;
      const result = host.check(intent.op);
      return frozenObject([
        ["ok", result.ok],
        ["possible", result.possible],
        ["reason", result.reason],
      ]);
    })
  );
  context.props.set("doWait", new ScriptNative("doWait", (interpreter, args) => {
    const ms = Math.max(0, Math.min(60_000, interpreter.number(args[0] ?? 0, "doWait")));
    return host.intent({ kind: "wait", ms });
  }));
  context.props.set("doMoveTo", new ScriptNative("doMoveTo", (interpreter, args) => {
    const point = pointArg(interpreter, args[0], "doMoveTo");
    return host.intent({ kind: "move", x: point.x, y: point.y });
  }));
  context.props.set("doMine", new ScriptNative("doMine", (interpreter, args) => {
    const id = interpreter.number(args[0], "doMine");
    const tile = host.resourceTile(id);
    return host.intent({ kind: "mine", x: tile?.x ?? -1, y: tile?.y ?? -1 });
  }));
  /** Builds a put intent; omitted item/count mean all carried and all legal. */
  context.props.set("doPut", new ScriptNative("doPut", (interpreter, args) => {
    const id = interpreter.number(args[0], "doPut");
    const item =
      args[1] === undefined || args[1] === null
        ? null
        : itemArg(interpreter, args[1], "doPut");
    const count = optionalCount(interpreter, args[2], "doPut");
    const tile = host.structureTile(id);
    return host.intent({
      kind: "put",
      x: tile?.x ?? -1,
      y: tile?.y ?? -1,
      item,
      count,
    });
  }));
  /** Builds a take intent; the executor enforces range and capacity. */
  context.props.set("doTake", new ScriptNative("doTake", (interpreter, args) => {
    const id = interpreter.number(args[0], "doTake");
    const item = itemArg(interpreter, args[1], "doTake");
    const count = optionalCount(interpreter, args[2], "doTake");
    const tile = host.structureTile(id);
    return host.intent({
      kind: "take",
      x: tile?.x ?? -1,
      y: tile?.y ?? -1,
      item,
      count,
    });
  }));
  /** Builds a placement intent for a plan or a robot spawn. */
  context.props.set("doBuild", new ScriptNative("doBuild", (interpreter, args) => {
    const kind = interpreter.string(args[0], "doBuild");
    if (!isBuildKind(kind)) {
      interpreter.halt(`build cannot create \`${kind}\`; pass a structure or "robot"`);
    }
    const point = pointArg(interpreter, args[1], "doBuild");
    const tile = hexTileAt(point.x, point.y);
    const recipe = optionalRecipe(interpreter, args[2]);
    return host.intent({
      kind: "build",
      structure: kind,
      x: tile.x,
      y: tile.y,
      recipe,
    });
  }));
  /** Builds a hand-craft intent; validation happens in the executor. */
  context.props.set("doCraft", new ScriptNative("doCraft", (interpreter, args) => {
    const recipe = interpreter.string(args[0], "doCraft");
    if (RECIPES_BY_ID[recipe as RecipeId] === undefined) {
      interpreter.halt(`doCraft expects a recipe id such as "iron_plate"`);
    }
    return host.intent({ kind: "craft", recipe });
  }));
  /** Sets the craftable pattern on a workbench in range. */
  context.props.set(
    "doSetPattern",
    new ScriptNative("doSetPattern", (interpreter, args) => {
      const id = interpreter.number(args[0], "doSetPattern");
      const item = interpreter.string(args[1], "doSetPattern");
      const recipe = RECIPES_BY_ID[item as RecipeId];
      if (recipe === undefined || recipe.output !== item) {
        interpreter.halt(
          `doSetPattern expects a craftable item such as "iron_gear"`
        );
      }
      const tile = host.structureTile(id);
      return host.intent({
        kind: "pattern",
        x: tile?.x ?? -1,
        y: tile?.y ?? -1,
        item,
      });
    })
  );
  /** Builds an intent to craft the current workbench pattern. */
  context.props.set(
    "doCraftAt",
    new ScriptNative("doCraftAt", (interpreter, args) => {
      const id = interpreter.number(args[0], "doCraftAt");
      const tile = host.structureTile(id);
      return host.intent({
        kind: "craftAt",
        x: tile?.x ?? -1,
        y: tile?.y ?? -1,
      });
    })
  );
  /** Builds an intent to finish an already supplied construction plan. */
  context.props.set(
    "doConstruct",
    new ScriptNative("doConstruct", (interpreter, args) => {
      const id = interpreter.number(args[0], "doConstruct");
      const tile = host.structureTile(id);
      return host.intent({
        kind: "construct",
        x: tile?.x ?? -1,
        y: tile?.y ?? -1,
      });
    })
  );
  /** Builds an intent to stop another robot; validation happens in the executor. */
  context.props.set(
    "doStop",
    new ScriptNative("doStop", (interpreter, args) => {
      const target = interpreter.number(args[0], "doStop");
      const message =
        args[1] === undefined || args[1] === null
          ? null
          : interpreter.string(args[1], "doStop");
      return host.intent({ kind: "stop", target, message });
    })
  );
  context.frozen = true;
  return context;
}

/** Validates an item kind argument and returns its canonical name. */
function itemArg(
  interpreter: { halt(message: string): never },
  value: ScriptValue,
  where: string
): ItemKind {
  if (typeof value !== "string" || !ITEM_KINDS.includes(value as ItemKind)) {
    interpreter.halt(`${where} expects an item kind such as "iron_ore"`);
  }
  return value as ItemKind;
}

/** Reads an optional positive item count, rejecting negatives and fractions. */
function optionalCount(
  interpreter: { halt(message: string): never; number(value: ScriptValue, where: string): number },
  value: ScriptValue,
  where: string
): number | null {
  if (value === undefined) {
    return null;
  }
  const count = Math.floor(interpreter.number(value, where));
  if (count <= 0) {
    interpreter.halt(`${where} count must be a positive whole number`);
  }
  return count;
}

/** Validates an optional assembler recipe name. */
function optionalRecipe(
  interpreter: { halt(message: string): never },
  value: ScriptValue
): RecipeId | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== "string" || RECIPES_BY_ID[value as RecipeId] === undefined) {
    interpreter.halt("doBuild expects a recipe id such as \"iron_gear\"");
  }
  return value as RecipeId;
}

/** Reads a Point-shaped object from user code without snapping to a square. */
function pointArg(
  interpreter: { halt(message: string): never; number(value: ScriptValue, where: string): number },
  value: ScriptValue,
  where: string
): TilePoint {
  if (!(value instanceof ScriptObject)) {
    interpreter.halt(`${where} expects a Point such as { x: 10, y: 20 }`);
  }
  const x = value.get("x");
  const y = value.get("y");
  if (x === undefined || y === undefined) {
    interpreter.halt(`${where} expects a Point with x and y`);
  }
  return {
    x: interpreter.number(x, where),
    y: interpreter.number(y, where),
  };
}

/** True for the object families that scan can return. */
function isWorldKind(kind: string): boolean {
  return (
    kind === "plan" ||
    kind === "robot" ||
    STRUCTURE_KINDS.includes(kind as StructureKind) ||
    (RESOURCE_KINDS as readonly string[]).includes(kind)
  );
}

/** True for buildable structure kinds plus the robot entity. */
function isBuildKind(kind: string): boolean {
  return (BUILD_KINDS as readonly string[]).includes(kind);
}

/** Re-exported so callers can type a host without importing content. */
export type { StructureKind };
