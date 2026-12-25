import { readCall } from "./call.ts";
import { readAs } from "./content.ts";
import type { IProcessHost } from "./host.ts";
import { launch } from "./launch.ts";
import { OutputQueue } from "./output-queue.ts";
import { Collector } from "./sinks.ts";
import { disposable } from "./streams.ts";
import type {
  IProcessExit,
  IProcessProvider,
  IRunningProcess,
  ProcessFormat,
  ProcessSignal,
  ProcessStreamFormat,
} from "./types.ts";
import { assertOneOf } from "./validation.ts";

const FORMATS: readonly ProcessFormat[] = ["text", "bytes"];
const STREAM_FORMATS: readonly ProcessStreamFormat[] = ["text", "bytes", "lines"];

/** Every signal that can be sent. */
const SIGNALS: readonly ProcessSignal[] = Object.freeze([
  "SIGTERM",
  "SIGKILL",
  "SIGINT",
  "SIGHUP",
  "SIGUSR1",
  "SIGUSR2",
]);

/** The outputs of `T` that `call` doesn't send elsewhere. */
const unsentOf = <T>(
  call: { readonly output?: unknown; readonly errorOutput?: unknown },
  output: () => T,
  errorOutput: () => T,
): { readonly output?: T; readonly errorOutput?: T } => ({
  ...(call.output === undefined ? { output: output() } : undefined),
  ...(call.errorOutput === undefined ? { errorOutput: errorOutput() } : undefined),
});

async function run(
  host: IProcessHost,
  program: unknown,
  args: unknown,
  options: unknown,
): Promise<IProcessExit> {
  const call = readCall(program, args, options, FORMATS);
  const output = new Collector();
  const errorOutput = new Collector();
  const canSignal = call.signal !== undefined;
  const exit = await launch(host, call, { output, errorOutput }, canSignal).finished;
  const read = readAs[call.as];
  return Object.freeze({
    ...exit,
    ...unsentOf(
      call,
      () => read(output.bytes()),
      () => read(errorOutput.bytes()),
    ),
  });
}

function streamRun(
  host: IProcessHost,
  program: unknown,
  args: unknown,
  options: unknown,
): IRunningProcess {
  const call = readCall(program, args, options, STREAM_FORMATS);
  const output = new OutputQueue("The output");
  const errorOutput = new OutputQueue("The error output");
  const launched = launch(host, call, { output, errorOutput }, true);
  const { finished } = launched;
  const endOutputs = (stop: () => void): void => {
    output.end(stop);
    errorOutput.end(stop);
  };
  void finished.then(
    () => endOutputs(() => {}),
    (error: unknown) =>
      endOutputs(() => {
        throw error;
      }),
  );

  const waitForEnd = (): Promise<IProcessExit> => {
    output.removeLimit();
    errorOutput.removeLimit();
    return finished;
  };
  let disposing: Promise<void> | undefined;
  const dispose = async (): Promise<void> => {
    launched.terminate();
    await waitForEnd().catch(() => {});
    output.discardUnread();
    errorOutput.discardUnread();
  };

  return Object.freeze({
    ...unsentOf(
      call,
      () => output.toStream(call.as),
      () => errorOutput.toStream(call.as),
    ),
    waitForExit: waitForEnd,
    sendSignal: (signal: ProcessSignal) => {
      assertOneOf("The signal", signal, SIGNALS);
      launched.sendSignal(signal);
    },
    ...disposable(() => (disposing ??= dispose())),
  });
}

/** The provider that runs programs on `host`. */
export function createProvider(host: IProcessHost): IProcessProvider {
  // What the options say decides the exact type of what each gives: only the signatures tell it.
  return Object.freeze({
    run: (program: string, args: readonly string[] = [], options: object = {}) =>
      run(host, program, args, options),
    streamRun: (program: string, args: readonly string[] = [], options: object = {}) =>
      streamRun(host, program, args, options),
  }) as IProcessProvider;
}
