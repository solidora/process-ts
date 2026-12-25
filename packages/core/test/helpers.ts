import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vite-plus/test";
import type {
  IProcessDuration,
  IProcessFilesystem,
  IProcessTimeSource,
} from "../src/arranged-types.ts";
import type { IWritableStream } from "../src/streams.ts";

/** The program of the native tests: the runtime itself, given a script. */
export const NODE: string = process.execPath;

/** The arguments that make it run `script`. */
export const script = (code: string, ...args: string[]): string[] => ["-e", code, ...args];

/** An empty directory, deleted after the test. */
export function createDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "solidora-process-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Every piece of `stream`. */
export async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const pieces: T[] = [];
  for await (const piece of stream) pieces.push(piece);
  return pieces;
}

/** `pieces`, one at a time. */
export async function* streamOf<T>(...pieces: T[]): AsyncGenerator<T> {
  yield* pieces;
}

/** Lets everything that can happen without a timer happen. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

/** A stream that keeps what it is given. */
export class RecordingStream implements IWritableStream {
  readonly pieces: string[] = [];
  disposals = 0;

  async write(content: string | Uint8Array): Promise<void> {
    await settle();
    this.pieces.push(typeof content === "string" ? content : new TextDecoder().decode(content));
  }

  async dispose(): Promise<void> {
    this.disposals++;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.dispose();
  }

  get text(): string {
    return this.pieces.join("");
  }
}

/** A stream whose writes fail. */
export class FailingStream extends RecordingStream {
  override async write(): Promise<void> {
    throw new Error("disk full");
  }
}

/** What a filesystem throws. */
export const filesystemError = (reason: string): Error =>
  Object.assign(new Error(reason), { reason });

/** Files in memory, with the operations of `@solidora/filesystem` that `path` needs. */
export class MemoryFiles implements IProcessFilesystem {
  readonly contents: Map<string, string>;
  /** The files that are open. */
  opened = 0;

  constructor(contents: Readonly<Record<string, string>> = {}) {
    this.contents = new Map(Object.entries(contents));
  }

  readonly file: IProcessFilesystem["file"] = {
    streamRead: (path) => {
      const pieces = this.#read(path);
      const dispose = async (): Promise<void> => {
        await pieces.return(undefined);
      };
      return { [Symbol.asyncIterator]: () => pieces, dispose, [Symbol.asyncDispose]: dispose };
    },
    streamWrite: (path, { whenExists }) => {
      let isOpen = false;
      const write = async (content: string | Uint8Array): Promise<void> => {
        if (!isOpen) {
          if (path.startsWith("missing/")) throw filesystemError("notFound");
          if (this.contents.has(path) && whenExists === "throw") {
            throw filesystemError("alreadyExists");
          }
          if (whenExists === "replace") this.contents.set(path, "");
          isOpen = true;
          this.opened++;
        }
        const text = new TextDecoder().decode(content as Uint8Array);
        if (text.includes("too much")) throw filesystemError("noSpaceLeft");
        this.contents.set(path, (this.contents.get(path) ?? "") + text);
      };
      const dispose = async (): Promise<void> => {
        if (isOpen) this.opened--;
        isOpen = false;
      };
      return { write, dispose, [Symbol.asyncDispose]: dispose };
    },
  };

  async *#read(path: string): AsyncGenerator<Uint8Array> {
    const content = this.contents.get(path);
    if (content === undefined) throw filesystemError("notFound");
    this.opened++;
    try {
      for (const character of content) yield new TextEncoder().encode(character);
    } finally {
      this.opened--;
    }
  }
}

const SECONDS = { milliseconds: 0.001, seconds: 1, minutes: 60, hours: 3600 } as const;

/** A clock that only moves when the test says so. */
export class ManualTime implements IProcessTimeSource {
  #now = 0;
  #waits: { readonly end: number; readonly resolve: () => void }[] = [];

  readonly scheduler: IProcessTimeSource["scheduler"] = {
    timers: {
      wait: (delay, { signal } = {}) =>
        new Promise((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason as Error));
          this.#waits.push({ end: this.#now + this.#toSeconds(delay), resolve });
        }),
    },
  };

  /** Lets `seconds` pass. */
  async move(seconds: number): Promise<void> {
    await settle();
    this.#now += seconds;
    const passed = this.#waits.filter(({ end }) => end <= this.#now);
    this.#waits = this.#waits.filter(({ end }) => end > this.#now);
    for (const { resolve } of passed) resolve();
    await settle();
  }

  #toSeconds(delay: IProcessDuration): number {
    const units = Object.entries(delay) as [keyof IProcessDuration, number][];
    return units.reduce((total, [unit, count]) => total + SECONDS[unit] * count, 0);
  }
}
