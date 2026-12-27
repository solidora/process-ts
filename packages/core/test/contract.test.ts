import { describe, expect, it, vi } from "vite-plus/test";
import {
  createProcessProvider as createArrangedProcess,
  createProcessRunnerProvider as createArranged,
} from "../src/deterministic.ts";
import {
  createProcessProvider as createNativeProcess,
  createProcessRunnerProvider as createNative,
  type IProcessProvider,
  type IProcessRunnerProvider,
  type IProcessRunOptions,
} from "../src/index.ts";
import {
  collect,
  FailingStream,
  ManualTime,
  NODE,
  RecordingStream,
  script,
  streamOf,
} from "./helpers.ts";

/** What each program of these tests does, for real and arranged. */
const PROGRAMS = {
  greet: `process.stdout.write("héllo\\nworld\\r\\nlast"); process.stderr.write("careful")`,
  fail: `console.error("no such branch"); process.exitCode = 3`,
  echo: `process.stdin.pipe(process.stdout)`,
  cut: `process.stdout.write(Buffer.from([0x61, 0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9])), 50); setTimeout(() => process.stdout.write(Buffer.from([0xc3])), 100)`,
  lines: `process.stdout.write("o"); setTimeout(() => process.stdout.write("ne\\n\\ntwo\\ne"), 50); setTimeout(() => process.stdout.write("nd"), 100)`,
  serve: `process.stdout.write("ready"); setInterval(() => {}, 1000)`,
  reload: `process.on("SIGHUP", () => { process.stdout.write("reloaded"); process.exit(0) }); process.stdout.write("ready"); setInterval(() => {}, 1000)`,
} as const;

type Name = keyof typeof PROGRAMS;

interface IPrograms {
  readonly provider: IProcessRunnerProvider;
  readonly call: (name: Name) => [program: string, args: string[]];
}

const native: IPrograms = {
  provider: createNative().asNative().create(),
  call: (name) => [NODE, script(PROGRAMS[name])],
};

const createArrangedPrograms = (): IPrograms => ({
  provider: createArranged()
    .asArranged((arrange) =>
      arrange
        .withTimeSource(new ManualTime())
        .forProcess("greet", (greet) =>
          greet.withFixedRun({ output: "héllo\nworld\r\nlast", errorOutput: "careful" }),
        )
        .forProcess("fail", (fail) =>
          fail.withFixedRun({ errorOutput: "no such branch\n", exitCode: 3 }),
        )
        .forProcess("echo", (echo) =>
          echo.withFixedRun({ output: "" }).withFixedRun({ input: "b\na\n", output: "b\na\n" }),
        )
        .forProcess("cut", (cut) =>
          cut.withFixedRun({
            eventSequence: [
              { output: new Uint8Array([0x61, 0xc3]) },
              { output: new Uint8Array([0xa9]) },
              { output: new Uint8Array([0xc3]) },
            ],
          }),
        )
        .forProcess("lines", (lines) =>
          lines.withFixedRun({
            eventSequence: [{ output: "o" }, { output: "ne\n\ntwo\ne" }, { output: "nd" }],
          }),
        )
        .forProcess("serve", (serve) =>
          serve.withFixedRun({ eventSequence: [{ output: "ready" }, { delay: { hours: 1 } }] }),
        )
        .forProcess("reload", (reload) =>
          reload.withFixedRun({
            eventSequence: [{ output: "ready" }, { signal: "SIGHUP" }, { output: "reloaded" }],
          }),
        ),
    )
    .create(),
  call: (name) => [name, []],
});

describe.each([
  ["native", native],
  ["arranged", createArrangedPrograms()],
])("a program, %s", (_mode, { provider, call }) => {
  const run = (name: Name, options: IProcessRunOptions = {}) =>
    provider.run(...call(name), options);

  describe("run", () => {
    it("gives the exit code and what was printed", async () => {
      expect(await provider.run(...call("greet"))).toEqual({
        exitCode: 0,
        output: "héllo\nworld\r\nlast",
        errorOutput: "careful",
      });
    });

    it("gives any exit code as a result", async () => {
      expect(await run("fail")).toEqual({
        exitCode: 3,
        output: "",
        errorOutput: "no such branch\n",
      });
    });

    it("gives bytes", async () => {
      const { output } = await provider.run(...call("greet"), { as: "bytes" });

      expect(output.constructor).toBe(Uint8Array);
      expect(new TextDecoder().decode(output)).toBe("héllo\nworld\r\nlast");
    });

    it("has no input by default", async () => {
      expect(await run("echo")).toMatchObject({ exitCode: 0, output: "" });
    });

    it("sends a content", async () => {
      expect(await run("echo", { input: { content: "b\na\n" } })).toMatchObject({
        output: "b\na\n",
      });
    });

    it("sends the pieces of a stream, text or bytes", async () => {
      const stream = streamOf<string | Uint8Array>("b\n", new TextEncoder().encode("a\n"));

      expect(await run("echo", { input: { stream } })).toMatchObject({ output: "b\na\n" });
    });

    it("writes the outputs to streams, and disposes of them", async () => {
      const [output, errorOutput] = [new RecordingStream(), new RecordingStream()];

      const result = await provider.run(...call("greet"), {
        output: { stream: output },
        errorOutput: { stream: errorOutput },
      });

      expect(result).toEqual({ exitCode: 0 });
      expect([output.text, errorOutput.text]).toEqual(["héllo\nworld\r\nlast", "careful"]);
      expect([output.disposals, errorOutput.disposals]).toEqual([1, 1]);
    });

    it("writes both outputs to one stream, disposed of once", async () => {
      const stream = new RecordingStream();

      await provider.run(...call("greet"), { output: { stream }, errorOutput: { stream } });

      expect(stream.text).toContain("careful");
      expect(stream.text).toHaveLength("héllo\nworld\r\nlast".length + "careful".length);
      expect(stream.disposals).toBe(1);
    });

    it("throws the error of a stream it writes to, and disposes of it", async () => {
      const stream = new FailingStream();

      await expect(run("serve", { output: { stream } })).rejects.toThrow("disk full");
      expect(stream.disposals).toBe(1);
    });

    it("throws the error of a stream it reads", async () => {
      const stream = (async function* () {
        yield "b\n";
        throw new Error("unplugged");
      })();

      await expect(run("serve", { input: { stream } })).rejects.toThrow("unplugged");
    });

    it("throws the error of a stream that can't be read twice", async () => {
      const stream: AsyncIterable<string> = {
        [Symbol.asyncIterator]: () => {
          throw new Error("already read");
        },
      };

      await expect(run("serve", { input: { stream } })).rejects.toThrow("already read");
    });

    it("refuses a piece that isn't text or bytes", async () => {
      const stream = streamOf(42 as unknown as string);

      await expect(run("serve", { input: { stream } })).rejects.toThrow(
        "A piece of the input must be a string or a Uint8Array",
      );
    });

    it("doesn't keep listening to its signal once it ended", async () => {
      const { signal } = new AbortController();
      const listeners = new Set<unknown>();
      const add = vi.spyOn(signal, "addEventListener").mockImplementation((_type, listener) => {
        listeners.add(listener);
      });
      vi.spyOn(signal, "removeEventListener").mockImplementation((type, listener) => {
        if (type === "abort") listeners.delete(listener);
      });
      await run("greet", { signal });

      expect(add).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(0);
    });

    it("ends with the reason of its signal", async () => {
      const controller = new AbortController();
      const stream = new RecordingStream();
      stream.write = async () => controller.abort(new Error("too slow"));

      await expect(run("serve", { output: { stream }, signal: controller.signal })).rejects.toThrow(
        "too slow",
      );
    });

    it("doesn't start with a signal already aborted, but disposes of its streams", async () => {
      const stream = new RecordingStream();
      const signal = AbortSignal.abort(new Error("too late"));

      await expect(run("greet", { output: { stream }, signal })).rejects.toThrow("too late");
      expect([stream.text, stream.disposals]).toEqual(["", 1]);
    });
  });

  describe("streamRun", () => {
    it("gives the outputs line by line", async () => {
      await using running = await provider.streamRun(...call("greet"), { as: "lines" });

      expect(await collect(running.output)).toEqual(["héllo", "world", "last"]);
      expect(await collect(running.errorOutput)).toEqual(["careful"]);
      expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    });

    it("gives the outputs as text by default, or bytes", async () => {
      await using asText = await provider.streamRun(...call("greet"));
      await using asBytes = await provider.streamRun(...call("greet"), { as: "bytes" });

      expect((await collect(asText.output)).join("")).toBe("héllo\nworld\r\nlast");
      expect(Buffer.concat(await collect(asBytes.output)).toString()).toBe("héllo\nworld\r\nlast");
    });

    it("never cuts a character in two, and gives invalid ones as U+FFFD", async () => {
      await using running = await provider.streamRun(...call("cut"));

      expect((await collect(running.output)).join("|")).toBe("a|é|\uFFFD");
    });

    it("gives lines that span several pieces", async () => {
      await using running = await provider.streamRun(...call("lines"), { as: "lines" });

      expect(await collect(running.output)).toEqual(["one", "", "two", "end"]);
    });

    it("waits for the end without its outputs being read, then still gives them", async () => {
      await using running = await provider.streamRun(...call("greet"));

      expect(await running.waitForExit()).toEqual({ exitCode: 0 });
      expect((await collect(running.errorOutput)).join("")).toBe("careful");
    });

    it("gives each output once", async () => {
      await using running = await provider.streamRun(...call("greet"));
      await collect(running.output);

      await expect(collect(running.output)).rejects.toThrow(
        "The output can be read once, and was already read",
      );
    });

    it("has no output that goes elsewhere", async () => {
      const stream = new RecordingStream();
      await using running = await provider.streamRun(...call("greet"), { output: { stream } });

      expect(running).not.toHaveProperty("output");
      expect((await collect(running.errorOutput)).join("")).toBe("careful");
      await running.waitForExit();
      expect(stream.disposals).toBe(1);
    });

    it("terminates the program it disposes of, while a loop reads it", async () => {
      const running = await provider.streamRun(...call("serve"));
      const pieces: string[] = [];
      for await (const piece of running.output) {
        pieces.push(piece);
        await running.dispose();
        await running.dispose();
      }

      expect(pieces).toEqual(["ready"]);
      expect(await running.waitForExit()).toEqual({ exitCode: 143 });
      await expect(collect(running.errorOutput)).rejects.toThrow("already disposed of");
    });

    it("forgets the outputs that nobody read, once it is disposed of", async () => {
      const running = await provider.streamRun(...call("greet"));
      await running.waitForExit();
      await running.dispose();

      await expect(collect(running.output)).rejects.toThrow("already disposed of");
      await expect(collect(running.errorOutput)).rejects.toThrow("already disposed of");
    });

    it("sends signals", async () => {
      await using running = await provider.streamRun(...call("reload"));
      const pieces: string[] = [];
      for await (const piece of running.output) {
        pieces.push(piece);
        if (piece === "ready") running.sendSignal("SIGHUP");
      }

      expect(pieces).toEqual(["ready", "reloaded"]);
      expect(await running.waitForExit()).toEqual({ exitCode: 0 });
      running.sendSignal("SIGKILL");
    });

    it("ends a program that expects no such signal", async () => {
      await using running = await provider.streamRun(...call("serve"));
      for await (const _ of running.output) running.sendSignal("SIGINT");

      expect(await running.waitForExit()).toEqual({ exitCode: 130 });
    });

    it("ends an input that never ends with the program", async () => {
      const stream = (async function* () {
        await new Promise(() => {});
        yield "";
      })();
      await using running = await provider.streamRun(...call("serve"), { input: { stream } });
      for await (const _ of running.output) running.sendSignal("SIGTERM");

      expect(await running.waitForExit()).toEqual({ exitCode: 143 });
    });

    it("throws the reason of its signal from its loops and waitForExit", async () => {
      const controller = new AbortController();
      const running = await provider.streamRun(...call("serve"), { signal: controller.signal });
      const loop = async (): Promise<void> => {
        for await (const _ of running.output) controller.abort(new Error("too slow"));
      };

      await expect(loop()).rejects.toThrow("too slow");
      await expect(running.waitForExit()).rejects.toThrow("too slow");
      await expect(running.dispose()).resolves.toBeUndefined();
    });
  });

  it("is not started when its signal was already aborted", async () => {
    const signal = AbortSignal.abort("late");

    await expect(provider.streamRun(...call("serve"), { signal })).rejects.toBe("late");
  });

  it("disposes of an output that nobody read", async () => {
    await using running = await provider.streamRun(...call("greet"));
    await running.output.dispose();

    await expect(collect(running.output)).rejects.toThrow(
      "The output can be read once, and was already disposed of",
    );
    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
  });

  it("disposes of an output while it is read", async () => {
    await using running = await provider.streamRun(...call("serve"));
    let pieces = 0;
    for await (const _ of running.output) {
      pieces++;
      void running.output.dispose();
    }

    expect(pieces).toBe(1);
  });

  it("ends a loop that waits for the output disposed of", async () => {
    await using running = await provider.streamRun(...call("serve"));
    const loop = running.output[Symbol.asyncIterator]();
    await loop.next();
    const waiting = loop.next();
    await running.output.dispose();

    expect((await waiting).done).toBe(true);
  });

  it.each<[string, unknown[]]>([
    ["The program must be a string that isn't empty", [""]],
    ["The program must be a string that isn't empty", ["a\0b"]],
    ["The program must be a string that isn't empty", [undefined]],
    ["The arguments must be an array of strings", ["a", "b"]],
    ["The arguments must be strings, not 42", ["a", [42]]],
    ["The arguments must be strings", ["a", ["b\0"]]],
    ["The options must be an object, not null", ["a", [], null]],
    ['The option as must be "text" or "bytes", not "lines"', ["a", [], { as: "lines" }]],
    ["The option currentDirectory must be", ["a", [], { currentDirectory: "" }]],
    [
      'The option input must be one of { content }, { path }, { stream }, not "in.txt"',
      ["a", [], { input: "in.txt" }],
    ],
    ["not null", ["a", [], { input: null }]],
    ["not none", ["a", [], { input: {} }]],
    ["not content and path", ["a", [], { input: { content: "a", path: "b" } }]],
    ["The input's content must be a string or", ["a", [], { input: { content: 1 } }]],
    ["The input's path must be", ["a", [], { input: { path: 1 } }]],
    ["The input's stream must be an AsyncIterable", ["a", [], { input: { stream: ["a"] } }]],
    ["The option output must be one of { path }, { stream }", ["a", [], { output: 1 }]],
    ["The errorOutput's path must be", ["a", [], { errorOutput: { path: "" } }]],
    [
      `The output's whenExists must be "append", "replace" or "throw", not "keep"`,
      ["a", [], { output: { path: "a", whenExists: "keep" } }],
    ],
    [
      "The output's whenExists is for a path",
      ["a", [], { output: { stream: new RecordingStream(), whenExists: "append" } }],
    ],
    ["The output's stream must have write()", ["a", [], { output: { stream: {} } }]],
    [
      'The outputs to the same path "a" must have the same whenExists',
      ["a", [], { output: { path: "a" }, errorOutput: { path: "a", whenExists: "replace" } }],
    ],
    ["The option environmentVariables must be", ["a", [], { environmentVariables: "A=1" }]],
    [
      "The environment variable A must be a string, not 1",
      ["a", [], { environmentVariables: { A: 1 } }],
    ],
    ["The option signal must be an AbortSignal", ["a", [], { signal: {} }]],
  ])("throws a TypeError: %s", async (message, args) => {
    const call = provider.run as unknown as (...args: unknown[]) => Promise<unknown>;

    const error: unknown = await call(...args).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(message);
  });

  it("throws from streamRun too for a call that makes no sense", async () => {
    await expect(provider.streamRun("")).rejects.toThrow(TypeError);
  });

  it("refuses to send what isn't a signal", async () => {
    await using running = await provider.streamRun(...call("serve"));

    expect(() => running.sendSignal("SIGSTOP" as "SIGTERM")).toThrow(
      'The signal must be "SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGUSR1" or "SIGUSR2", not "SIGSTOP"',
    );
  });
});

const PRINT_ARGS = script(
  "process.stdout.write(process.argv.slice(1).join())",
  "--",
  "--port",
  "80",
);

describe.each<[string, () => IProcessProvider]>([
  ["native", () => createNativeProcess(NODE, PRINT_ARGS).asNative().create()],
  [
    "arranged",
    () =>
      createArrangedProcess(NODE, PRINT_ARGS)
        .asArranged((arrange) => arrange.withFixedRun({ output: "--port,80" }))
        .create(),
  ],
])("one program already configured, %s", (_mode, create) => {
  const process = create();

  it("tells its program and its arguments", () => {
    expect(process.program).toBe(NODE);
    expect(process.args).toEqual(PRINT_ARGS);
    expect(Object.isFrozen(process)).toBe(true);
    expect(Object.isFrozen(process.args)).toBe(true);
  });

  it("runs with them, each time", async () => {
    const expected = { exitCode: 0, output: "--port,80", errorOutput: "" };

    expect(await process.run()).toEqual(expected);
    expect(await process.run({ as: "text" })).toEqual(expected);
  });

  it("can be followed, with the options of a call", async () => {
    const stream = new RecordingStream();
    await using running = await process.streamRun({ as: "lines", errorOutput: { stream } });

    expect(await collect(running.output)).toEqual(["--port,80"]);
    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    expect(stream.disposals).toBe(1);
  });

  it.each<[string, unknown]>([
    ["The options must be an object, not null", null],
    ["The arguments are given to createProcessProvider(), not to each call", ["--port", "81"]],
    [
      "The currentDirectory is given to createProcessProvider(), not to each call",
      { currentDirectory: "/" },
    ],
    [
      "The environmentVariables is given to createProcessProvider(), not to each call",
      { environmentVariables: {} },
    ],
    ["The option signal must be an AbortSignal", { signal: {} }],
  ])("throws a TypeError: %s", async (message, options) => {
    const calls = [process.run, process.streamRun] as ((options: unknown) => Promise<unknown>)[];
    for (const call of calls) {
      const error: unknown = await call(options).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toContain(message);
    }
  });
});

describe.each([
  ["native", createNativeProcess],
  ["arranged", createArrangedProcess],
])("the declaration of one program, %s", (_mode, create) => {
  it.each<[string, unknown[]]>([
    ["The program must be a string that isn't empty", [""]],
    ["The arguments must be an array of strings", ["a", "b"]],
    ["The arguments must be strings, not 42", ["a", [42]]],
  ])("throws a TypeError: %s", (message, args) => {
    const declare = (): unknown => (create as (...args: unknown[]) => unknown)(...args);

    expect(declare).toThrow(TypeError);
    expect(declare).toThrow(message);
  });

  it("copies the arguments", () => {
    const args = ["a"];
    const builder = create("tool", args);
    args.push("b");
    const provider =
      "asNative" in builder
        ? builder.asNative().create()
        : builder.asArranged((arrange) => arrange.withFixedRun({})).create();

    expect(provider.args).toEqual(["a"]);
  });
});
