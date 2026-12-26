# @solidora/process

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz_small.svg)](https://stackblitz.com/github/solidora/process-ts/tree/main/playground)
[![npm](https://img.shields.io/npm/v/@solidora%2Fprocess.svg?cacheSeconds=43200)](https://npmx.dev/package/@solidora/process)
[![jsr](https://img.shields.io/jsr/v/@solidora/process?cacheSeconds=43200)](https://jsr.io/@solidora/process)
[![license](https://img.shields.io/npm/l/@solidora/process?cacheSeconds=43200)](https://github.com/solidora/process-ts/blob/main/LICENSE)

<p align="center">
  <a href="https://solidora.github.io"><img alt="Solidora" src="https://solidora.github.io/solidora-mark.svg" height="128"></a>
</p>

`@solidora/process` makes running programs an injectable dependency. Code that needs `git` or `sort` receives a provider instead of importing `node:child_process`. The system's programs in production. In tests, only the programs you declare: what they print, how they end, and what they wait for. The program your code runs in is there too, as `current`: its arguments, input, outputs, signals and exit.

ESM and CommonJS, tree-shakable, for Node, Deno and Bun. The deterministic provider also runs in browsers and Workers.

**`@solidora/process` is still in a PRE-MAJOR version and subject to BREAKING CHANGES; use it with caution!**

## Install

```bash
npm install @solidora/process
```

```bash
deno add jsr:@solidora/process
```

## Quick start

```ts
import { createProcessProvider, type IProcessRunner } from "@solidora/process";

async function readBranch(process: IProcessRunner): Promise<string> {
  const { exitCode, output, errorOutput } = await process.run("git", ["branch", "--show-current"]);
  if (exitCode !== 0) throw new Error(errorOutput);
  return output.trim();
}

const process = createProcessProvider().asNative().create();
await readBranch(process);
```

In tests, declare the program:

```ts
import { createProcessProvider } from "@solidora/process/deterministic";

const process = createProcessProvider()
  .asArranged((arrange) =>
    arrange.forProcess("git", (git) => git.withFixedRun({ output: "main\n" })),
  )
  .create();
expect(await readBranch(process)).toBe("main");
```

## Running a program

`run(program, args, options)` waits for the end of the program, and gives `{ exitCode, output, errorOutput }`.

- There is no shell: the arguments reach the program exactly as given, and `*`, `|` or `$HOME` mean nothing special.
- Any exit code is a result, not an error. A program ended by a signal gives 128 + the number of the signal, as in a shell.

| Option                  | What it does                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `input`                 | What the program reads: `{ content }`, `{ path }` or `{ stream }`. Default: nothing       |
| `output`, `errorOutput` | Where what it prints goes: `{ path, whenExists }` or `{ stream }`. Default: in the result |
| `as`                    | The format of the outputs in the result: `"text"` (default) or `"bytes"`                  |
| `currentDirectory`      | Where the program runs                                                                    |
| `environmentVariables`  | Added to the current ones                                                                 |
| `signal`                | An `AbortSignal` that terminates the program                                              |

An output sent elsewhere is not in the result, and TypeScript knows it.

### Files

```ts
await process.run("sort", [], {
  input: { path: "names.txt" },
  output: { path: "sorted.txt", whenExists: "replace" },
});
```

> [!IMPORTANT]
> An output **appends** to an existing file unless you say otherwise, so that losing content is always explicit. `whenExists` is `"append"`, `"replace"` or `"throw"`.

Both outputs can go to the same path, and are then written in the order they are printed.

### Streams

`{ stream }` takes any `AsyncIterable` of text or bytes as input, and an object with `write()` and `dispose()` as output, such as the streams of [`@solidora/filesystem`](https://npmx.dev/package/@solidora/filesystem). They are disposed of at the end of the program, even after an error.

```ts
async function* names() {
  yield "bob\n";
  yield "ana\n";
}

const { output } = await process.run("sort", [], { input: { stream: names() } });
```

## Following a program

`streamRun` takes the same options, starts the program at once, and gives its outputs while it runs, as `"text"` (default), `"bytes"` or `"lines"`:

```ts
await using build = process.streamRun("npm", ["run", "build"], { as: "lines" });
for await (const line of build.output) show(line);
const { exitCode } = await build.waitForExit();
```

- `output` and `errorOutput` can each be read once. What is printed is kept in memory until the first piece is read, so an output that nobody reads never blocks the program.
- `waitForExit()` waits for the program to end by itself. Every call gives the same answer.
- `sendSignal("SIGINT")` sends `"SIGTERM"`, `"SIGKILL"`, `"SIGINT"`, `"SIGHUP"`, `"SIGUSR1"` or `"SIGUSR2"`.
- `dispose()`, which `await using` calls at the end of the scope, terminates the program if it is still running: `SIGTERM`, then `SIGKILL` 5 seconds later.

To talk with a program while it runs, give it a stream that you keep writing to as `input`.

Windows has no signals: there, `"SIGTERM"`, `"SIGKILL"` and `"SIGINT"` end the program by force, and the others throw.

## Stopping a program

```ts
await process.run("npm", ["test"], { signal: AbortSignal.timeout(60_000) });
```

Once the signal is aborted, the program is terminated as `dispose()` does, and the call throws the signal's reason as is.

## The current program

`current` is the program that your code runs in, seen from the inside: what a started program receives and prints, your code reads and writes here.

```ts
import type { IProcessProvider } from "@solidora/process";

async function greet({ current }: IProcessProvider): Promise<void> {
  const greeting = current.args[0] ?? "hello";
  let count = 0;
  for await (const name of current.input.streamRead({ as: "lines" })) {
    await current.output.write(`${greeting} ${name}\n`);
    count++;
  }
  if (count > 0) return;
  await current.errorOutput.write("no name given\n");
  current.exit(1);
}
```

- `args` are the arguments after the runtime and the script.
- `input.read({ as })` reads everything that is left, as `"text"` (default) or `"bytes"`. `input.streamRead({ as })` reads piece by piece, also as `"lines"`. Each read goes on where the previous one stopped.
- `output` and `errorOutput` have `write(content)`, and `streamWrite()` for a stream, e.g. to show what a started program prints: `{ output: { stream: current.output.streamWrite() } }`.
- `onSignal(signals, handler)` calls `handler` with each signal received, until its result is disposed of. `waitForSignal(signals)` waits for one and gives it. A signal handled has no other effect: Ctrl+C no longer ends the program.
- `sendSignal(signal)` sends a signal to the program itself.
- `exit(exitCode)` ends the program, with 0 by default. It doesn't wait for what is still being printed: await the last `write()` before.

For instance, a program that passes on the signals it receives to the server it started:

```ts
async function serve({ current, streamRun }: IProcessProvider): Promise<void> {
  const server = streamRun("node", ["server.js"], {
    output: { stream: current.output.streamWrite() },
  });
  using _forwarding = current.onSignal(["SIGINT", "SIGTERM"], (signal) => {
    server.sendSignal(signal);
  });
  const { exitCode } = await server.waitForExit();
  current.exit(exitCode);
}
```

> [!WARNING]
> Don't call `current.exit()` inside a `try`, a `catch` or a `finally`. In production nothing runs after it. In tests it can only stop your code by throwing, so a `catch` would receive it and a `finally` would run. Choose the exit code there, and exit after:

```ts
let exitCode = 0;
try {
  await deploy();
} catch {
  exitCode = 1;
}
current.exit(exitCode);
```

On Deno and Bun, a program that stops reading its input before the end only ends once that input is closed: call `exit()` to end it at once.

## Errors

A program that can't be started throws a `ProcessError`, the same in every mode: from `run`, or from `waitForExit` and the loops of `streamRun`.

```ts
import { ProcessError } from "@solidora/process";

try {
  await process.run("git", ["status"]);
} catch (error) {
  if (!(error instanceof ProcessError) || error.reason !== "programNotFound") throw error;
}
```

- `reason`: `"programNotFound"`, `"currentDirectoryNotFound"`, `"permissionDenied"`, `"fileNotFound"`, `"fileAlreadyExists"`, or `"other"`;
- `program`, as it was given;
- `cause`: the system's own error, if there is one.

A wrong argument throws a `TypeError`, and an error of a stream you gave is thrown as is, once the program is terminated.

## Native provider

`createProcessProvider().asNative().create()` runs the programs of the system, through `node:child_process`. It needs Node, Deno or Bun. In browsers the package loads, and `create()` throws a `TypeError`.

## Arranged provider

`@solidora/process/deterministic` never starts a real program: running one that isn't declared throws. Each program has either fixed runs, a sequence of runs, or a failure.

```ts
createProcessProvider()
  .asArranged((arrange) =>
    arrange
      .forProcess("node", (node) => node.withFixedRun({ args: ["--version"], output: "v26.0.0" }))
      .forProcess("git", (git) =>
        git.withRunSequence([
          { args: ["pull"], exitCode: 1, errorOutput: "network error" },
          { args: ["pull"], output: "Already up to date." },
        ]),
      )
      .forProcess("svn", (svn) => svn.withFailure("programNotFound")),
  )
  .create();
```

- `args` and `input` are what the run expects: a call with others throws. Without them, any are accepted.
- `withFixedRun()` answers every call, in any order. It can be called several times, e.g. once for each `args`: a run with `args` comes before one without, then the last declared wins.
- `withRunSequence()` has one run per call. `whenExhausted` says what follows the last one: `"throw"` (default), `"cycle"` or `"repeatLast"`.

### What happens during a run

By default, a run receives its whole input, prints, then ends. An `eventSequence` tells the order instead, one thing at a time:

```ts
createProcessProvider()
  .asArranged((arrange) =>
    arrange
      .withTimeSource(time)
      .forProcess("setup", (setup) =>
        setup.withFixedRun({
          eventSequence: [{ output: "name? " }, { input: "bob\n" }, { output: "hi bob" }],
        }),
      )
      .forProcess("server", (server) =>
        server.withFixedRun({
          eventSequence: [
            { delay: { seconds: 2 } },
            { output: "listening" },
            { signal: "SIGTERM" },
            { output: "bye" },
          ],
        }),
      ),
  )
  .create();
```

- `input` waits until exactly this is received. Anything else throws.
- `signal` waits for this signal. One that no event left waits for ends the program, as the system does.
- `delay` lets time pass. It needs `withTimeSource(time)` before it, where `time` is a provider such as a manual one of [`@solidora/time`](https://npmx.dev/package/@solidora/time): the test moves its clock.
- `output` and `errorOutput` print.

The program ends by itself after the last event. Once disposed of, a program that still waits for something else is ended as by `SIGKILL`, at once, and one that is in a `delay` 5 seconds later.

### Files in tests

When the code under test uses a `path`, tell where files are, with an arranged provider of [`@solidora/filesystem`](https://npmx.dev/package/@solidora/filesystem) for instance:

```ts
arrange.withFilesystemSource(filesystem);
```

Without it, a call with a `path` throws.

### The current program in tests

`forCurrentProcess` declares the arguments and the input of the program that your code runs in. The test calls the code, then reads what it printed and how it ended:

```ts
import { createProcessProvider, ProcessExitInterruption } from "@solidora/process/deterministic";

const process = createProcessProvider()
  .asArranged((arrange) =>
    arrange.forCurrentProcess((current) =>
      current.withFixedRun({ args: ["hi"], input: "ana\nbob\n" }),
    ),
  )
  .create();
await greet(process);
expect(await process.current.output.read()).toBe("hi ana\nhi bob\n");
```

- `output.read()` and `errorOutput.read()` give everything printed so far.
- `exit()` throws a `ProcessExitInterruption`, which has the `exitCode`, and the program is then over: using the provider again throws the same one. `waitForExit()` gives the `exitCode` too.
- Without `forCurrentProcess`, using `current` throws.

```ts
const process = createProcessProvider()
  .asArranged((arrange) => arrange.forCurrentProcess((current) => current.withFixedRun({})))
  .create();
await expect(greet(process)).rejects.toBeInstanceOf(ProcessExitInterruption);
expect(await process.current.waitForExit()).toEqual({ exitCode: 1 });
```

An `eventSequence` tells the order here too, seen from your code: `input` is what it can read next, `signal` is sent to it, and `output` or `errorOutput` wait until exactly this is printed.

```ts
current.withFixedRun({
  eventSequence: [{ output: "ready\n" }, { signal: "SIGTERM" }, { output: "bye\n" }],
});
```

An `input` or a `signal` waits until the code reads or handles it, and the whole input ends after the last event. As in production, handle a signal before printing that the program is ready: it could come at once.

## Compatibility

[See compatibility](https://solidora.github.io/typescript/#compatibility)

## License

[MIT](https://github.com/solidora/process-ts/blob/main/LICENSE)
