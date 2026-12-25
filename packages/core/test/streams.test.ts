import { describe, expect, it, vi } from "vite-plus/test";
import { ArrangedInput } from "../src/arranged-input.ts";
import { feed } from "../src/feed.ts";
import type { IProgramInput } from "../src/host.ts";
import { OutputQueue, QUEUE_LENGTH } from "../src/output-queue.ts";
import { SignalInbox } from "../src/signal-inbox.ts";
import { StreamSink } from "../src/sinks.ts";
import { unlessAborted } from "../src/streams.ts";
import { FailingStream, RecordingStream, settle, streamOf } from "./helpers.ts";

/** Whether `promise` is settled once everything that can happen did. */
async function isSettled(promise: Promise<unknown> | undefined): Promise<boolean> {
  let settled = false;
  void promise?.then(() => {
    settled = true;
  });
  await settle();
  return settled;
}

const never = new Promise<never>(() => {});

describe("the queue of an output", () => {
  const createQueue = () => {
    const queue = new OutputQueue("The output");
    const stream = queue.toStream("bytes");
    return { queue, stream, open: () => stream[Symbol.asyncIterator]() };
  };
  const bytes = (length: number): Uint8Array => new Uint8Array(length);

  it("never makes the program wait before the first piece is read", () => {
    const { queue } = createQueue();

    expect(queue.push(bytes(QUEUE_LENGTH + 1))).toBeUndefined();
    expect(queue.push(bytes(1))).toBeUndefined();
  });

  it("makes the program wait for its reader, until there is room again", async () => {
    const { queue, open } = createQueue();
    const loop = open();
    void queue.push(bytes(1));
    await loop.next();

    expect(queue.push(bytes(1))).toBeUndefined();
    expect(queue.push(bytes(1))).toBeUndefined();
    expect(queue.push(bytes(QUEUE_LENGTH - 2))).toBeUndefined();
    const waiting = queue.push(bytes(2));
    expect(waiting).toBeInstanceOf(Promise);
    await loop.next();
    expect(await isSettled(waiting)).toBe(false);
    await loop.next();
    expect(await isSettled(waiting)).toBe(true);
  });

  it("doesn't make the program wait once its end is waited for", async () => {
    const { queue, open } = createQueue();
    const loop = open();
    void queue.push(bytes(1));
    await loop.next();
    const waiting = queue.push(bytes(QUEUE_LENGTH + 1));
    queue.removeLimit();

    expect(await isSettled(waiting)).toBe(true);
    expect(queue.push(bytes(QUEUE_LENGTH))).toBeUndefined();
  });

  it("doesn't either when it is read after that", async () => {
    const { queue, open } = createQueue();
    queue.removeLimit();
    void queue.push(bytes(1));
    await open().next();

    expect(queue.push(bytes(QUEUE_LENGTH + 1))).toBeUndefined();
  });

  it.each([
    ["it is disposed of", (stream: AsyncDisposable) => stream[Symbol.asyncDispose]()],
    ["its loop stops", (_stream: AsyncDisposable, loop: AsyncIterator<unknown>) => loop.return?.()],
  ])("lets the program go on without its reader when %s", async (_when, stop) => {
    const { queue, stream, open } = createQueue();
    const loop = open();
    void queue.push(bytes(1));
    await loop.next();
    const waiting = queue.push(bytes(QUEUE_LENGTH + 1));
    await stop(stream, loop);

    expect(await isSettled(waiting)).toBe(true);
    expect(queue.push(bytes(QUEUE_LENGTH + 1))).toBeUndefined();
  });

  it("only forgets what nobody started to read", async () => {
    const { queue, open } = createQueue();
    const loop = open();
    void queue.push(bytes(1));
    void queue.push(bytes(2));
    await loop.next();
    queue.discardUnread();

    expect(await loop.next()).toEqual({ done: false, value: bytes(2) });
  });
});

describe("the input of an arranged program", () => {
  it("makes its writer wait until there is room again", async () => {
    const input = new ArrangedInput(() => {});

    expect(await isSettled(input.write(new Uint8Array(QUEUE_LENGTH)))).toBe(true);
    const waiting = input.write(new Uint8Array(2));
    input.take(1);
    expect(await isSettled(waiting)).toBe(false);
    input.take(1);
    expect(await waiting).toBe(true);
  });

  it("counts what is given back", async () => {
    const input = new ArrangedInput(() => {});
    input.restore(new Uint8Array(QUEUE_LENGTH));

    expect(await isSettled(input.write(new Uint8Array(1)))).toBe(false);
  });

  it("takes nothing more once it is closed", async () => {
    const input = new ArrangedInput(() => {});
    const waiting = input.write(new Uint8Array(QUEUE_LENGTH + 1));
    input.close();

    expect(await waiting).toBe(false);
    expect(await input.write(new Uint8Array(1))).toBe(false);
    expect(input.state.length).toBe(QUEUE_LENGTH + 1);
  });
});

describe("feeding a program", () => {
  const { signal } = new AbortController();
  const createInput = (isRead: boolean) => {
    const input = { write: vi.fn(async () => isRead), end: vi.fn() };
    return input satisfies IProgramInput;
  };
  const piecesOf = (next: () => Promise<IteratorResult<string>>, close: () => Promise<never>) => {
    const pieces: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({ next, return: close }),
    };
    return pieces;
  };
  const onError = vi.fn();

  it("ends the input, and doesn't close pieces that ended by themselves", async () => {
    const [input, close] = [createInput(true), vi.fn(() => never)];
    await feed(
      input,
      piecesOf(async () => ({ done: true, value: undefined }), close),
      signal,
      onError,
    );

    expect(input.end).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it("closes the pieces, and waits for that, once they aren't read any more", async () => {
    const close = vi.fn(() => never);
    const pieces = piecesOf(async () => ({ done: false, value: "a" }), close);
    const feeding = feed(createInput(false), pieces, signal, onError);

    expect(await isSettled(feeding)).toBe(false);
    expect(close).toHaveBeenCalledOnce();
  });

  it("doesn't wait for that when a piece is still awaited", async () => {
    const [ended, close] = [new AbortController(), vi.fn(() => never)];
    const feeding = feed(
      createInput(true),
      piecesOf(() => never, close),
      ended.signal,
      onError,
    );
    ended.abort();

    expect(await isSettled(feeding)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it("can take pieces that can't be closed", async () => {
    const pieces: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: false, value: "a" }) }),
    };
    await feed(createInput(false), pieces, signal, onError);

    expect(onError).not.toHaveBeenCalled();
  });
});

describe("writing to a stream", () => {
  it("makes the program wait for each piece to be written", async () => {
    const stream = new RecordingStream();
    const sink = new StreamSink(stream, () => {});
    await sink.push(new TextEncoder().encode("a"));

    expect(stream.text).toBe("a");
  });

  it("writes nothing after an error", async () => {
    const stream = new FailingStream();
    const write = vi.spyOn(stream, "write");
    const onError = vi.fn();
    const sink = new StreamSink(stream, onError);
    await sink.push(new Uint8Array(1));
    await sink.push(new Uint8Array(1));

    expect(write).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe("waiting unless a signal is aborted", () => {
  it("doesn't wait with one already aborted", async () => {
    expect(await isSettled(unlessAborted(never, AbortSignal.abort()))).toBe(true);
  });

  it("stops listening to it once it has the value", async () => {
    const { signal } = new AbortController();
    const add = vi.spyOn(signal, "addEventListener");
    const remove = vi.spyOn(signal, "removeEventListener");

    expect(await unlessAborted(Promise.resolve(1), signal)).toBe(1);
    await settle();
    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
  });
});

it("keeps no signal that no event waits for", () => {
  const inbox = new SignalInbox(["SIGHUP"]);

  expect(inbox.accept("SIGINT")).toBe(false);
  expect(inbox.take("SIGINT")).toBe(false);
  expect(inbox.accept("SIGHUP")).toBe(true);
  expect(inbox.take("SIGHUP")).toBe(true);
});

it("ends the input of a stream that has nothing", async () => {
  const input = { write: vi.fn(async () => true), end: vi.fn() };
  await feed(input, streamOf(), new AbortController().signal, () => {});

  expect(input.write).not.toHaveBeenCalled();
  expect(input.end).toHaveBeenCalledOnce();
});
