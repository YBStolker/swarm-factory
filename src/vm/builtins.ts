import {
  ScriptArray,
  ScriptFunction,
  ScriptIntent,
  ScriptMap,
  ScriptNative,
  ScriptObject,
  ScriptSet,
  strictEquals,
  toNumber,
  toStringValue,
  truthy,
  typeName,
  type NativeCaller,
  type ScriptValue,
} from "./value";
import {
  ARRAY_LIMIT,
  STRING_LIMIT,
  parseValue,
  stringifyValue,
} from "./serialize";

/** Method names that would expose the host realm through wrappers. */
const BLOCKED_KEYS = new Set(["constructor", "prototype", "__proto__"]);

/** Cached native methods, keyed by family and method name. */
const methodCache = new Map<string, ScriptNative>();

/** The property names that every object exposes as its type string. */
const GLOBALS = new Map<string, ScriptValue>();

/** Reads a property from any sandbox value without reaching host prototypes. */
export function readProperty(
  interpreter: NativeCaller,
  target: ScriptValue,
  key: string,
  optional: boolean
): ScriptValue {
  if (target === null || target === undefined) {
    if (optional) {
      return undefined;
    }
    return interpreter.halt(`Cannot read \`${key}\` of ${target === null ? "null" : "undefined"}`);
  }
  if (BLOCKED_KEYS.has(key)) {
    return undefined;
  }
  if (target instanceof ScriptObject) {
    return target.get(key);
  }
  if (target instanceof ScriptArray) {
    if (key === "length") {
      return target.length;
    }
    const index = arrayIndex(key);
    if (index !== null) {
      return target.items[index];
    }
    return method("array", key);
  }
  if (typeof target === "string") {
    if (key === "length") {
      return target.length;
    }
    const index = arrayIndex(key);
    if (index !== null) {
      return target[index];
    }
    return method("string", key);
  }
  if (typeof target === "number") {
    return method("number", key);
  }
  if (typeof target === "boolean") {
    return method("boolean", key);
  }
  if (target instanceof ScriptMap) {
    if (key === "size") {
      return target.entries.length;
    }
    return method("map", key);
  }
  if (target instanceof ScriptSet) {
    if (key === "size") {
      return target.values.length;
    }
    return method("set", key);
  }
  if (target instanceof ScriptFunction || target instanceof ScriptNative || target instanceof ScriptIntent) {
    return undefined;
  }
  return undefined;
}

/** Writes a property, ignoring writes to frozen host snapshots. */
export function writeProperty(
  interpreter: NativeCaller,
  target: ScriptValue,
  key: string,
  value: ScriptValue
): void {
  if (target === null || target === undefined) {
    interpreter.halt(`Cannot set \`${key}\` on ${target === null ? "null" : "undefined"}`);
  }
  if (BLOCKED_KEYS.has(key)) {
    return;
  }
  if (target instanceof ScriptObject) {
    target.set(key, value);
    return;
  }
  if (target instanceof ScriptArray) {
    if (target.frozen) {
      return;
    }
    if (key === "length") {
      return;
    }
    const index = arrayIndex(key);
    if (index === null) {
      return;
    }
    if (index >= ARRAY_LIMIT) {
      interpreter.halt(`Array length exceeds ${ARRAY_LIMIT}`);
    }
    while (target.items.length <= index) {
      target.items.push(undefined);
    }
    target.items[index] = value;
    return;
  }
  // Primitives and opaque values are immutable by design.
}

/** Parses an array index without accepting `1.5` or `-1`. */
function arrayIndex(key: string): number | null {
  if (!/^(0|[1-9]\d*)$/.test(key)) {
    return null;
  }
  const value = Number(key);
  return Number.isSafeInteger(value) ? value : null;
}

/** Looks up or creates a cached native method for a value family. */
function method(family: string, name: string): ScriptValue {
  const impl = METHOD_IMPLS[family]?.[name];
  if (impl === undefined) {
    return undefined;
  }
  const cacheKey = `${family}.${name}`;
  let native = methodCache.get(cacheKey);
  if (native === undefined) {
    native = new ScriptNative(name, impl);
    methodCache.set(cacheKey, native);
  }
  return native;
}

/** A table of method implementations keyed by receiver family and name. */
const METHOD_IMPLS: Record<
  string,
  Record<string, (interpreter: NativeCaller, args: readonly ScriptValue[], thisValue: ScriptValue) => ScriptValue>
> = {
  // Array methods mirror JavaScript semantics but enforce the sandbox array cap
  // whenever an operation can grow the buffer.
  array: {
    push: (interpreter, args, self) => {
      const array = self as ScriptArray;
      if (!ensureArrayWritable(array)) {
        return array.items.length;
      }
      for (const value of args) {
        if (array.items.length >= ARRAY_LIMIT) {
          interpreter.halt(`Array length exceeds ${ARRAY_LIMIT}`);
        }
        array.items.push(value);
      }
      return array.items.length;
    },
    pop: (_interpreter, _args, self) => {
      const array = self as ScriptArray;
      return ensureArrayWritable(array) ? array.items.pop() : undefined;
    },
    shift: (_interpreter, _args, self) => {
      const array = self as ScriptArray;
      return ensureArrayWritable(array) ? array.items.shift() : undefined;
    },
    unshift: (interpreter, args, self) => {
      const array = self as ScriptArray;
      if (!ensureArrayWritable(array)) {
        return array.items.length;
      }
      if (array.items.length + args.length > ARRAY_LIMIT) {
        interpreter.halt(`Array length exceeds ${ARRAY_LIMIT}`);
      }
      array.items.unshift(...args);
      return array.items.length;
    },
    slice: (interpreter, args, self) => {
      const array = self as ScriptArray;
      const start = normalizeIndex(interpreter.number(args[0] ?? 0, "slice"), array.items.length);
      const end = args[1] === undefined ? array.items.length : normalizeIndex(interpreter.number(args[1], "slice"), array.items.length);
      return new ScriptArray(array.items.slice(start, end));
    },
    join: (interpreter, args, self) => {
      const separator = args[0] === undefined ? "," : interpreter.string(args[0], "join");
      return (self as ScriptArray).items
        .map((value) => (value === null || value === undefined ? "" : toStringValue(value)))
        .join(separator);
    },
    indexOf: (interpreter, args, self) => {
      const target = args[0];
      const start = args[1] === undefined ? 0 : Math.max(0, Math.trunc(interpreter.number(args[1], "indexOf")));
      return (self as ScriptArray).items.findIndex((value, index) => index >= start && strictEquals(value, target));
    },
    includes: (_interpreter, args, self) => {
      const target = args[0];
      return (self as ScriptArray).items.some((value) => strictEquals(value, target));
    },
    reverse: (_interpreter, _args, self) => {
      const array = self as ScriptArray;
      if (ensureArrayWritable(array)) {
        array.items.reverse();
      }
      return array;
    },
    concat: (interpreter, args, self) => {
      const result = new ScriptArray((self as ScriptArray).items);
      for (const value of args) {
        if (value instanceof ScriptArray) {
          result.items.push(...value.items);
        } else {
          result.items.push(value);
        }
      }
      if (result.items.length > ARRAY_LIMIT) {
        interpreter.halt(`Array length exceeds ${ARRAY_LIMIT}`);
      }
      return result;
    },
    filter: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "filter");
      const result = new ScriptArray();
      (self as ScriptArray).items.forEach((value, index) => {
        if (truthy(interpreter.callFunction(callback, [value, index, self], self))) {
          result.items.push(value);
        }
      });
      return result;
    },
    map: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "map");
      const result = new ScriptArray();
      (self as ScriptArray).items.forEach((value, index) => {
        result.items.push(interpreter.callFunction(callback, [value, index, self], self));
      });
      if (result.items.length > ARRAY_LIMIT) {
        interpreter.halt(`Array length exceeds ${ARRAY_LIMIT}`);
      }
      return result;
    },
    forEach: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "forEach");
      (self as ScriptArray).items.forEach((value, index) => {
        interpreter.callFunction(callback, [value, index, self], self);
      });
      return undefined;
    },
    find: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "find");
      const items = (self as ScriptArray).items;
      for (let index = 0; index < items.length; index += 1) {
        if (truthy(interpreter.callFunction(callback, [items[index], index, self], self))) {
          return items[index];
        }
      }
      return undefined;
    },
    findIndex: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "findIndex");
      const items = (self as ScriptArray).items;
      for (let index = 0; index < items.length; index += 1) {
        if (truthy(interpreter.callFunction(callback, [items[index], index, self], self))) {
          return index;
        }
      }
      return -1;
    },
    some: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "some");
      return (self as ScriptArray).items.some((value, index) =>
        truthy(interpreter.callFunction(callback, [value, index, self], self))
      );
    },
    every: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "every");
      return (self as ScriptArray).items.every((value, index) =>
        truthy(interpreter.callFunction(callback, [value, index, self], self))
      );
    },
    // Left-to-right reduce with the callback receiving the live sandbox array,
    // matching JavaScript's observable order.
    reduce: (interpreter, args, self) => {
      const callback = requireFunction(interpreter, args[0], "reduce");
      const items = (self as ScriptArray).items;
      let index = 0;
      let accumulator: ScriptValue;
      if (args.length >= 2) {
        accumulator = args[1];
      } else {
        if (items.length === 0) {
          interpreter.halt("reduce of empty array with no initial value");
        }
        accumulator = items[0];
        index = 1;
      }
      for (; index < items.length; index += 1) {
        accumulator = interpreter.callFunction(
          callback,
          [accumulator, items[index], index, self],
          self
        );
      }
      return accumulator;
    },
    // Stable sort keeps deterministic order even when the comparator reports
    // equality, which matters for reproducible factory runs.
    sort: (interpreter, args, self) => {
      const array = self as ScriptArray;
      if (!ensureArrayWritable(array)) {
        return array;
      }
      const callback =
        args[0] === undefined ? null : requireFunction(interpreter, args[0], "sort");
      stableSort(array.items, (a, b) => {
        if (callback === null) {
          return toStringValue(a) < toStringValue(b) ? -1 : toStringValue(a) > toStringValue(b) ? 1 : 0;
        }
        const result = interpreter.number(
          interpreter.callFunction(callback, [a, b], self),
          "sort comparator"
        );
        return Number.isNaN(result) ? 0 : result;
      });
      return array;
    },
  },
  // String methods take and return primitive script strings; indexes are
  // normalised against UTF-16 length so results match JavaScript.
  string: {
    includes: (interpreter, args, self) => (self as string).includes(interpreter.string(args[0], "includes")),
    startsWith: (interpreter, args, self) => (self as string).startsWith(interpreter.string(args[0], "startsWith")),
    endsWith: (interpreter, args, self) => (self as string).endsWith(interpreter.string(args[0], "endsWith")),
    indexOf: (interpreter, args, self) => (self as string).indexOf(interpreter.string(args[0], "indexOf")),
    slice: (interpreter, args, self) => {
      const text = self as string;
      const start = normalizeIndex(interpreter.number(args[0] ?? 0, "slice"), text.length);
      const end = args[1] === undefined ? text.length : normalizeIndex(interpreter.number(args[1], "slice"), text.length);
      return checkedString(interpreter, text.slice(start, end));
    },
    substring: (interpreter, args, self) => {
      const text = self as string;
      const start = clamp(interpreter.number(args[0] ?? 0, "substring"), 0, text.length);
      const end = args[1] === undefined ? text.length : clamp(interpreter.number(args[1], "substring"), 0, text.length);
      return checkedString(interpreter, text.substring(start, end));
    },
    split: (interpreter, args, self) => {
      const text = self as string;
      const parts =
        args[0] === undefined
          ? [text]
          : text.split(interpreter.string(args[0], "split"));
      if (parts.length > ARRAY_LIMIT) {
        interpreter.halt(`Array length exceeds ${ARRAY_LIMIT}`);
      }
      return new ScriptArray(parts);
    },
    trim: (_interpreter, _args, self) => (self as string).trim(),
    toUpperCase: (_interpreter, _args, self) => (self as string).toUpperCase(),
    toLowerCase: (_interpreter, _args, self) => (self as string).toLowerCase(),
    charAt: (interpreter, args, self) => (self as string).charAt(interpreter.number(args[0] ?? 0, "charAt")),
    repeat: (interpreter, args, self) => {
      const count = Math.trunc(interpreter.number(args[0] ?? 0, "repeat"));
      if (count < 0 || count > 1000) {
        interpreter.halt("repeat count is out of range");
      }
      return checkedString(interpreter, (self as string).repeat(count));
    },
    replace: (interpreter, args, self) => {
      const search = interpreter.string(args[0], "replace");
      const replacement = interpreter.string(args[1], "replace");
      return checkedString(interpreter, (self as string).replace(search, replacement));
    },
  },
  // Number methods are deterministic formatting helpers; no host Math.random
  // or locale-dependent formatting is exposed.
  number: {
    toString: (
      interpreter: NativeCaller,
      args: readonly ScriptValue[],
      self: ScriptValue
    ) => {
      const radix = args[0] === undefined ? 10 : interpreter.number(args[0], "toString");
      if (radix < 2 || radix > 36) {
        interpreter.halt("toString radix must be between 2 and 36");
      }
      return (self as number).toString(radix);
    },
    toFixed: (
      interpreter: NativeCaller,
      args: readonly ScriptValue[],
      self: ScriptValue
    ) => {
      const digits = args[0] === undefined ? 0 : interpreter.number(args[0], "toFixed");
      return (self as number).toFixed(digits);
    },
  },
  // Boolean has a single primitive conversion method.
  boolean: {
    toString: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) =>
      String(self),
  },
  // Map methods preserve insertion order and cap entry count alongside arrays.
  map: {
    get: (_interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) => {
      const map = self as ScriptMap;
      const key = args[0];
      const entry = map.entries.find(([candidate]) => strictEquals(candidate, key));
      return entry === undefined ? undefined : entry[1];
    },
    set: (_interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) => {
      const map = self as ScriptMap;
      const key = args[0];
      const value = args[1];
      const entry = map.entries.find(([candidate]) => strictEquals(candidate, key));
      if (entry === undefined) {
        map.entries.push([key, value]);
      } else {
        entry[1] = value;
      }
      return map;
    },
    has: (_interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) =>
      (self as ScriptMap).entries.some(([candidate]) => strictEquals(candidate, args[0])),
    delete: (_interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) => {
      const map = self as ScriptMap;
      const index = map.entries.findIndex(([candidate]) => strictEquals(candidate, args[0]));
      if (index < 0) {
        return false;
      }
      map.entries.splice(index, 1);
      return true;
    },
    clear: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) => {
      (self as ScriptMap).entries.length = 0;
      return undefined;
    },
    keys: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) =>
      new ScriptArray((self as ScriptMap).entries.map(([key]) => key)),
    values: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) =>
      new ScriptArray((self as ScriptMap).entries.map(([, value]) => value)),
    entries: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) =>
      new ScriptArray((self as ScriptMap).entries.map(([key, value]) => new ScriptArray([key, value]))),
  },
  // Set methods use the same strict-equality semantics as array membership.
  set: {
    add: (interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) => {
      const set = self as ScriptSet;
      const value = args[0];
      if (!set.values.some((candidate) => strictEquals(candidate, value))) {
        if (set.values.length >= ARRAY_LIMIT) {
          interpreter.halt(`Set size exceeds ${ARRAY_LIMIT}`);
        }
        set.values.push(value);
      }
      return set;
    },
    has: (_interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) =>
      (self as ScriptSet).values.some((candidate) => strictEquals(candidate, args[0])),
    delete: (_interpreter: NativeCaller, args: readonly ScriptValue[], self: ScriptValue) => {
      const set = self as ScriptSet;
      const index = set.values.findIndex((candidate) => strictEquals(candidate, args[0]));
      if (index < 0) {
        return false;
      }
      set.values.splice(index, 1);
      return true;
    },
    clear: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) => {
      (self as ScriptSet).values.length = 0;
      return undefined;
    },
    values: (_interpreter: NativeCaller, _args: readonly ScriptValue[], self: ScriptValue) =>
      new ScriptArray((self as ScriptSet).values),
  },
};

/** Reports whether an array may be mutated in place; scan results are frozen. */
function ensureArrayWritable(array: ScriptArray): boolean {
  return !array.frozen;
}

/** Converts a possibly negative slice index into a legal array offset. */
function normalizeIndex(value: number, length: number): number {
  const index = Math.trunc(value);
  return index < 0 ? Math.max(0, length + index) : Math.min(length, index);
}

/** Clamps a string offset into range. */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Enforces the string length budget after an operation that can grow a string. */
function checkedString(interpreter: NativeCaller, value: string): string {
  if (value.length > STRING_LIMIT) {
    interpreter.halt(`String length exceeds ${STRING_LIMIT} characters`);
  }
  return value;
}

/** Requires a value to be a player function with a friendly failure. */
function requireFunction(
  interpreter: NativeCaller,
  value: ScriptValue,
  method: string
): ScriptFunction {
  if (!(value instanceof ScriptFunction)) {
    interpreter.halt(`${method} expects a function, got ${typeName(value)}`);
  }
  return value;
}

/** In-place stable sort used by array.sort so ordering is deterministic. */
function stableSort<T>(items: T[], compare: (a: T, b: T) => number): void {
  for (let i = 1; i < items.length; i += 1) {
    const value = items[i];
    let j = i - 1;
    while (j >= 0 && compare(items[j], value) > 0) {
      items[j + 1] = items[j];
      j -= 1;
    }
    items[j + 1] = value;
  }
}

/** Builds the global facades once; they contain no route back to host objects. */
function buildGlobals(): void {
  if (GLOBALS.size > 0) {
    return;
  }
  const math = new ScriptObject();
  for (const name of ["floor", "ceil", "round", "abs", "min", "max", "sqrt", "pow", "sign", "trunc"] as const) {
    math.props.set(name, new ScriptNative(name, mathImplementation(name)));
  }
  math.props.set("PI", Math.PI);
  math.props.set("E", Math.E);
  math.frozen = true;
  GLOBALS.set("Math", math);

  const json = new ScriptObject();
  json.props.set("parse", new ScriptNative("parse", (interpreter, args) => {
    const text = interpreter.string(args[0], "JSON.parse");
    try {
      return parseValue(text);
    } catch {
      interpreter.halt("JSON.parse received invalid JSON");
    }
  }));
  json.props.set("stringify", new ScriptNative("stringify", (interpreter, args) => {
    try {
      return stringifyValue(args[0]);
    } catch (error) {
      interpreter.halt(error instanceof Error ? error.message : "JSON.stringify failed");
    }
  }));
  json.frozen = true;
  GLOBALS.set("JSON", json);

  const object = new ScriptObject();
  object.props.set("keys", new ScriptNative("keys", (interpreter, args) => {
    const value = args[0];
    if (!(value instanceof ScriptObject)) {
      interpreter.halt("Object.keys expects an object");
    }
    return new ScriptArray([...(value as ScriptObject).props.keys()]);
  }));
  object.props.set("values", new ScriptNative("values", (interpreter, args) => {
    const value = args[0];
    if (!(value instanceof ScriptObject)) {
      interpreter.halt("Object.values expects an object");
    }
    return new ScriptArray([...(value as ScriptObject).props.values()]);
  }));
  object.props.set("entries", new ScriptNative("entries", (interpreter, args) => {
    const value = args[0];
    if (!(value instanceof ScriptObject)) {
      interpreter.halt("Object.entries expects an object");
    }
    return new ScriptArray(
      [...(value as ScriptObject).props.entries()].map(([key, entry]) => new ScriptArray([key, entry]))
    );
  }));
  object.props.set("create", new ScriptNative("create", () => new ScriptObject()));
  object.frozen = true;
  GLOBALS.set("Object", object);

  const array = new ScriptObject();
  array.props.set("isArray", new ScriptNative("isArray", (_interpreter, args) =>
    args[0] instanceof ScriptArray
  ));
  array.props.set("from", new ScriptNative("from", (interpreter, args) => {
    const value = args[0];
    if (value instanceof ScriptArray) {
      return new ScriptArray(value.items);
    }
    if (typeof value === "string") {
      return new ScriptArray([...value]);
    }
    interpreter.halt("Array.from expects an array or string");
  }));
  array.frozen = true;
  GLOBALS.set("Array", array);

  const number = new ScriptObject();
  number.props.set("isInteger", new ScriptNative("isInteger", (_interpreter, args) => {
    const value = args[0];
    return typeof value === "number" && Number.isInteger(value);
  }));
  number.props.set("isNaN", new ScriptNative("isNaN", (_interpreter, args) => {
    const value = args[0];
    return typeof value === "number" && Number.isNaN(value);
  }));
  number.props.set("parseInt", new ScriptNative("parseInt", (interpreter, args) => {
    const text = interpreter.string(args[0], "Number.parseInt");
    const radix = args[1] === undefined ? undefined : interpreter.number(args[1], "Number.parseInt");
    return Number.parseInt(text, radix);
  }));
  number.props.set("parseFloat", new ScriptNative("parseFloat", (interpreter, args) =>
    Number.parseFloat(interpreter.string(args[0], "Number.parseFloat"))
  ));
  number.frozen = true;
  GLOBALS.set("Number", number);

  const string = new ScriptObject();
  string.props.set("fromCharCode", new ScriptNative("fromCharCode", (interpreter, args) =>
    String.fromCharCode(...args.map((value) => interpreter.number(value, "String.fromCharCode")))
  ));
  string.frozen = true;
  GLOBALS.set("String", string);

  GLOBALS.set("Boolean", new ScriptNative("Boolean", (_interpreter, args) => truthy(args[0])));
  GLOBALS.set("NumberFn", new ScriptNative("Number", (_interpreter, args) =>
    args.length === 0 ? 0 : toNumber(args[0])
  ));
  GLOBALS.set("StringFn", new ScriptNative("String", (_interpreter, args) =>
    args.length === 0 ? "" : toStringValue(args[0])
  ));
  GLOBALS.set("NaN", Number.NaN);
  GLOBALS.set("Infinity", Number.POSITIVE_INFINITY);
}

/** Implements the deterministic Math facade, with no random or trig. */
function mathImplementation(name: string) {
  return (interpreter: NativeCaller, args: readonly ScriptValue[]): ScriptValue => {
    const numbers = args.map((value) => interpreter.number(value, `Math.${name}`));
    switch (name) {
      case "floor":
        return Math.floor(numbers[0]);
      case "ceil":
        return Math.ceil(numbers[0]);
      case "round":
        return Math.round(numbers[0]);
      case "abs":
        return Math.abs(numbers[0]);
      case "min":
        return Math.min(...numbers);
      case "max":
        return Math.max(...numbers);
      case "sqrt":
        return Math.sqrt(numbers[0]);
      case "pow":
        return Math.pow(numbers[0], numbers[1]);
      case "sign":
        return Math.sign(numbers[0]);
      case "trunc":
        return Math.trunc(numbers[0]);
      default:
        return interpreter.halt(`Math.${name} is not available`);
    }
  };
}

/** Reads a global identifier or returns undefined when the name is not exposed. */
export function readGlobal(name: string): ScriptValue {
  buildGlobals();
  if (name === "undefined") {
    return undefined;
  }
  if (name === "Number") {
    return GLOBALS.get("NumberFn");
  }
  if (name === "String") {
    return GLOBALS.get("StringFn");
  }
  return GLOBALS.get(name);
}

/** True when the name is one of the interpreter's global facades. */
export function isGlobal(name: string): boolean {
  buildGlobals();
  return name === "undefined" || name === "Number" || name === "String" || GLOBALS.has(name);
}

