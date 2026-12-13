import type ts from "typescript";

/** Every value a player script can hold. Primitives stay native; composites are sandbox wrappers. */
export type ScriptValue =
  | number
  | string
  | boolean
  | null
  | undefined
  | ScriptObject
  | ScriptArray
  | ScriptFunction
  | ScriptNative
  | ScriptMap
  | ScriptSet
  | ScriptIntent;

/** A runtime error that stops one robot without touching the simulation. */
export class ScriptHalt extends Error {
  /** Creates a halt that names the source line the interpreter was executing. */
  constructor(
    message: string,
    readonly line: number,
    readonly column: number
  ) {
    super(message);
    this.name = "ScriptHalt";
  }
}

/** A mutable binding in a lexical scope. */
export interface Binding {
  value: ScriptValue;
  constant: boolean;
}

/**
 * One lexical scope. Player objects never use JavaScript prototypes; scopes use
 * a chain of maps so lookups are explicit and cannot reach host globals.
 */
export class Scope {
  private readonly bindings = new Map<string, Binding>();

  /** Creates a scope, optionally nested inside a parent scope. */
  constructor(readonly parent: Scope | null = null) {}

  /** Defines or replaces a binding in this exact scope. */
  define(name: string, value: ScriptValue, constant = false): void {
    this.bindings.set(name, { value, constant });
  }

  /** Finds a binding in this scope or any parent scope. */
  find(name: string): Binding | undefined {
    let scope: Scope | null = this;
    while (scope !== null) {
      const binding = scope.bindings.get(name);
      if (binding !== undefined) {
        return binding;
      }
      scope = scope.parent;
    }
    return undefined;
  }

  /** Finds the scope that owns a binding, so assignment can reject constants. */
  owner(name: string): Scope | null {
    let scope: Scope | null = this;
    while (scope !== null) {
      if (scope.bindings.has(name)) {
        return scope;
      }
      scope = scope.parent;
    }
    return null;
  }

  /** Writes an existing binding, returning false when it is constant or absent. */
  assign(name: string, value: ScriptValue): boolean {
    const owner = this.owner(name);
    if (owner === null) {
      return false;
    }
    const binding = owner.bindings.get(name);
    if (binding === undefined || binding.constant) {
      return false;
    }
    binding.value = value;
    return true;
  }

  /** Lists bindings owned by this scope, excluding functions when requested. */
  ownBindings(includeFunctions: boolean): Array<[string, ScriptValue]> {
    const entries: Array<[string, ScriptValue]> = [];
    for (const [name, binding] of this.bindings) {
      if (!includeFunctions && binding.value instanceof ScriptFunction) {
        continue;
      }
      if (binding.value instanceof ScriptNative) {
        continue;
      }
      entries.push([name, binding.value]);
    }
    return entries;
  }
}

/**
 * A player-created object. Properties live in a Map rather than a JavaScript
 * object, so `.constructor` and `__proto__` are ordinary lookups that the
 * interpreter can refuse.
 */
export class ScriptObject {
  readonly props = new Map<string, ScriptValue>();
  frozen = false;

  /** Reads an own property, or undefined when absent. */
  get(key: string): ScriptValue {
    return this.props.get(key);
  }

  /** Writes a property unless the object was frozen by scan or the context. */
  set(key: string, value: ScriptValue): void {
    if (!this.frozen) {
      this.props.set(key, value);
    }
  }

  /** True when the object owns the property. */
  has(key: string): boolean {
    return this.props.has(key);
  }

  /** Informative JSON-like rendering of this object's properties. */
  toString(): string {
    return describeValue(this, new Set());
  }
}

/** A player-created array. Indices are 0-based and length is derived from items. */
export class ScriptArray {
  readonly items: ScriptValue[] = [];
  frozen = false;

  /** Creates an array from existing items, copying them into the wrapper. */
  constructor(items: readonly ScriptValue[] = []) {
    this.items.push(...items);
  }

  /** Returns the number of elements. */
  get length(): number {
    return this.items.length;
  }

  /** Informative JSON-like rendering of this array. */
  toString(): string {
    return describeValue(this, new Set());
  }
}

/** A compiled player function with its captured lexical scope. */
export class ScriptFunction {
  /** Creates a closure over one function declaration or expression. */
  constructor(
    readonly name: string,
    readonly params: readonly string[],
    readonly body: ts.Block | ts.Expression,
    readonly closure: Scope,
    readonly node: ts.FunctionLikeDeclaration
  ) {}

  /** Names the player function without exposing its captured scope. */
  toString(): string {
    return `[function ${this.name}]`;
  }
}

/** A host or built-in function that the interpreter calls directly. */
export class ScriptNative {
  /** Wraps one native implementation under a readable name. */
  constructor(
    readonly name: string,
    readonly impl: NativeImplementation
  ) {}

  /** Names the host function without exposing its implementation. */
  toString(): string {
    return `[native ${this.name}]`;
  }
}

/** The signature of a native function the interpreter can invoke. */
export type NativeImplementation = (
  interpreter: NativeCaller,
  args: readonly ScriptValue[],
  thisValue: ScriptValue
) => ScriptValue;

/** The slice of the interpreter that native functions are allowed to use. */
export interface NativeCaller {
  /** Calls a player function value with an explicit this and argument list. */
  callFunction(
    fn: ScriptFunction,
    args: readonly ScriptValue[],
    thisValue: ScriptValue
  ): ScriptValue;
  /** Raises a halt attributed to the current source line. */
  halt(message: string): never;
  /** Converts a value to a number or halts with a friendly type error. */
  number(value: ScriptValue, where: string): number;
  /** Converts a value to a string or halts with a friendly type error. */
  string(value: ScriptValue, where: string): string;
}

/** An opaque goal returned by a context command. */
export class ScriptIntent {
  /** Wraps one validated intent operation. */
  constructor(readonly op: IntentOp) {}

  /** Renders the requested command with its target details. */
  toString(): string {
    const op = this.op;
    switch (op.kind) {
      case "wait":
        return `Intent(wait ${op.ms}ms)`;
      case "craft":
        return `Intent(craft ${op.recipe})`;
      case "pattern":
        return `Intent(pattern ${op.item} x=${op.x} y=${op.y})`;
      case "stop":
        return `Intent(stop robot ${op.target}${
          op.message === null ? "" : ` "${op.message}"`
        })`;
      case "build":
        return `Intent(build ${op.structure} x=${op.x} y=${op.y})`;
      case "put":
      case "take":
        return `Intent(${op.kind} x=${op.x} y=${op.y}${
          op.item === null ? "" : ` ${op.item}`
        }${op.count === null ? "" : ` x${op.count}`})`;
      default:
        return `Intent(${op.kind} x=${op.x} y=${op.y})`;
    }
  }
}

/** The operations a script may request. Coordinates are whole tiles. */
export type IntentOp =
  | { kind: "wait"; ms: number }
  | { kind: "move"; x: number; y: number }
  | { kind: "mine"; x: number; y: number }
  | {
      kind: "put";
      x: number;
      y: number;
      item: string | null;
      count: number | null;
    }
  | {
      kind: "take";
      x: number;
      y: number;
      item: string | null;
      count: number | null;
    }
  | {
      kind: "build";
      structure: string;
      x: number;
      y: number;
      recipe: string | null;
    }
  | { kind: "craft"; recipe: string }
  | { kind: "pattern"; x: number; y: number; item: string }
  | { kind: "craftAt"; x: number; y: number }
  | { kind: "stop"; target: number; message: string | null }
  | { kind: "construct"; x: number; y: number };

/** A player-created Map with deterministic insertion order. */
export class ScriptMap {
  readonly entries: Array<[ScriptValue, ScriptValue]> = [];

  /** Informative rendering that keeps key/value pairs visible. */
  toString(): string {
    return describeValue(this, new Set());
  }
}

/** A player-created Set with deterministic insertion order. */
export class ScriptSet {
  readonly values: ScriptValue[] = [];

  /** Informative JSON-like rendering of the set values. */
  toString(): string {
    return describeValue(this, new Set());
  }
}

/** Returns a human-readable type name for diagnostics. */
export function typeName(value: ScriptValue): string {
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "undefined";
  }
  if (value instanceof ScriptObject) {
    return "object";
  }
  if (value instanceof ScriptArray) {
    return "array";
  }
  if (value instanceof ScriptFunction || value instanceof ScriptNative) {
    return "function";
  }
  if (value instanceof ScriptMap) {
    return "Map";
  }
  if (value instanceof ScriptSet) {
    return "Set";
  }
  if (value instanceof ScriptIntent) {
    return "Intent";
  }
  return typeof value;
}

/** JavaScript truthiness without host coercion holes. */
export function truthy(value: ScriptValue): boolean {
  if (value === null || value === undefined || value === false) {
    return false;
  }
  if (typeof value === "number") {
    return value !== 0 && !Number.isNaN(value);
  }
  if (typeof value === "string") {
    return value.length > 0;
  }
  return true;
}

/** Converts a value to a number using JavaScript rules the subset supports. */
export function toNumber(value: ScriptValue): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (value === null) {
    return 0;
  }
  if (value === undefined) {
    return Number.NaN;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? 0 : Number(trimmed);
  }
  return Number.NaN;
}

/**
 * Renders any sandbox value for coercion and logging. Objects and arrays use a
 * JSON-like shape with cycle markers; functions and intents name their kind.
 */
function describeValue(value: ScriptValue, seen: Set<object>): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "undefined";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof ScriptFunction || value instanceof ScriptNative) {
    return value.toString();
  }
  if (value instanceof ScriptIntent) {
    return value.toString();
  }
  if (value instanceof ScriptObject) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const parts: string[] = [];
    for (const [key, entry] of value.props) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      parts.push(`${JSON.stringify(key)}:${describeValue(entry, seen)}`);
    }
    seen.delete(value);
    return `{${parts.join(",")}}`;
  }
  if (value instanceof ScriptArray) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const items = value.items.map((item) => describeValue(item, seen));
    seen.delete(value);
    return `[${items.join(",")}]`;
  }
  if (value instanceof ScriptMap) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const entries = value.entries.map(
      ([key, entry]) => `${describeValue(key, seen)}: ${describeValue(entry, seen)}`
    );
    seen.delete(value);
    return `Map(${value.entries.length}) {${entries.join(", ")}}`;
  }
  if (value instanceof ScriptSet) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const items = value.values.map((entry) => describeValue(entry, seen));
    seen.delete(value);
    return `Set(${value.values.length}) {${items.join(", ")}}`;
  }
  return String(value);
}

/** Converts a value to a string using JavaScript rules the subset supports. */
export function toStringValue(value: ScriptValue): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "undefined";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return value.toString();
}

/** Strict equality with reference identity for composites. */
export function strictEquals(a: ScriptValue, b: ScriptValue): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return a === b;
  }
  return a === b;
}

/** Loose equality used by `==`, kept intentionally narrow and deterministic. */
export function looseEquals(a: ScriptValue, b: ScriptValue): boolean {
  if (strictEquals(a, b)) {
    return true;
  }
  if (a === null || a === undefined) {
    return b === null || b === undefined;
  }
  if (b === null || b === undefined) {
    return false;
  }
  const aPrimitive = typeof a === "object" ? false : true;
  const bPrimitive = typeof b === "object" ? false : true;
  if (!aPrimitive || !bPrimitive) {
    return false;
  }
  return toNumber(a) === toNumber(b);
}

/** Recursively freezes wrapper values so host snapshots cannot be mutated. */
export function freezeValue(value: ScriptValue): ScriptValue {
  if (value instanceof ScriptObject) {
    if (value.frozen) {
      return value;
    }
    value.frozen = true;
    for (const entry of value.props.values()) {
      freezeValue(entry);
    }
  } else if (value instanceof ScriptArray) {
    if (value.frozen) {
      return value;
    }
    value.frozen = true;
    for (const item of value.items) {
      freezeValue(item);
    }
  } else if (value instanceof ScriptMap) {
    for (const [key, entry] of value.entries) {
      freezeValue(key);
      freezeValue(entry);
    }
  } else if (value instanceof ScriptSet) {
    for (const entry of value.values) {
      freezeValue(entry);
    }
  }
  return value;
}

/** Builds a frozen object from a property list; used for context and scan hits. */
export function frozenObject(
  entries: ReadonlyArray<readonly [string, ScriptValue]>
): ScriptObject {
  const object = new ScriptObject();
  for (const [key, value] of entries) {
    object.props.set(key, value);
  }
  freezeValue(object);
  return object;
}

/** Creates a plain user object whose prototype is the interpreter's null object. */
export function makeObject(): ScriptObject {
  return new ScriptObject();
}
