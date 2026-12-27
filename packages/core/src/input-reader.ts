import { concat, decode, readAs, streamAs, withoutReturn } from "./content.ts";
import { disposable, type IDisposableStream } from "./streams.ts";
import type { ProcessFormat, ProcessStreamFormat } from "./types.ts";

const NEW_LINE = 10;

/** Where the first line of `piece` ends, after its new line. */
function endOfLine(piece: Uint8Array): number {
  const index = piece.indexOf(NEW_LINE);
  return index === -1 ? piece.length : index + 1;
}

/** Reads the input of our program: what one read leaves is for the next one. */
export class InputReader {
  readonly #readPiece: (cancelled: AbortSignal) => Promise<Uint8Array | undefined>;
  /** What was received, but not given yet. */
  #rest: Uint8Array = new Uint8Array();
  #reading = false;

  /** `readPiece` gives `undefined` at the end of the input, or once it is cancelled. */
  constructor(readPiece: (cancelled: AbortSignal) => Promise<Uint8Array | undefined>) {
    this.#readPiece = readPiece;
  }

  /** Everything that is left. */
  async read(format: ProcessFormat): Promise<string | Uint8Array> {
    const pieces: Uint8Array[] = [];
    for await (const piece of this.#pieces(new AbortController().signal)) pieces.push(piece);
    return readAs[format](concat(pieces));
  }

  /** What is left, piece by piece. */
  stream(format: ProcessStreamFormat): IDisposableStream<string | Uint8Array> {
    const cancelling = new AbortController();
    const { signal } = cancelling;
    const loop = format === "lines" ? this.#lines(signal) : streamAs[format](this.#pieces(signal));
    return Object.freeze({
      [Symbol.asyncIterator]: () => loop,
      ...disposable(async () => {
        cancelling.abort();
        await loop.return(undefined);
      }),
    });
  }

  async *#pieces(cancelled: AbortSignal): AsyncGenerator<Uint8Array> {
    if (this.#reading) throw new TypeError("The input is already being read");
    this.#reading = true;
    try {
      let piece = await this.#next(cancelled);
      while (piece !== undefined) {
        yield piece;
        piece = await this.#next(cancelled);
      }
    } finally {
      this.#reading = false;
    }
  }

  async #next(cancelled: AbortSignal): Promise<Uint8Array | undefined> {
    if (this.#rest.length === 0) return this.#readPiece(cancelled);
    const rest = this.#rest;
    this.#rest = new Uint8Array();
    return rest;
  }

  async *#lines(cancelled: AbortSignal): AsyncGenerator<string> {
    // Pieces of the current line, joined once: one line may span many pieces.
    let started: Uint8Array[] = [];
    for await (const piece of this.#pieces(cancelled)) {
      const end = endOfLine(piece);
      started.push(piece.subarray(0, end));
      if (piece[end - 1] !== NEW_LINE) continue;
      // Before giving the line: the loop may stop there.
      this.#rest = piece.subarray(end);
      const line = concat(started).subarray(0, -1);
      started = [];
      yield withoutReturn(decode(line));
    }
    yield* this.#finishLine(concat(started), cancelled);
  }

  /** `started` is the last line, unless the loop was cancelled: it is then for the next read. */
  *#finishLine(started: Uint8Array, cancelled: AbortSignal): Generator<string> {
    if (cancelled.aborted) this.#rest = started;
    else if (started.length > 0) yield withoutReturn(decode(started));
  }
}
