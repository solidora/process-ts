import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { createProcessProvider, createProcessRunnerProvider } from "../src/index.ts";
import { type IEndDelays, NativeHost } from "../src/native-host.ts";
import type { ICurrentNodeModules, INodeModules } from "../src/node-modules.ts";
import {
  createNativeCurrentProvider,
  createNativeProcessProvider,
  createNativeRunnerProvider,
} from "../src/native-builder.ts";
import { createRunnerProvider } from "../src/process-provider.ts";
import { collect, createDirectory, FailingStream, NODE, script } from "./helpers.ts";

const node: INodeModules & ICurrentNodeModules = { childProcess, fs, os, process };
const provider = createProcessRunnerProvider().asNative().create();
const { run, streamRun } = provider;

/** The provider with some of its Node modules replaced. */
const withNode = (modules: Partial<INodeModules>) =>
  createNativeRunnerProvider({ ...node, ...modules } as typeof node)
    .asNative()
    .create();

/** Deno 1 and Bun 1.1 can't give files to programs: the provider then reads and writes them. */
const deno1 = withNode({
  process: { ...process, versions: { ...process.versions, deno: "1.43.0" } },
});

/** The provider, and the programs it started. */
function watchPrograms(delays?: IEndDelays) {
  const started: childProcess.ChildProcess[] = [];
  const kills: unknown[] = [];
  const spawn = vi.fn((program: string, args: string[], options: childProcess.SpawnOptions) => {
    const child = childProcess.spawn(program, args, options);
    vi.spyOn(child, "kill").mockImplementation((signal) => {
      kills.push(signal);
      return childProcess.ChildProcess.prototype.kill.call(child, signal);
    });
    started.push(child);
    return child;
  });
  const watched = { ...node, childProcess: { spawn: spawn as never } };
  return { ...createRunnerProvider(new NativeHost(watched, delays)), spawn, started, kills };
}

/** Files, with how many of them are open. */
function watchFiles() {
  const opened = new Set<number>();
  const files = {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const descriptor = fs.openSync(...args);
      opened.add(descriptor);
      return descriptor;
    },
    closeSync: (descriptor: number) => {
      opened.delete(descriptor);
      fs.closeSync(descriptor);
    },
  };
  return { files, opened };
}

const errorWith = (code: string): Error => Object.assign(new Error(code), { code });

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const ECHO = script("process.stdin.pipe(process.stdout)");
const PRINT = script(`process.stdout.write("out"); process.stderr.write("err")`);

describe("the start of a program", () => {
  it("runs in the current directory given", async () => {
    const directory = createDirectory();

    const { output } = await run(NODE, script("process.stdout.write(process.cwd())"), {
      currentDirectory: directory,
    });

    expect(output).toBe(fs.realpathSync(directory));
  });

  it("adds environment variables to the current ones", async () => {
    const code = "process.stdout.write(process.env.ADDED + ' ' + (process.env.PATH !== undefined))";

    const { output } = await run(NODE, script(code), { environmentVariables: { ADDED: "yes" } });

    expect(output).toBe("yes true");
  });

  it("replaces a variable of Windows whatever its case", async () => {
    const env = { Path: "old", Kept: "kept" };
    let given: unknown;
    const spawn = ((_program: string, _args: string[], options: childProcess.SpawnOptions) => {
      given = options.env;
      return childProcess.spawn(NODE, ["--version"]);
    }) as typeof childProcess.spawn;
    const windows = withNode({
      childProcess: { spawn },
      process: { env, platform: "win32", versions: process.versions },
    });

    await windows.run("a", [], { environmentVariables: { PATH: "new" } });

    expect(given).toEqual({ PATH: "new", Kept: "kept" });
  });

  it.each([
    ["linux", { PATH: "new" }, { Path: "old", PATH: "new" }],
    ["win32", undefined, { Path: "old" }],
  ] as const)("keeps the other variables on %s", async (platform, added, expected) => {
    const { spawn } = watchPrograms();
    spawn.mockImplementation(() => childProcess.spawn(NODE, ["--version"]));
    const { run } = withNode({
      childProcess: { spawn: spawn as never },
      process: { env: { Path: "old" }, platform, versions: process.versions },
    });
    await run("a", [], added === undefined ? {} : { environmentVariables: added });

    expect(spawn.mock.calls[0][2].env).toEqual(expected);
  });

  it("gives the arguments as they are, without a shell", async () => {
    const args = ["$HOME", "a b", "*", "; ls", '"'];

    const { output } = await run(
      NODE,
      script("process.stdout.write(JSON.stringify(process.argv.slice(1)))", "--", ...args),
    );

    expect(JSON.parse(output)).toEqual(args);
  });

  it("throws a ProcessError for a program that doesn't exist", async () => {
    await expect(run("solidora-no-such-program")).rejects.toMatchObject({
      name: "ProcessError",
      message: `"solidora-no-such-program" can't be started: programNotFound`,
      reason: "programNotFound",
      program: "solidora-no-such-program",
      cause: { code: "ENOENT" },
    });
  });

  it("never signals the current program in the place of one that can't start", async () => {
    const { streamRun, kills } = watchPrograms();
    const controller = new AbortController();
    const starting = streamRun("solidora-no-such-program", [], { signal: controller.signal });
    controller.abort(new Error("too slow"));
    await expect(starting).rejects.toThrow("too slow");

    // Without a pid, Node would signal its own group.
    expect(kills).toEqual([]);
  });

  it("shows no window, and has no input it isn't given", async () => {
    const { run, spawn } = watchPrograms();
    await run(NODE, ["--version"]);

    expect(spawn.mock.calls[0][2]).toMatchObject({
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  });

  it.each([
    ["ENOENT", "programNotFound"],
    ["ENOTDIR", "programNotFound"],
    ["EACCES", "permissionDenied"],
    ["EPERM", "permissionDenied"],
    ["EMFILE", "other"],
  ])("reads the code %s of the system as %s", async (code, reason) => {
    const spawn = (): never => {
      throw errorWith(code);
    };

    await expect(withNode({ childProcess: { spawn } }).run("a")).rejects.toMatchObject({ reason });
  });

  it.each([
    ["ENOENT", "fileNotFound"],
    ["ENOTDIR", "fileNotFound"],
    ["EEXIST", "fileAlreadyExists"],
    ["EACCES", "permissionDenied"],
    ["EPERM", "permissionDenied"],
    ["EMFILE", "other"],
  ])("reads the code %s of a file as %s", async (code, reason) => {
    const openSync = (): never => {
      throw errorWith(code);
    };

    await expect(
      withNode({ fs: { ...fs, openSync } }).run("a", [], { input: { path: "b" } }),
    ).rejects.toMatchObject({ reason });
  });

  it.each<[Partial<Record<"bun" | "deno", string>>, "number" | "string"]>([
    [{}, "number"],
    [{ deno: "1.43.0" }, "string"],
    [{ deno: "2.1.0" }, "number"],
    [{ deno: "10.0.0" }, "number"],
    [{ bun: "1.1.27" }, "string"],
    [{ bun: "1.2.0" }, "number"],
    [{ bun: "1.10.0" }, "number"],
  ])("gives the open files to the program, unless on %j", async (versions, given) => {
    const { spawn } = watchPrograms();
    const process_ = { ...process, versions: { ...process.versions, ...versions } };
    const { run } = withNode({ childProcess: { spawn: spawn as never }, process: process_ });
    await run(NODE, PRINT, { output: { path: join(createDirectory(), "out") } });

    const { stdio } = spawn.mock.calls[0][2];
    expect(typeof (stdio as unknown[])[1]).toBe(given);
  });

  it("throws it from streamRun, which waits for the start", async () => {
    const starting = streamRun("solidora-no-such-program", [], { input: { content: "a" } });

    await expect(starting).rejects.toMatchObject({ reason: "programNotFound" });
  });

  it("tells a missing current directory from a missing program", async () => {
    const currentDirectory = join(createDirectory(), "missing");

    await expect(run(NODE, [], { currentDirectory })).rejects.toMatchObject({
      reason: "currentDirectoryNotFound",
      message: `"${NODE}" can't be started: currentDirectoryNotFound ("${currentDirectory}")`,
    });
  });

  it("tells a missing program, even with a current directory that exists", async () => {
    const currentDirectory = createDirectory();

    await expect(run("solidora-no-such-program", [], { currentDirectory })).rejects.toMatchObject({
      reason: "programNotFound",
    });
  });

  it("tells a program that can't be executed", async () => {
    const program = join(createDirectory(), "notes.txt");
    fs.writeFileSync(program, "");

    await expect(run(program)).rejects.toMatchObject({ reason: "permissionDenied" });
  });

  it.each([
    ["E2BIG", "a", "other"],
    ["ERR_INVALID_ARG_TYPE", "a", "programNotFound"],
    ["ERR_INVALID_ARG_TYPE", "/no/such/program", "programNotFound"],
    ["ERR_INVALID_ARG_TYPE", NODE, "permissionDenied"],
  ])("reads the %s that spawn throws for %s", async (code, program, reason) => {
    const cause = Object.assign(new Error(code), { code });
    const spawn = (): never => {
      throw cause;
    };

    await expect(withNode({ childProcess: { spawn } }).run(program)).rejects.toMatchObject({
      reason,
      cause,
    });
  });

  it("can't be built where there is no node:child_process", () => {
    const browser = { ...node, childProcess: {} } as typeof node;
    const builders = [
      createNativeProcessProvider(browser, { program: "a", args: [], configuration: {} as never }),
      createNativeRunnerProvider(browser),
      createNativeCurrentProvider(browser),
    ];

    for (const builder of builders) {
      expect(() => builder.asNative().create()).toThrow(TypeError);
      expect(() => builder.asNative().create()).toThrow("needs node:child_process");
    }
  });
});

describe.each([
  ["given to the program", provider],
  ["given piece by piece", deno1],
])("files, %s", (_way, { run }) => {
  it("reads the input from a path", async () => {
    const path = join(createDirectory(), "in.txt");
    fs.writeFileSync(path, "b\na\n");

    expect(await run(NODE, ECHO, { input: { path } })).toMatchObject({ output: "b\na\n" });
  });

  it("appends an output by default, or replaces the content", async () => {
    const directory = createDirectory();
    const [output, errorOutput] = [join(directory, "out"), join(directory, "err")];
    fs.writeFileSync(output, "before ");
    fs.writeFileSync(errorOutput, "before ");

    const result = await run(NODE, PRINT, {
      output: { path: output },
      errorOutput: { path: errorOutput, whenExists: "replace" },
    });

    expect(result).toEqual({ exitCode: 0 });
    expect(fs.readFileSync(output, "utf8")).toBe("before out");
    expect(fs.readFileSync(errorOutput, "utf8")).toBe("err");
  });

  it("writes both outputs to one path", async () => {
    const path = join(createDirectory(), "log");

    await run(NODE, PRINT, {
      output: { path, whenExists: "replace" },
      errorOutput: { path, whenExists: "replace" },
    });

    expect(fs.readFileSync(path, "utf8")).toHaveLength("outerr".length);
  });

  it("doesn't start when a file can't be opened, and closes the others", async () => {
    const directory = createDirectory();
    const existing = join(directory, "existing");
    fs.writeFileSync(existing, "kept");
    const missing = join(directory, "missing", "file");

    await expect(run(NODE, ECHO, { input: { path: missing } })).rejects.toMatchObject({
      reason: "fileNotFound",
      message: expect.stringContaining(missing),
    });
    await expect(
      run(NODE, PRINT, {
        output: { path: existing },
        errorOutput: { path: join(directory, "..", "missing", "file") },
      }),
    ).rejects.toMatchObject({ reason: "fileNotFound" });
    await expect(
      run(NODE, PRINT, { output: { path: existing, whenExists: "throw" } }),
    ).rejects.toMatchObject({ reason: "fileAlreadyExists", program: NODE });
    await expect(run(NODE, PRINT, { output: { path: directory } })).rejects.toMatchObject({
      reason: "other",
      cause: { code: "EISDIR" },
    });
    expect(fs.readFileSync(existing, "utf8")).toBe("kept");
  });
});

it.each([
  ["given to the program", process.versions],
  ["given piece by piece", { ...process.versions, deno: "1.43.0" }],
])("closes every file it opened, %s", async (_way, versions) => {
  const { files, opened } = watchFiles();
  const { run } = withNode({ fs: files, process: { ...process, versions } });
  const path = join(createDirectory(), "log");
  fs.writeFileSync(path, "");
  const options = { input: { path }, output: { path } };
  await run(NODE, ECHO, options);
  expect(opened.size).toBe(0);

  await run("solidora-no-such-program", [], options).catch(() => {});
  expect(opened.size).toBe(0);

  const missing = { path: join(path, "missing") };
  await run(NODE, ECHO, { ...options, errorOutput: missing }).catch(() => {});
  expect(opened.size).toBe(0);
});

it("writes all of a piece that a file only takes in several times", async () => {
  const writeSync = ((descriptor: number, bytes: Uint8Array) =>
    fs.writeSync(descriptor, bytes.subarray(0, 2))) as typeof fs.writeSync;
  const { run } = withNode({
    fs: { ...fs, writeSync },
    process: { ...process, versions: { ...process.versions, deno: "1.43.0" } },
  });
  const path = join(createDirectory(), "out");
  await run(NODE, script(`process.stdout.write("12345")`), { output: { path } });

  expect(fs.readFileSync(path, "utf8")).toBe("12345");
});

it("reads the error of Deno 1 for a file that exists", async () => {
  const openSync = (): never => {
    throw new Error("EEXIST: file already exists, open 'a'");
  };

  await expect(
    withNode({ fs: { ...fs, openSync } }).run(NODE, [], { output: { path: "a" } }),
  ).rejects.toMatchObject({ reason: "fileAlreadyExists" });
});

describe("a running program", () => {
  it("waits while a loop is slower than it, but loses nothing", async () => {
    const size = 1_000_000;
    const running = await streamRun(NODE, script(`process.stdout.write("a".repeat(${size}))`), {
      as: "bytes",
    });
    let length = 0;
    for await (const piece of running.output) {
      if (length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      length += piece.length;
    }

    expect(length).toBe(size);
  });

  it("makes the program wait for a slow loop, until its end is waited for", async () => {
    const { streamRun, started } = watchPrograms();
    const running = await streamRun(NODE, script(`process.stdout.write("a".repeat(1e6))`));
    const loop = running.output[Symbol.asyncIterator]();
    await loop.next();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { stdout } = started[0];
    expect(stdout?.isPaused()).toBe(true);

    await running.waitForExit();
    expect(stdout?.isPaused()).toBe(false);
    await loop.return?.();
  });

  it("never makes a program wait whose output is collected", async () => {
    const { run, started } = watchPrograms();
    const running = run(NODE, script(`process.stdout.write("a".repeat(1e6))`));
    const pause = vi.spyOn(
      started[0].stdout as NonNullable<childProcess.ChildProcess["stdout"]>,
      "pause",
    );

    expect((await running).output).toHaveLength(1e6);
    expect(pause).not.toHaveBeenCalled();
  });

  it("isn't signalled once it ended", async () => {
    const { streamRun, kills } = watchPrograms();
    const running = await streamRun(NODE, PRINT);
    await running.waitForExit();
    running.sendSignal("SIGTERM");
    await running.dispose();

    expect(kills).toEqual([]);
  });

  it("is asked to end once, and disposed of when it did", async () => {
    const { streamRun, started, kills } = watchPrograms();
    const controller = new AbortController();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const running = await streamRun("sleep", ["20"], { signal: controller.signal });
    controller.abort();
    await running.dispose();

    expect(started[0].signalCode).toBe("SIGTERM");
    expect(kills).toEqual(["SIGTERM"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is waited for with all the programs that hold its outputs, unless disposed of", async () => {
    const { run } = watchPrograms({ kill: 5_000, release: 0 });

    const { output } = await run("sh", ["-c", "(sleep 0.2; printf late) & printf now"]);

    expect(output).toBe("nowlate");
  });

  it.each(["output", "errorOutput"] as const)(
    "is released from the programs it started when only its %s isn't a file",
    async (kept) => {
      const file = { path: join(createDirectory(), "file") };
      const running = await watchPrograms({ kill: 5_000, release: 0 }).streamRun(
        "sh",
        ["-c", "sleep 2 & exit 3"],
        kept === "output" ? { errorOutput: file } : { output: file },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      await running.dispose();

      expect(await running.waitForExit()).toEqual({ exitCode: 3 });
    },
  );

  it("isn't blocked by a loop that stopped, or an output nobody reads", async () => {
    const code = `process.stdout.write("a".repeat(1e6)); process.stderr.write("b".repeat(1e6))`;
    const running = await streamRun(NODE, script(code));
    for await (const _ of running.output) break;

    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    expect((await collect(running.errorOutput)).join("")).toHaveLength(1e6);
  });

  it("isn't blocked by a slow loop once its end is waited for", async () => {
    const running = await streamRun(NODE, script(`process.stdout.write("a".repeat(1e6))`));
    const loop = running.output[Symbol.asyncIterator]();
    await loop.next();

    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    await loop.return?.();
  });

  it("can stop reading its input early", async () => {
    let isClosed = false;
    const stream = (async function* () {
      try {
        for (;;) yield "a".repeat(100_000);
      } finally {
        isClosed = true;
      }
    })();

    expect(await run(NODE, script("process.exit(4)"), { input: { stream } })).toMatchObject({
      exitCode: 4,
    });
    expect(isClosed).toBe(true);
  });

  it("ignores what goes wrong when it closes an input it doesn't need", async () => {
    const stream: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: "a".repeat(100_000) }),
        return: () => Promise.reject(new Error("already closed")),
      }),
    };

    expect(await run(NODE, [...script("process.exit(4)")], { input: { stream } })).toMatchObject({
      exitCode: 4,
    });
  });

  it("disposes of the input, and tells what goes wrong there", async () => {
    const stream = {
      async *[Symbol.asyncIterator]() {
        yield "a";
      },
      dispose: () => Promise.reject(new Error("already closed")),
      [Symbol.asyncDispose]: async () => {},
    };

    await expect(run(NODE, ECHO, { input: { stream } })).rejects.toThrow("already closed");
  });

  it("stops at the first error of a stream it writes to", async () => {
    const stream = new FailingStream();

    await expect(run(NODE, PRINT, { output: { stream }, errorOutput: { stream } })).rejects.toThrow(
      "disk full",
    );
  });

  it("is forced to end when it ignores SIGTERM", async () => {
    const { streamRun } = createRunnerProvider(new NativeHost(node, { kill: 50, release: 0 }));
    const running = await streamRun(
      NODE,
      script(
        `process.on("SIGTERM", () => {}); process.stdout.write("ready"); setInterval(() => {}, 1000)`,
      ),
    );
    for await (const _ of running.output) await running.dispose();

    expect(await running.waitForExit()).toEqual({ exitCode: 137 });
  });

  it("ignores an error that doesn't come from its start", async () => {
    const spawn = ((program: string, args: string[], options: childProcess.SpawnOptions) => {
      const child = childProcess.spawn(program, args, options);
      child.once("spawn", () => child.emit("error", new Error("kill EPERM")));
      return child;
    }) as typeof childProcess.spawn;

    expect(await withNode({ childProcess: { spawn } }).run(NODE, PRINT)).toMatchObject({
      exitCode: 0,
    });
  });

  it("doesn't wait for the programs it started, once it is disposed of", async () => {
    const child = `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit" })`;
    const before = `const child = ${child}; process.stdout.write(String(child.pid))`;
    const [ends, stays] = [
      await streamRun(NODE, script(`${before}; child.unref()`)),
      await streamRun(NODE, script(before)),
    ];
    for (const running of [ends, stays]) {
      const pids: number[] = [];
      for await (const piece of running.output) {
        pids.push(Number(piece));
        break;
      }
      // The first one has the time to end: only the program that it started is left.
      if (running === ends) await new Promise((resolve) => setTimeout(resolve, 200));
      await running.dispose();

      expect(isAlive(pids[0])).toBe(true);
      process.kill(pids[0]);
    }
  });
});

describe("one program already configured", () => {
  it("has its current directory and its environment variables", async () => {
    const directory = createDirectory();
    const environmentVariables = { ADDED: "yes" };
    const code = "process.stdout.write(process.cwd() + ' ' + process.env.ADDED)";
    const builder = createProcessProvider(NODE, script(code), {
      currentDirectory: directory,
      environmentVariables,
    });
    environmentVariables.ADDED = "changed";

    const { output } = await builder.asNative().create().run();

    expect(output).toBe(`${fs.realpathSync(directory)} yes`);
  });

  it.each<[string, unknown]>([
    ["The configuration must be an object, not null", null],
    ["The option currentDirectory must be", { currentDirectory: "" }],
    ["The environment variable A must be a string, not 1", { environmentVariables: { A: 1 } }],
  ])("throws a TypeError: %s", (message, configuration) => {
    const declare = (): unknown => createProcessProvider("a", [], configuration as object);

    expect(declare).toThrow(TypeError);
    expect(declare).toThrow(message);
  });
});
