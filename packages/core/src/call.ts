import { encode } from "./content.ts";
import type { IPathTarget } from "./host.ts";
import type { IWritableStream } from "./streams.ts";
import {
  assertName,
  assertObject,
  assertOneOf,
  describe,
  hasMethods,
  readArgs,
  readOnlyKey,
} from "./validation.ts";
import type {
  IProcessOptions,
  ProcessConfiguration,
  ProcessFormat,
  ProcessStreamFormat,
} from "./types.ts";

/** Where an output goes, when the options say it. */
export type OutputTarget = IPathTarget | { readonly stream: IWritableStream };

/** What the input comes from, when the options say it. */
export type InputSource =
  | { readonly path: string }
  | { readonly stream: AsyncIterable<unknown> & { readonly dispose?: () => Promise<void> } };

/** A call of `run` or `streamRun`, checked. */
export interface ICall<TFormat> {
  readonly program: string;
  readonly args: readonly string[];
  readonly input: InputSource | undefined;
  readonly output: OutputTarget | undefined;
  readonly errorOutput: OutputTarget | undefined;
  readonly currentDirectory: string | undefined;
  readonly environmentVariables: Readonly<Record<string, string>> | undefined;
  readonly signal: AbortSignal | undefined;
  readonly as: TFormat;
}

const WHEN_EXISTS = ["append", "replace", "throw"] as const;

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

function readInput(input: unknown): InputSource | undefined {
  if (input === undefined) return undefined;
  const form = readOnlyKey("The option input", input, ["content", "path", "stream"]);
  const { [form]: value } = input as Record<typeof form, unknown>;
  if (form === "content") return { stream: once(encode("The input's content", value)) };
  if (form === "path") {
    assertName("The input's path", value);
    return { path: value };
  }
  if (!hasMethods(value, Symbol.asyncIterator)) {
    throw new TypeError("The input's stream must be an AsyncIterable, e.g. file.streamRead(path)");
  }
  return { stream: value as AsyncIterable<unknown> };
}

function readPathOutput(name: string, { path, whenExists }: Record<string, unknown>): IPathTarget {
  assertName(`The ${name}'s path`, path);
  const behavior = whenExists ?? "append";
  assertOneOf(`The ${name}'s whenExists`, behavior, WHEN_EXISTS);
  return { path, whenExists: behavior };
}

function readStreamOutput(name: string, output: Record<string, unknown>): OutputTarget {
  const { stream, whenExists } = output;
  if (whenExists !== undefined) {
    throw new TypeError(`The ${name}'s whenExists is for a path, not for a stream`);
  }
  if (!hasMethods(stream, "write", "dispose")) {
    throw new TypeError(
      `The ${name}'s stream must have write() and dispose(), e.g. file.streamWrite(path)`,
    );
  }
  return { stream: stream as IWritableStream };
}

function readOutput(name: string, output: unknown): OutputTarget | undefined {
  if (output === undefined) return undefined;
  const form = readOnlyKey(`The option ${name}`, output, ["path", "stream"]);
  const read = form === "path" ? readPathOutput : readStreamOutput;
  return read(name, output as Record<string, unknown>);
}

/** What makes two outputs have the same destination: the same path, or the same stream. */
const destinationOf = (target: OutputTarget): unknown =>
  "stream" in target ? target.stream : target.path;

const whenExistsOf = (target: OutputTarget): unknown => (target as Partial<IPathTarget>).whenExists;

/** `errorOutput`, which is `output` itself if both have the same destination. */
function mergeTargets(
  output: OutputTarget | undefined,
  errorOutput: OutputTarget | undefined,
): OutputTarget | undefined {
  if (output === undefined || errorOutput === undefined) return errorOutput;
  if (destinationOf(output) !== destinationOf(errorOutput)) return errorOutput;
  if (whenExistsOf(output) !== whenExistsOf(errorOutput)) {
    throw new TypeError(
      `The outputs to the same path ${describe(destinationOf(output))} must have the same whenExists`,
    );
  }
  return output;
}

function readVariables(variables: unknown): Readonly<Record<string, string>> | undefined {
  if (variables === undefined) return undefined;
  assertObject("The option environmentVariables", variables);
  for (const [name, value] of Object.entries(variables)) {
    if (typeof value !== "string") {
      throw new TypeError(
        `The environment variable ${name} must be a string, not ${describe(value)}`,
      );
    }
  }
  return { ...(variables as Record<string, string>) };
}

function readSignal(signal: unknown): AbortSignal | undefined {
  // Not instanceof: test environments such as jsdom bring their own AbortSignal.
  if (signal !== undefined && !hasMethods(signal, "throwIfAborted")) {
    throw new TypeError(`The option signal must be an AbortSignal, not ${describe(signal)}`);
  }
  return signal as AbortSignal | undefined;
}

/** Where a program runs, and its variables, checked and copied. */
type CheckedConfiguration = Pick<ICall<unknown>, "currentDirectory" | "environmentVariables">;

function readConfiguration(options: ProcessConfiguration): CheckedConfiguration {
  const { currentDirectory, environmentVariables } = options;
  if (currentDirectory !== undefined) assertName("The option currentDirectory", currentDirectory);
  return { currentDirectory, environmentVariables: readVariables(environmentVariables) };
}

/** One program and its arguments, checked and copied. */
export interface ICommand {
  readonly program: string;
  readonly args: readonly string[];
  readonly configuration: CheckedConfiguration;
}

/**
 * Checks what `createProcessProvider` was given.
 * @throws {TypeError} If any of it is invalid.
 */
export function readCommand(
  program: unknown,
  args: unknown = [],
  configuration: unknown = {},
): ICommand {
  assertName("The program", program);
  assertObject("The configuration", configuration);
  return {
    program,
    args: readArgs("The arguments", args),
    configuration: readConfiguration(configuration as ProcessConfiguration),
  };
}

const GIVEN_ONCE = ["currentDirectory", "environmentVariables"] as const;

/**
 * Checks that the options of a call don't change the command.
 * @throws {TypeError} If they do.
 */
export function readCallOptions(options: unknown = {}): object {
  assertObject("The options", options);
  if (Array.isArray(options)) {
    throw new TypeError("The arguments are given to createProcessProvider(), not to each call");
  }
  const changed = GIVEN_ONCE.find((key) => key in options);
  if (changed !== undefined) {
    throw new TypeError(`The ${changed} is given to createProcessProvider(), not to each call`);
  }
  return options;
}

/**
 * Checks what `run` or `streamRun` was given.
 * @throws {TypeError} If any of it is invalid.
 */
export function readCall<TFormat extends ProcessFormat | ProcessStreamFormat>(
  program: unknown,
  args: unknown,
  options: unknown,
  formats: readonly TFormat[],
): ICall<TFormat> {
  assertName("The program", program);
  assertObject("The options", options);
  const { as = "text", ...others } = options as IProcessOptions & { as?: unknown };
  assertOneOf("The option as", as, formats);
  const output = readOutput("output", others.output);
  return {
    program,
    args: readArgs("The arguments", args),
    input: readInput(others.input),
    output,
    errorOutput: mergeTargets(output, readOutput("errorOutput", others.errorOutput)),
    ...readConfiguration(others),
    signal: readSignal(others.signal),
    as,
  };
}
