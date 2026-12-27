import type { ChildProcess, StdioOptions } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import {
  type IPathTarget,
  type IPieceSink,
  type IProcessHost,
  type IProgramInput,
  type IStartedProgram,
  type IStartRequest,
  neverStarted,
} from "./host.ts";
import { toStartError } from "./native-errors.ts";
import { FileSink, NativeFiles } from "./native-files.ts";
import type { INodeModules } from "./node-modules.ts";
import type { ProcessSignal } from "./types.ts";

/** How long the end of a program is waited for, in milliseconds. */
export interface IEndDelays {
  /** Between asking it to end and forcing it to. */
  readonly kill: number;
  /** Between its end and that of its outputs, which programs it started may keep open. */
  readonly release: number;
}

/** What the documentation of `dispose` says. */
const END_DELAYS: IEndDelays = { kill: 5_000, release: 200 };

/** Sends each piece of `stream` to `sink`, as fast as it takes them. */
function pump(stream: Readable | null, sink: IPieceSink): void {
  stream?.on("data", (chunk: Uint8Array) => {
    const taken = sink.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    if (taken === undefined) return;
    stream.pause();
    void taken.then(() => stream.resume());
  });
}

const toInput = (stdin: Writable): IProgramInput => ({
  write: (bytes) =>
    new Promise((resolve) => {
      stdin.write(bytes, (error) => resolve(!error));
    }),
  end: () => {
    stdin.end();
  },
});

/** A program of the system, started. */
class NativeProgram implements IStartedProgram {
  readonly input: IProgramInput | undefined;
  readonly started: Promise<boolean>;
  readonly exit: Promise<number>;
  readonly #child: ChildProcess;
  readonly #delays: IEndDelays;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #terminated = false;
  #exited = false;

  constructor(
    child: ChildProcess,
    delays: IEndDelays,
    signals: Readonly<Record<string, number>>,
    toError: (cause: unknown) => unknown,
  ) {
    this.#child = child;
    this.#delays = delays;
    // A program that ends before it read everything is no error.
    child.stdin?.on("error", () => {});
    this.input = child.stdin === null ? undefined : toInput(child.stdin);
    this.started = new Promise((resolve) => {
      child.on("spawn", () => resolve(true));
      // Of a program that runs, it would come after "spawn", and so change nothing.
      child.on("error", () => resolve(false));
    });
    this.exit = new Promise((resolve, reject) => {
      child.on("error", (error) => {
        if (child.pid === undefined) reject(toError(error));
      });
      child.on("exit", () => this.#onExit());
      child.on("close", (code, signal) => {
        clearTimeout(this.#timer);
        resolve(code ?? 128 + signals[signal as string]);
      });
    });
  }

  sendSignal(signal: ProcessSignal): void {
    // Without a pid, it couldn't start: Node would then signal the current program and its group.
    if (!this.#exited && this.#child.pid !== undefined) this.#child.kill(signal);
  }

  terminate(): void {
    if (this.#terminated) return;
    this.#terminated = true;
    if (this.#exited) {
      this.#release();
      return;
    }
    this.sendSignal("SIGTERM");
    this.#timer = setTimeout(() => this.sendSignal("SIGKILL"), this.#delays.kill);
  }

  #onExit(): void {
    this.#exited = true;
    clearTimeout(this.#timer);
    if (this.#terminated) this.#release();
  }

  /** Stops waiting for the programs that it started, and that still hold its outputs. */
  #release(): void {
    this.#timer = setTimeout(() => {
      this.#child.stdout?.destroy();
      this.#child.stderr?.destroy();
    }, this.#delays.release);
  }
}

/** The environment of a program: the current one, and `variables` in the place of the same names. */
function mergeVariables(
  { env, platform }: INodeModules["process"],
  variables: Readonly<Record<string, string>> | undefined,
): Record<string, string | undefined> {
  if (variables === undefined || platform !== "win32") return { ...env, ...variables };
  // Windows ignores the case of names: PATH must replace Path, not come next to it.
  const replaced = new Set(Object.keys(variables).map((name) => name.toUpperCase()));
  const kept = Object.entries(env).filter(([name]) => !replaced.has(name.toUpperCase()));
  return { ...Object.fromEntries(kept), ...variables };
}

/** What each standard stream of the program is: an open file, a pipe to here, or nothing. */
const toStdio = (input: IStartRequest["input"], files: Partial<NativeFiles>): StdioOptions => [
  files.input ?? (input === "fed" ? "pipe" : "ignore"),
  files.output ?? "pipe",
  files.errorOutput ?? "pipe",
];

/**
 * Whether an open file can be given to a program. Deno 1 refuses to. Bun 1.1 closes the file a
 * second time later, and by then its descriptor may be that of another one.
 */
const canGiveFiles = ({ bun = "", deno = "" }: INodeModules["process"]["versions"]): boolean =>
  !deno.startsWith("1.") && !bun.startsWith("1.1.");

/** By its path: Deno 1 can't read a descriptor either. Whole in memory, only there. */
function feedFile({ input }: IStartedProgram, fs: INodeModules["fs"], path: string): void {
  void input?.write(fs.readFileSync(path));
  input?.end();
}

/** Runs the programs of the system. */
export class NativeHost implements IProcessHost {
  readonly #node: INodeModules;
  readonly #delays: IEndDelays;
  readonly #givesFiles: boolean;

  constructor(node: INodeModules, delays: IEndDelays = END_DELAYS) {
    this.#node = node;
    this.#delays = delays;
    this.#givesFiles = canGiveFiles(node.process.versions);
  }

  start(request: IStartRequest): IStartedProgram {
    let files: NativeFiles;
    try {
      files = new NativeFiles(this.#node.fs, request);
    } catch (error) {
      return neverStarted(error);
    }
    if (this.#givesFiles) {
      const program = this.#spawn(request, files);
      files.close();
      return program;
    }
    const program = this.#spawnThroughPipes(request, files);
    const close = (): void => files.close();
    program.exit.then(close, close);
    return program;
  }

  #spawn(request: IStartRequest, files: Partial<NativeFiles>): IStartedProgram {
    const { childProcess, fs, os, process } = this.#node;
    const { program, args, currentDirectory, environmentVariables } = request;
    const toError = (cause: unknown): unknown => toStartError(fs, request, cause);
    try {
      const child = childProcess.spawn(program, args, {
        cwd: currentDirectory,
        env: mergeVariables(process, environmentVariables),
        stdio: toStdio(request.input, files),
        windowsHide: true,
      });
      // The outputs that go to a file have no stream here.
      pump(child.stdout, request.output as IPieceSink);
      pump(child.stderr, request.errorOutput as IPieceSink);
      return new NativeProgram(child, this.#delays, os.constants.signals, toError);
    } catch (error) {
      return neverStarted(toError(error));
    }
  }

  #spawnThroughPipes(request: IStartRequest, files: NativeFiles): IStartedProgram {
    const { fs } = this.#node;
    const toSink = (target: IPathTarget | IPieceSink, descriptor?: number) =>
      descriptor === undefined ? target : new FileSink(fs, descriptor);
    const program = this.#spawn(
      {
        ...request,
        input: files.input === undefined ? request.input : "fed",
        output: toSink(request.output, files.output),
        errorOutput: toSink(request.errorOutput, files.errorOutput),
      },
      {},
    );
    if (typeof request.input === "object") feedFile(program, fs, request.input.path);
    return program;
  }
}
