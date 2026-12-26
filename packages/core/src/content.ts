import type { ProcessFormat, ProcessStreamFormat } from "./types.ts";
import { describe } from "./validation.ts";

/** The bytes of `content`: text encoded as UTF-8, or the bytes themselves. */
export function encode(what: string, content: unknown): Uint8Array {
  if (typeof content === "string") return new TextEncoder().encode(content);
  if (content instanceof Uint8Array) return content;
  throw new TypeError(`${what} must be a string or a Uint8Array`);
}

/** Decodes a whole UTF-8 content, keeping a byte order mark as Node does. */
export const decode = (bytes: Uint8Array): string =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

/** Whether `bytes` begins with `start`. */
export const startsWith = (bytes: Uint8Array, start: Uint8Array): boolean =>
  start.every((byte, index) => byte === bytes[index]);

/** Whether both have the same bytes. */
export const isSame = (one: Uint8Array, other: Uint8Array): boolean =>
  one.length === other.length && startsWith(one, other);

/** `bytes` as text, for a message. */
export const quote = (bytes: Uint8Array): string => describe(decode(bytes));

/** One array holding all of `pieces`, in order. */
export function concat(pieces: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    whole.set(piece, offset);
    offset += piece.length;
  }
  return whole;
}

/** Turns the bytes of an output into each format of `run`. */
export const readAs: Readonly<Record<ProcessFormat, (bytes: Uint8Array) => string | Uint8Array>> = {
  text: decode,
  bytes: (bytes) => bytes,
};

async function* textPieces(pieces: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  for await (const piece of pieces) {
    const text = decoder.decode(piece, { stream: true });
    if (text !== "") yield text;
  }
  const end = decoder.decode();
  if (end !== "") yield end;
}

/** `line` without the `\r` of a `\r\n`. */
export const withoutReturn = (line: string): string =>
  line.endsWith("\r") ? line.slice(0, -1) : line;

async function* lines(pieces: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  // Pieces of the current line, joined once: one line may span many pieces.
  let started: string[] = [];
  for await (const text of textPieces(pieces)) {
    const [first, ...others] = text.split("\n");
    started.push(first);
    for (const next of others) {
      yield withoutReturn(started.join(""));
      started = [next];
    }
  }
  const last = started.join("");
  if (last !== "") yield withoutReturn(last);
}

/** Turns the bytes of an output into the pieces of each format of `streamRun`. */
export const streamAs: Readonly<
  Record<
    ProcessStreamFormat,
    (pieces: AsyncGenerator<Uint8Array>) => AsyncGenerator<string | Uint8Array>
  >
> = {
  text: textPieces,
  bytes: (pieces) => pieces,
  lines,
};
