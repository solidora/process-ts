import type { IPathTarget, IPieceSink, IStartRequest } from "./host.ts";
import { isPath } from "./host.ts";
import { toFileError } from "./native-errors.ts";
import type { INodeModules } from "./node-modules.ts";

type Fs = INodeModules["fs"];

const FLAGS = { append: "a", replace: "w", throw: "wx" } as const;

/** The files of the options, open: descriptors a program can be given as they are. */
export class NativeFiles {
  readonly input: number | undefined;
  readonly output: number | undefined;
  readonly errorOutput: number | undefined;
  readonly #fs: Fs;
  #opened: number[] = [];

  /** @throws {ProcessError} If one can't be opened: those already open are then closed. */
  constructor(fs: Fs, request: IStartRequest) {
    this.#fs = fs;
    const { program, input, output, errorOutput } = request;
    if (typeof input === "object") this.input = this.#open(program, input.path, "r");
    this.output = this.#openOutput(program, output);
    // One descriptor for both: with two, each would overwrite what the other wrote.
    this.errorOutput =
      errorOutput === output ? this.output : this.#openOutput(program, errorOutput);
  }

  /** The program keeps its own copies. */
  close(): void {
    for (const descriptor of this.#opened) this.#fs.closeSync(descriptor);
    this.#opened = [];
  }

  #openOutput(program: string, target: IPathTarget | IPieceSink): number | undefined {
    if (!isPath(target)) return undefined;
    return this.#open(program, target.path, FLAGS[target.whenExists]);
  }

  #open(program: string, path: string, flags: string): number {
    try {
      const descriptor = this.#fs.openSync(path, flags);
      this.#opened.push(descriptor);
      return descriptor;
    } catch (error) {
      this.close();
      throw toFileError(program, path, error);
    }
  }
}

/** Writes to an open file, for a runtime that can't give it to the program. */
export class FileSink implements IPieceSink {
  readonly #fs: Fs;
  readonly #descriptor: number;

  constructor(fs: Fs, descriptor: number) {
    this.#fs = fs;
    this.#descriptor = descriptor;
  }

  push(piece: Uint8Array): undefined {
    let written = 0;
    while (written < piece.length) {
      written += this.#fs.writeSync(this.#descriptor, piece.subarray(written));
    }
  }
}
