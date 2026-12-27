import { encode } from "./content.ts";
import type { ICurrentNodeModules } from "./node-modules.ts";
import { unlessAborted } from "./streams.ts";

/** What some kinds of input have to say whether they keep the program running. */
interface INativeStream extends AsyncIterable<unknown> {
  ref?(): unknown;
  unref?(): unknown;
}

function open({ fs, process }: ICurrentNodeModules): INativeStream {
  // In Bun 1.1, process.stdin is empty when it is a file.
  if (!process.versions.bun?.startsWith("1.1.")) return process.stdin;
  return fs.createReadStream("", { fd: 0, autoClose: false }) as INativeStream;
}

/** A plain array even for a Buffer, and bytes even after someone called setEncoding(). */
function toBytes(piece: unknown): Uint8Array {
  const { buffer, byteOffset, byteLength } = encode("The input", piece);
  return new Uint8Array(buffer, byteOffset, byteLength);
}

/** The standard input. It is never closed: what one read leaves is for the next one. */
export class NativeInput {
  readonly #stream: INativeStream;
  readonly #pieces: AsyncIterator<unknown>;
  /** The piece that a cancelled read was waiting for, kept for the next one. */
  #next: Promise<IteratorResult<unknown>> | undefined;

  constructor(node: ICurrentNodeModules) {
    this.#stream = open(node);
    this.#pieces = this.#stream[Symbol.asyncIterator]();
  }

  /** The next piece, or `undefined` at the end or once `cancelled` is aborted. */
  async readPiece(cancelled: AbortSignal): Promise<Uint8Array | undefined> {
    this.#next ??= this.#pieces.next();
    this.#stream.ref?.();
    const step = await unlessAborted(this.#next, cancelled).finally(() => {
      // Between two reads, an input left open doesn't prevent the program from ending.
      this.#stream.unref?.();
    });
    if (step === undefined) return undefined;
    this.#next = undefined;
    return step.done ? undefined : toBytes(step.value);
  }
}
