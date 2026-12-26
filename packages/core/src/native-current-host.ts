import type { ICurrentHost, OutputName } from "./current-host.ts";
import type { HandleableSignal } from "./current-types.ts";
import { NativeInput } from "./native-input.ts";
import type { ICurrentNodeModules } from "./node-modules.ts";
import type { ProcessSignal } from "./types.ts";

const STREAMS = { output: "stdout", errorOutput: "stderr" } as const;

/** The longest interval of a timer. */
const LONGEST = 2 ** 31 - 1;

const ignore = (): void => {};

/** The program of the system that this code runs in. */
export class NativeCurrentHost implements ICurrentHost {
  readonly #node: ICurrentNodeModules;
  /** Opened by the first read: opening it is enough to take it from other code. */
  #input: NativeInput | undefined;
  readonly #guarded = new Set<OutputName>();

  constructor(node: ICurrentNodeModules) {
    this.#node = node;
  }

  get args(): readonly string[] {
    return Object.freeze(this.#node.process.argv.slice(2));
  }

  readPiece(cancelled: AbortSignal): Promise<Uint8Array | undefined> {
    this.#input ??= new NativeInput(this.#node);
    return this.#input.readPiece(cancelled);
  }

  async print(name: OutputName, bytes: Uint8Array): Promise<void> {
    const stream = this.#node.process[STREAMS[name]];
    if (!this.#guarded.has(name)) {
      this.#guarded.add(name);
      // The write below fails too: without this, the program would crash as well.
      stream.on("error", ignore);
    }
    await new Promise<void>((resolve, reject) => {
      stream.write(bytes, (error) => (error ? reject(error) : resolve()));
    });
  }

  listen(signal: HandleableSignal, handler: () => void | Promise<void>): () => void {
    const { process } = this.#node;
    process.on(signal, handler);
    return () => {
      process.off(signal, handler);
    };
  }

  async waitFor<T>(promise: Promise<T>): Promise<T> {
    // Waiting for a signal is not enough for the runtime to stay.
    const timer = setInterval(ignore, LONGEST);
    try {
      return await promise;
    } finally {
      clearInterval(timer);
    }
  }

  sendSignal(signal: ProcessSignal): void {
    const { process } = this.#node;
    process.kill(process.pid, signal);
  }

  exit(exitCode: number): never {
    return this.#node.process.exit(exitCode);
  }
}
