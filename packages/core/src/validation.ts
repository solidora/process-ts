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
 * Runs the function given to `method` on `options`, and returns what it returns.
 * @throws {TypeError} If `configure` is not a function, or `accepts` refuses what it returns.
 */
export function configureWith<T extends object>(
  method: string,
  configure: unknown,
  options: T,
  example: string,
  accepts: () => boolean = () => true,
): T {
  if (typeof configure !== "function") {
    throw new TypeError(`${method}() takes a function, e.g. ${example}`);
  }
  if (configure(options) !== options || !accepts()) {
    throw new TypeError(
      `${method}() needs its function to declare something and return the result, e.g. ${example}`,
    );
  }
  return options;
}
