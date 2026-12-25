import { streamAs } from "./content.ts";
import type { IPieceSink } from "./host.ts";
import { disposable, type IDisposableStream } from "./streams.ts";
import type { ProcessStreamFormat } from "./types.ts";

/** How many bytes wait for a reader that is slower than the program, before the program waits. */
export const QUEUE_LENGTH = 65_536;

/** What a program prints, kept until it is read. */
export class OutputQueue implements IPieceSink {
  readonly #name: string;
  #pieces: Uint8Array[] = [];
  #length = 0;
  #limited = false;
  #limitless = false;
  #taken = false;
  #discarded = false;
  /** What the reader does at the end, once nothing more comes. */
  #stop: (() => void) | undefined;
  #wakeReader: () => void = () => {};
  #wakeProgram: () => void = () => {};

  /** `name` is what errors call it. */
  constructor(name: string) {
    this.#name = name;
  }

  push(piece: Uint8Array): Promise<void> | undefined {
    if (this.#discarded) return undefined;
    this.#pieces.push(piece);
    this.#length += piece.length;
    this.#wakeReader();
    // Until it is read, everything is kept: an output nobody reads must not block the program.
    if (!this.#limited || this.#length <= QUEUE_LENGTH) return undefined;
    return new Promise((resolve) => {
      this.#wakeProgram = resolve;
    });
  }

  /** Nothing more comes: the reader gets what is left, then what `stop` does. */
  end(stop: () => void): void {
    this.#stop = stop;
    this.#wakeReader();
  }

  /** Never makes the program wait again, as its end is waited for. */
  removeLimit(): void {
    this.#limitless = true;
    this.#limited = false;
    this.#wakeProgram();
  }

  /** Forgets what nobody started to read: it can't be read any more. */
  discardUnread(): void {
    if (!this.#taken) this.#discard();
  }

  /** The stream of its pieces, which can be read once. */
  toStream(format: ProcessStreamFormat): IDisposableStream<string | Uint8Array> {
    let loop: AsyncGenerator<string | Uint8Array> | undefined;
    return Object.freeze({
      [Symbol.asyncIterator]: () => {
        if (this.#taken || this.#discarded) {
          throw new TypeError(
            `${this.#name} can be read once, and was already ${this.#taken ? "read" : "disposed of"}`,
          );
        }
        this.#taken = true;
        loop = streamAs[format](this.#read());
        return loop;
      },
      ...disposable(async () => {
        this.#discard();
        await loop?.return(undefined);
      }),
    });
  }

  #discard(): void {
    this.#discarded = true;
    this.#stop = undefined;
    this.#pieces = [];
    this.#length = 0;
    this.#wakeProgram();
    this.#wakeReader();
  }

  async *#read(): AsyncGenerator<Uint8Array> {
    this.#limited = !this.#limitless;
    try {
      while (await this.#hasMore()) yield this.#take();
      this.#stop?.();
    } finally {
      this.#discard();
    }
  }

  /** Waits until there is a piece to read. Gives `false` if none will come. */
  async #hasMore(): Promise<boolean> {
    while (this.#pieces.length === 0 && !this.#isOver()) {
      await new Promise<void>((resolve) => {
        this.#wakeReader = resolve;
      });
    }
    return this.#pieces.length > 0;
  }

  #isOver(): boolean {
    return this.#discarded || this.#stop !== undefined;
  }

  #take(): Uint8Array {
    const piece = this.#pieces.shift() as Uint8Array;
    this.#length -= piece.length;
    if (this.#length <= QUEUE_LENGTH) this.#wakeProgram();
    return piece;
  }
}
