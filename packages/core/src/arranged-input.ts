import { concat } from "./content.ts";
import type { IProgramInput } from "./host.ts";
import { QUEUE_LENGTH } from "./output-queue.ts";

/** What an arranged program received and didn't read yet. */
export class ArrangedInput implements IProgramInput {
  readonly #onChange: () => void;
  #pieces: Uint8Array[] = [];
  #length = 0;
  #ended = false;
  #closed = false;
  #wakeWriter: () => void = () => {};

  /** `onChange` is called when there is more to read, or when nothing more comes. */
  constructor(onChange: () => void) {
    this.#onChange = onChange;
  }

  async write(bytes: Uint8Array): Promise<boolean> {
    if (this.#closed) return false;
    this.#pieces.push(bytes.slice());
    this.#length += bytes.length;
    this.#onChange();
    // As in the system: a program that doesn't read makes the writer wait.
    if (this.#length > QUEUE_LENGTH) {
      await new Promise<void>((resolve) => {
        this.#wakeWriter = resolve;
      });
    }
    return !this.#closed;
  }

  end(): void {
    this.#ended = true;
    this.#onChange();
  }

  /** The program ended: nothing is read any more. */
  close(): void {
    this.#closed = true;
    this.#wakeWriter();
  }

  /** How many bytes can be read, and whether nothing more comes after them. */
  get state(): { readonly length: number; readonly ended: boolean } {
    return { length: this.#length, ended: this.#ended };
  }

  /** The first `length` bytes, or all of them if there are fewer. */
  take(length: number): Uint8Array {
    const all = concat(this.#pieces);
    const taken = all.slice(0, length);
    const rest = all.slice(length);
    this.#pieces = [rest];
    this.#length = rest.length;
    if (this.#length <= QUEUE_LENGTH) this.#wakeWriter();
    return taken;
  }

  /** Gives back `bytes`, to be read again before the rest. */
  restore(bytes: Uint8Array): void {
    this.#pieces.unshift(bytes);
    this.#length += bytes.length;
  }
}
