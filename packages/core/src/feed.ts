import { encode } from "./content.ts";
import type { IProgramInput } from "./host.ts";
import { unlessAborted } from "./streams.ts";

/** Sends what `iterator` gives, and tells why it stopped. */
async function sendAll(
  input: IProgramInput,
  iterator: AsyncIterator<unknown>,
  ended: AbortSignal,
): Promise<"complete" | "stopped" | "waiting"> {
  for (;;) {
    const step = await unlessAborted(Promise.resolve(iterator.next()), ended);
    if (step === undefined) return "waiting";
    if (step.done) return "complete";
    const isRead = await unlessAborted(
      input.write(encode("A piece of the input", step.value)),
      ended,
    );
    if (!isRead) return "stopped";
  }
}

/**
 * Sends `pieces` to `input`, then ends it. Stops early once the program doesn't read any more, or
 * `ended` is aborted. `onError` gets the error of the pieces, if there is one.
 */
export async function feed(
  input: IProgramInput,
  pieces: AsyncIterable<unknown>,
  ended: AbortSignal,
  onError: (error: unknown) => void,
): Promise<void> {
  let iterator: AsyncIterator<unknown> | undefined;
  let outcome: Awaited<ReturnType<typeof sendAll>> = "stopped";
  try {
    iterator = pieces[Symbol.asyncIterator]();
    outcome = await sendAll(input, iterator, ended);
  } catch (error) {
    onError(error);
  }
  input.end();
  if (outcome === "complete") return;
  const closed = close(iterator);
  // While a piece is awaited, closing may wait for it, and so forever.
  if (outcome === "stopped") await closed;
}

/** Closes `iterator`: what goes wrong there has no one left to tell. */
async function close(iterator: AsyncIterator<unknown> | undefined): Promise<void> {
  try {
    await iterator?.return?.();
  } catch {
    // The program has all it wanted.
  }
}
