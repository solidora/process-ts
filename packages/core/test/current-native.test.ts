import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createCurrentProcess } from "../src/current-process.ts";
import { createCurrentProcessProvider } from "../src/index.ts";
import { NativeCurrentHost } from "../src/native-current-host.ts";
import type { ICurrentNodeModules } from "../src/node-modules.ts";
import { collect, createDirectory, settle } from "./helpers.ts";

/** A `node:process` whose streams are in memory, and that never ends the tests. */
function createCurrent({ bun, readStream }: { bun?: string; readStream?: unknown } = {}) {
  const stdin = Object.assign(new PassThrough(), { ref: vi.fn(), unref: vi.fn() });
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const process = Object.assign(new EventEmitter(), {
    argv: ["node", "script.js", "--fast", "a b"],
    exit: vi.fn(),
    kill: vi.fn(),
    pid: 42,
    stdin,
    stdout: stdout as Writable,
    stderr,
    versions: { bun },
  });
  const createReadStream = vi.fn().mockReturnValue(readStream);
  const node = { fs: { createReadStream }, process } as unknown as ICurrentNodeModules;
  const current = createCurrentProcess(new NativeCurrentHost(node), {});
  return { current, process, stdin, stdout, stderr, createReadStream };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("our own native program", () => {
  it("is the one that runs", () => {
    const { args } = createCurrentProcessProvider().asNative().create();

    expect(args).toEqual(process.argv.slice(2));
  });

  it("gives its arguments, without the runtime and the script", () => {
    const { current } = createCurrent();
    expect(current.args).toEqual(["--fast", "a b"]);
    expect(Object.isFrozen(current.args)).toBe(true);
  });

  it("sends signals to itself, and exits", () => {
    const { current, process } = createCurrent();
    current.sendSignal("SIGHUP");
    expect(process.kill).toHaveBeenCalledWith(42, "SIGHUP");
    current.exit(3);
    expect(process.exit).toHaveBeenCalledWith(3);
  });

  it("only listens to a signal while it is handled", () => {
    const { current, process } = createCurrent();
    const handler = vi.fn();
    const handling = current.onSignal(["SIGINT", "SIGHUP", "SIGINT"], handler);
    process.emit("SIGINT", "SIGINT", 2);
    process.emit("SIGHUP");
    expect(handler.mock.calls).toEqual([["SIGINT"], ["SIGHUP"]]);
    handling.dispose();
    expect(process.eventNames()).toEqual([]);
  });

  it("stays while it waits for a signal", async () => {
    vi.useFakeTimers();
    const { current, process } = createCurrent();
    const waiting = current.waitForSignal(["SIGINT", "SIGTERM"]);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    process.emit("SIGTERM");
    expect(await waiting).toBe("SIGTERM");
    expect(vi.getTimerCount()).toBe(0);
    expect(process.eventNames()).toEqual([]);
  });
});

describe("the native input", () => {
  it("only keeps the program running while it is read", async () => {
    const { current, stdin } = createCurrent();
    const loop = current.input.streamRead()[Symbol.asyncIterator]();
    const first = loop.next();
    await settle();
    expect([stdin.ref.mock.calls.length, stdin.unref.mock.calls.length]).toEqual([1, 0]);
    stdin.write("a");
    expect(await first).toEqual({ done: false, value: "a" });
    expect([stdin.ref.mock.calls.length, stdin.unref.mock.calls.length]).toEqual([1, 1]);
  });

  it("gives the piece that a disposed stream waited for to the next one", async () => {
    const { current, stdin } = createCurrent();
    const abandoned = current.input.streamRead();
    const reading = collect(abandoned);
    await settle();
    await abandoned.dispose();
    expect(await reading).toEqual([]);
    stdin.write("a");
    stdin.end("b");
    expect(await current.input.read()).toBe("ab");
    expect(await current.input.read()).toBe("");
  });

  it("gives plain bytes, whatever the encoding someone set", async () => {
    const { current, stdin } = createCurrent();
    stdin.end("é");
    const bytes = await current.input.read({ as: "bytes" });
    expect(bytes.constructor).toBe(Uint8Array);
    const encoded = createCurrent();
    encoded.stdin.setEncoding("utf8");
    encoded.stdin.end("é");
    const [piece] = await collect(encoded.current.input.streamRead({ as: "bytes" }));
    expect(piece).toEqual(new Uint8Array([0xc3, 0xa9]));
    const buffer = createCurrent();
    buffer.stdin.end(Buffer.from("é"));
    const [plain] = await collect(buffer.current.input.streamRead({ as: "bytes" }));
    expect(plain.constructor).toBe(Uint8Array);
    expect(plain).toEqual(new Uint8Array([0xc3, 0xa9]));
  });

  it("throws the error of the system", async () => {
    const { current, stdin } = createCurrent();
    const reading = current.input.read();
    stdin.destroy(new Error("EIO"));
    await expect(reading).rejects.toThrow("EIO");
  });

  it("is read from its descriptor in Bun 1.1, which has no stdin for a file", async () => {
    const path = join(createDirectory(), "input");
    fs.writeFileSync(path, "from a file");
    const old = createCurrent({ bun: "1.1.27", readStream: fs.createReadStream(path) });
    expect(await old.current.input.read()).toBe("from a file");
    expect(old.createReadStream).toHaveBeenCalledWith("", { fd: 0, autoClose: false });
    const { current, stdin, createReadStream } = createCurrent({ bun: "1.2.0" });
    stdin.end("a");
    expect(await current.input.read()).toBe("a");
    expect(createReadStream).not.toHaveBeenCalled();
  });
});

describe("the native outputs", () => {
  it("are those of the program", async () => {
    const { current, stdout, stderr } = createCurrent();
    await current.output.write("a");
    await current.errorOutput.write("b");
    expect([String(stdout.read()), String(stderr.read())]).toEqual(["a", "b"]);
    await current.output.streamWrite().dispose();
    expect(stdout.writableEnded).toBe(false);
  });

  it("wait until everything is written, and tell what went wrong", async () => {
    const { current, process } = createCurrent();
    const callbacks: ((error?: Error) => void)[] = [];
    process.stdout = new Writable({
      write: (_chunk, _encoding, callback) => void callbacks.push(callback),
    });
    const stream = current.output.streamWrite();
    const written = stream.write("a");
    let isDisposed = false;
    const disposing = stream.dispose().then(() => {
      isDisposed = true;
    });
    await settle();
    expect(isDisposed).toBe(false);
    // What `node tool.js | head -1` does. The error event must not crash the program.
    callbacks[0](new Error("EPIPE"));
    await expect(written).rejects.toThrow("EPIPE");
    await disposing;
    await expect(current.output.write("b")).rejects.toThrow();
    expect(process.stdout.listenerCount("error")).toBe(1);
  });
});
