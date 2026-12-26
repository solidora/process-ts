import type { HandleableSignal } from "./current-types.ts";
import type { ProcessFormat, ProcessSignal, ProcessStreamFormat } from "./types.ts";

/** Every format of a whole content. */
export const FORMATS: readonly ProcessFormat[] = Object.freeze(["text", "bytes"]);

/** Every format of a content given piece by piece. */
export const STREAM_FORMATS: readonly ProcessStreamFormat[] = Object.freeze([
  "text",
  "bytes",
  "lines",
]);

/** Every signal that a program can handle. */
export const HANDLEABLE_SIGNALS: readonly HandleableSignal[] = Object.freeze([
  "SIGTERM",
  "SIGINT",
  "SIGHUP",
  "SIGUSR1",
  "SIGUSR2",
]);

/** Every signal that can be sent. */
export const SIGNALS: readonly ProcessSignal[] = Object.freeze([
  "SIGTERM",
  "SIGKILL",
  "SIGINT",
  "SIGHUP",
  "SIGUSR1",
  "SIGUSR2",
]);

export const describe = (value: unknown): string =>
  typeof value === "string" ? JSON.stringify(value) : String(value);

const list = (values: readonly string[]): string => {
  const quoted = values.map((value) => `"${value}"`);
  return `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
};

/** @throws {TypeError} If `value` is not a string the system takes, or is empty. */
export function assertName(what: string, value: unknown): asserts value is string {
  if (typeof value !== "string" || value === "" || value.includes("\0")) {
    throw new TypeError(`${what} must be a string that isn't empty, not ${describe(value)}`);
  }
}

/** @throws {TypeError} If `value` is not one of `allowed`. */
export function assertOneOf<T extends string>(
  what: string,
  value: unknown,
  allowed: readonly T[],
): asserts value is T {
  if (!allowed.includes(value as T)) {
    throw new TypeError(`${what} must be ${list(allowed)}, not ${describe(value)}`);
  }
}

/** @throws {TypeError} If `value` is not an object. */
export function assertObject(what: string, value: unknown): asserts value is object {
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`${what} must be an object, not ${describe(value)}`);
  }
}

/** @throws {TypeError} If `value` is not a whole number, 0 or more. */
export function assertExitCode(what: string, value: unknown): asserts value is number {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new TypeError(`${what} must be a whole number, not ${describe(value)}`);
  }
}

/**
 * The option `as`, `"text"` by default.
 * @throws {TypeError} If `options` is not an object, or its `as` is not one of `formats`.
 */
export function readFormat<TFormat extends ProcessStreamFormat>(
  options: unknown,
  formats: readonly (TFormat | "text")[],
): TFormat | "text" {
  if (options === undefined) return "text";
  assertObject("The options", options);
  const { as = "text" } = options as { readonly as?: unknown };
  assertOneOf("The option as", as, formats);
  return as;
}

/** Whether `value` has the methods `names`. */
export const hasMethods = (value: unknown, ...names: PropertyKey[]): boolean =>
  names.every((name) => {
    const holder = value as Partial<Record<PropertyKey, unknown>> | null | undefined;
    return typeof holder?.[name] === "function";
  });

/**
 * The only one of `keys` that `value` has.
 * @throws {TypeError} If `value` is not an object, or has none or several of them.
 */
export function readOnlyKey<T extends string>(
  what: string,
  value: unknown,
  keys: readonly [T, ...T[]],
): T {
  const forms = `one of ${keys.map((key) => `{ ${key} }`).join(", ")}`;
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`${what} must be ${forms}, not ${describe(value)}`);
  }
  const given = keys.filter((key) => (value as Partial<Record<T, unknown>>)[key] !== undefined);
  if (given.length !== 1) {
    const found = given.length === 0 ? "none" : given.join(" and ");
    throw new TypeError(`${what} must be exactly ${forms}, not ${found}`);
  }
  return given[0];
}

/** A copy of `args`, the arguments of a program. */
export function readArgs(what: string, args: unknown): readonly string[] {
  if (!Array.isArray(args)) throw new TypeError(`${what} must be an array of strings`);
  for (const arg of args as unknown[]) {
    if (typeof arg !== "string" || arg.includes("\0")) {
      throw new TypeError(`${what} must be strings, not ${describe(arg)}`);
    }
  }
  return Object.freeze([...(args as string[])]);
}

/**
 * Runs the function given to `method` on `options`, which it must return.
 * @throws {TypeError} If `configure` is not a function, or `accepts` refuses what it returns.
 */
export function configureWith(
  method: string,
  configure: unknown,
  options: object,
  example: string,
  accepts: () => boolean = () => true,
): void {
  if (typeof configure !== "function") {
    throw new TypeError(`${method}() takes a function, e.g. ${example}`);
  }
  if (configure(options) !== options || !accepts()) {
    throw new TypeError(
      `${method}() needs its function to declare something and return the result, e.g. ${example}`,
    );
  }
}
