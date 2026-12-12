import {
  ScriptArray,
  ScriptFunction,
  ScriptIntent,
  ScriptMap,
  ScriptNative,
  ScriptObject,
  ScriptSet,
  toStringValue,
  type ScriptValue,
} from "./value";

/** Maximum serialized size of ctx.memory or of all top-level bindings. */
export const MEMORY_LIMIT = 1024;
/** Maximum length of any single script string. */
export const STRING_LIMIT = 64 * 1024;
/** Maximum number of elements in any script array. */
export const ARRAY_LIMIT = 10_000;

/** Converts a sandbox value into JSON-safe data, rejecting cycles and host objects. */
export function toPlain(value: ScriptValue, seen = new Set<object>()): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof ScriptObject) {
    if (seen.has(value)) {
      throw new Error("Cannot serialize a circular object");
    }
    seen.add(value);
    const record: Record<string, unknown> = {};
    for (const [key, entry] of value.props) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      record[key] = toPlain(entry, seen);
    }
    seen.delete(value);
    return record;
  }
  if (value instanceof ScriptArray) {
    if (seen.has(value)) {
      throw new Error("Cannot serialize a circular array");
    }
    seen.add(value);
    const list = value.items.map((entry) => toPlain(entry, seen));
    seen.delete(value);
    return list;
  }
  if (value instanceof ScriptMap) {
    if (seen.has(value)) {
      throw new Error("Cannot serialize a circular Map");
    }
    seen.add(value);
    const entries = value.entries.map(([key, entry]) => [
      toPlain(key, seen),
      toPlain(entry, seen),
    ]);
    seen.delete(value);
    return entries;
  }
  if (value instanceof ScriptSet) {
    if (seen.has(value)) {
      throw new Error("Cannot serialize a circular Set");
    }
    seen.add(value);
    const values = value.values.map((entry) => toPlain(entry, seen));
    seen.delete(value);
    return values;
  }
  throw new Error("Cannot serialize functions or intents");
}

/** Restores JSON data into null-prototype sandbox wrappers. */
export function fromPlain(value: unknown): ScriptValue {
  if (value === null || value === undefined) {
    return value as null | undefined;
  }
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return new ScriptArray(value.map((entry) => fromPlain(entry)));
  }
  if (typeof value === "object") {
    const object = new ScriptObject();
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      object.props.set(key, fromPlain(entry));
    }
    return object;
  }
  return null;
}

/** Measures the JSON footprint of a value, failing when it cannot be serialized. */
export function serializedSize(value: ScriptValue): number {
  return JSON.stringify(toPlain(value)).length;
}

/** JSON.stringify for sandbox values, including support for undefined. */
export function stringifyValue(value: ScriptValue): string {
  const plain = toPlain(value);
  return JSON.stringify(plain) ?? "null";
}

/**
 * Formats any sandbox value for ctx.log. Strings and primitives print directly;
 * composites print as indented JSON. Unprintable values never halt the script.
 */
export function formatLogValue(value: ScriptValue): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (
    value instanceof ScriptFunction ||
    value instanceof ScriptNative ||
    value instanceof ScriptIntent
  ) {
    return toStringValue(value);
  }
  try {
    const plain = toPlain(value);
    return JSON.stringify(plain, null, 2) ?? toStringValue(value);
  } catch {
    if (value instanceof ScriptObject) {
      return "[object Object]";
    }
    if (value instanceof ScriptArray) {
      return "[array]";
    }
    if (value instanceof ScriptMap) {
      return "[object Map]";
    }
    if (value instanceof ScriptSet) {
      return "[object Set]";
    }
    return "[unprintable]";
  }
}

/** JSON.parse into sandbox wrappers, never exposing host objects. */
export function parseValue(text: string): ScriptValue {
  return fromPlain(JSON.parse(text) as unknown);
}
