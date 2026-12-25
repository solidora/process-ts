import { concat } from "./content.ts";
import type { IPieceSink } from "./host.ts";
import type { IWritableStream } from "./streams.ts";

/** Keeps everything, for the result of `run`. */
export class Collector implements IPieceSink {
  readonly #pieces: Uint8Array[] = [];

  push(piece: Uint8Array): undefined {
    this.#pieces.push(piece);
  }

  bytes(): Uint8Array {
    return concat(this.#pieces);
  }
}

/** Writes to a stream of the caller, one piece after the other. */
export class StreamSink implements IPieceSink {
  readonly #stream: IWritableStream;
  readonly #onError: (error: unknown) => void;
  #last: Promise<void> = Promise.resolve();
  #failed = false;

  /** `onError` gets the first error of the stream: nothing more is written after it. */
  constructor(stream: IWritableStream, onError: (error: unknown) => void) {
    this.#stream = stream;
    this.#onError = onError;
  }

  push(piece: Uint8Array): Promise<void> {
    this.#last = this.#last.then(() => this.#write(piece));
    return this.#last;
  }

  /** Disposes of the stream once everything is written. */
  async finish(): Promise<void> {
    await this.#last;
    await this.#stream.dispose();
  }

  async #write(piece: Uint8Array): Promise<void> {
    if (this.#failed) return;
    try {
      await this.#stream.write(piece);
    } catch (error) {
      this.#failed = true;
      this.#onError(error);
    }
  }
}
