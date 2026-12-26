import { encode } from "./content.ts";
import type { ICurrentHost, OutputName } from "./current-host.ts";
import type {
  HandleableSignal,
  ICurrentProcess,
  ICurrentProcessInput,
  ICurrentProcessOutput,
  ICurrentProcessSignalReceiver,
  ISignalSubscription,
} from "./current-types.ts";
import { InputReader } from "./input-reader.ts";
import { disposable, type IWritableStream } from "./streams.ts";
import type { ProcessSignal } from "./types.ts";
import {
  assertExitCode,
  assertOneOf,
  FORMATS,
  HANDLEABLE_SIGNALS,
  readFormat,
  SIGNALS,
  STREAM_FORMATS,
} from "./validation.ts";

function createInput(host: ICurrentHost): ICurrentProcessInput {
  const reader = new InputReader((cancelled) => host.readPiece(cancelled));
  // The option `as` decides the exact type of what each gives: only the signatures tell it.
  return Object.freeze({
    read: async (options?: object) => reader.read(readFormat(options, FORMATS)),
    streamRead: (options?: object) => reader.stream(readFormat(options, STREAM_FORMATS)),
  }) as ICurrentProcessInput;
}

/** A stream over `write`, whose end is only its own. */
function createStream(write: ICurrentProcessOutput["write"]): IWritableStream {
  const writing = new Set<Promise<void>>();
  let isDisposed = false;
  return Object.freeze({
    write: (content: string | Uint8Array) => {
      if (isDisposed) return Promise.reject(new TypeError("The stream was already disposed of"));
      const written = write(content);
      writing.add(written);
      const forget = (): boolean => writing.delete(written);
      written.then(forget, forget);
      return written;
    },
    ...disposable(async () => {
      isDisposed = true;
      // Whoever wrote was told what went wrong.
      await Promise.allSettled(writing);
    }),
  });
}

/** What prints to the output `name` of `host`. */
export function createOutput(host: ICurrentHost, name: OutputName): ICurrentProcessOutput {
  const write = async (content: string | Uint8Array): Promise<void> =>
    host.print(name, encode("What is written", content));
  return { write, streamWrite: () => createStream(write) };
}

function readSignals(signals: unknown): readonly HandleableSignal[] {
  const names = new Set<unknown>(Array.isArray(signals) ? signals : [signals]);
  if (names.size === 0) throw new TypeError("At least one signal is needed");
  for (const name of names) assertOneOf("A signal to handle", name, HANDLEABLE_SIGNALS);
  return [...names] as HandleableSignal[];
}

function subscribe(
  host: ICurrentHost,
  signals: readonly HandleableSignal[],
  handler: (signal: HandleableSignal) => void | Promise<void>,
): ISignalSubscription {
  const stops = signals.map((signal) => host.listen(signal, () => handler(signal)));
  const dispose = (): void => {
    for (const stop of stops) stop();
  };
  return Object.freeze({ dispose, [Symbol.dispose]: dispose });
}

function createSignalReceiver(host: ICurrentHost): ICurrentProcessSignalReceiver {
  const onSignal = (
    signals: unknown,
    handler: (signal: HandleableSignal) => void | Promise<void>,
  ): ISignalSubscription => {
    if (typeof handler !== "function") {
      throw new TypeError("onSignal() takes a function, e.g. (signal) => server.stop()");
    }
    return subscribe(host, readSignals(signals), handler);
  };
  const waitForSignal = async (signals: unknown): Promise<HandleableSignal> => {
    let subscription: ISignalSubscription | undefined;
    const received = new Promise<HandleableSignal>((resolve) => {
      subscription = subscribe(host, readSignals(signals), resolve);
    });
    try {
      return await host.waitFor(received);
    } finally {
      subscription?.dispose();
    }
  };
  return { onSignal, waitForSignal } as ICurrentProcessSignalReceiver;
}

/** Our own program, on `host`. `others` is what only one mode has, or has more of. */
export function createCurrentProcess<TOthers extends Partial<ICurrentProcess>>(
  host: ICurrentHost,
  others: TOthers,
): ICurrentProcess & TOthers {
  return Object.freeze({
    // Read when used: in tests, it throws if nothing was declared.
    get args() {
      return host.args;
    },
    input: createInput(host),
    ...createSignalReceiver(host),
    sendSignal: (signal: ProcessSignal): void => {
      assertOneOf("The signal", signal, SIGNALS);
      host.sendSignal(signal);
    },
    exit: (exitCode = 0): never => {
      assertExitCode("The exit code", exitCode);
      return host.exit(exitCode);
    },
    output: Object.freeze(createOutput(host, "output")),
    errorOutput: Object.freeze(createOutput(host, "errorOutput")),
    ...others,
  });
}
