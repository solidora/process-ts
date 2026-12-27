# @solidora/process

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz_small.svg)](https://stackblitz.com/github/solidora/process-ts/tree/main/playground)
[![npm](https://img.shields.io/npm/v/@solidora%2Fprocess.svg?cacheSeconds=43200)](https://npmx.dev/package/@solidora/process)
[![jsr](https://img.shields.io/jsr/v/@solidora/process?cacheSeconds=43200)](https://jsr.io/@solidora/process)
[![license](https://img.shields.io/npm/l/@solidora/process?cacheSeconds=43200)](https://github.com/solidora/process-ts/blob/main/LICENSE)

<p align="center">
  <a href="https://solidora.github.io"><img alt="Solidora" src="https://solidora.github.io/solidora-mark.svg" height="128"></a>
</p>

## Solid processes. Own run. Better tests.

`@solidora/process` is a plain and DI-friendly object that replaces direct calls to `node:child_process` or to the global `process`: run programs, follow them while they run and stop them, and read, print or exit in your own.

The system's programs in production, only the programs you declare in tests.  
ESM and CommonJS, for Node, Deno and Bun. The deterministic provider also runs in browsers and Workers.

**`@solidora/process` is still in a PRE-MAJOR version and subject to BREAKING CHANGES; use it with caution!**

> [!IMPORTANT]
> An output sent to a file **appends** to an existing one unless you say otherwise, so that losing content is always explicit: replace it with `whenExists: "replace"`.

## Philosophy

`@solidora/process` makes running programs an explicit, injectable dependency: an object that runs one program or any program, or gives access to the one your code runs in, swappable per call site.

Programs are scoped per call site and never leak into unrelated code, making tests deterministic by design. In a test, the only programs are the ones your test declared, and no real one ever starts. No global patch, no script to install on the test machine.

Your code says what it needs ("run `git` with these arguments") instead of how to start it and collect what it prints, and a test declares what the program prints and how it ends.

## Features

- **Several modes**: native and arranged (programs you declare) - same API for production and tests.
- **No shell**: arguments reach the program exactly as given.
- **Exit codes are results**: a program that ends with an error code doesn't throw.
- **Files and streams**: send a file or a stream as input, and the outputs to files or streams.
- **Follow a program**: read what it prints while it runs, as text, bytes or lines.
- **One configured program**: inject a program that already has its arguments, and the code only runs it.
- **Any program**: inject a runner, and the code chooses the program and its arguments.
- **Your own program**: its arguments, input, outputs, signals and exit are injected too.
- **Explicit end**: an `await using` scope makes the end of a background program explicit.
- **Declared events**: in a test, a program can wait for an input or a signal, or take time on a clock that you move.
- **Narrow interfaces**: code can ask for only what it uses, such as `IProcessRunner`.
- **Tree-shakable**: no deterministic process providers bundled when not imported.

## Install

```bash
npm install @solidora/process
```

```bash
deno add jsr:@solidora/process
```

## Usage

```typescript
// PROD: import the default production provider that runs any program
import { createProcessRunnerProvider, type IProcessRunner } from "@solidora/process";

class Repository {
  constructor(private readonly runner: IProcessRunner) {}

  async readBranch(): Promise<string> {
    const { exitCode, output, errorOutput } = await this.runner.run("git", [
      "branch",
      "--show-current",
    ]);
    if (exitCode !== 0) throw new Error(errorOutput);
    return output.trim();
  }
}

// create a production process runner
const repository = new Repository(createProcessRunnerProvider().asNative().create());
```

```typescript
// TEST: import the deterministic one
import { createProcessRunnerProvider } from "@solidora/process/deterministic";

it("reads the current branch", async () => {
  // create a deterministic process runner
  const runner = createProcessRunnerProvider()
    .asArranged((arrange) =>
      arrange.forProcess("git", (git) => git.withFixedRun({ output: "main\n" })),
    )
    .create();

  expect(await new Repository(runner).readBranch()).toBe("main");
});
```

Similar idea for a program that fails, then works - a retry that knows nothing about which mode backs it:

```typescript
// PROD: a retrying download, injected with the native process runner
import { createProcessRunnerProvider, type IProcessRunner } from "@solidora/process";

class Downloader {
  constructor(private readonly runner: IProcessRunner) {}

  // returns the number of attempts it took
  async pull(maxAttempts = 3): Promise<number> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const { exitCode } = await this.runner.run("git", ["pull"]);
      if (exitCode === 0) return attempt;
    }
    throw new Error("git pull keeps failing");
  }
}

await new Downloader(createProcessRunnerProvider().asNative().create()).pull();
```

```typescript
// TEST: same download, injected with an arranged runner instead
it("retries until it succeeds", async () => {
  const runner = createProcessRunnerProvider()
    .asArranged((arrange) =>
      arrange.forProcess("git", (git) =>
        git.withRunSequence([
          { args: ["pull"], exitCode: 1, errorOutput: "network error" },
          { args: ["pull"], output: "Already up to date." },
        ]),
      ),
    )
    .create();

  expect(await new Downloader(runner).pull()).toBe(2);
});
```

## Three providers

Each function builds one kind of object to inject, from `@solidora/process` or from `@solidora/process/deterministic`:

| Function                         | Gives                                                       | In a test, you declare                  |
| -------------------------------- | ----------------------------------------------------------- | --------------------------------------- |
| `createProcessProvider()`        | An `IProcessProvider`: one program, already configured      | What it does                            |
| `createProcessRunnerProvider()`  | An `IProcessRunnerProvider`: any program, any arguments     | What each program does, by its name     |
| `createCurrentProcessProvider()` | An `ICurrentProcessProvider`: the program your code runs in | The arguments and the input it receives |

## Process modes

| Mode               | Behavior                                     | Typical use                     | Note                           |
| ------------------ | -------------------------------------------- | ------------------------------- | ------------------------------ |
| Native             | The system's programs                        | Production                      | Needs Node, Deno or Bun        |
| Arranged, fixed    | Every run of a program gives the same result | Tests of a single outcome       | Can depend on the arguments    |
| Arranged, sequence | One declared run per call, in order          | Tests of retries, several calls | Throws once every run was used |
| Arranged, failure  | The program can't be started                 | Tests of a missing program      |                                |

```typescript
createProcessProvider("git", ["status"]).asNative().create(); // from "@solidora/process"

// from "@solidora/process/deterministic"
createProcessProvider("git")
  .asArranged((arrange) =>
    arrange.withRunSequence([{ exitCode: 1 }, { exitCode: 0 }], { whenExhausted: "repeatLast" }),
  )
  .create();

createProcessRunnerProvider()
  .asArranged((arrange) =>
    arrange
      .forProcess("node", (node) => node.withFixedRun({ args: ["--version"], output: "v26.0.0" }))
      .forProcess("svn", (svn) => svn.withFailure("programNotFound")),
  )
  .create();
```

`whenExhausted` says what a sequence does once every run was used: `"throw"` (the default) throws, `"cycle"` starts over from the first run, `"repeatLast"` keeps giving the last one.

Running a program that isn't declared throws, and so does calling one with other `args` or `input` than the ones you declared.

## Baseline API

One program and a runner have the same two methods. A runner is told the program and its arguments at each call:

```typescript
interface IProcessProvider {
  program: string;
  args: readonly string[];
  run(options?): Promise<...>;
  streamRun(options?): Promise<...>;
}

interface IProcessRunnerProvider {
  run(program, args?, options?): Promise<...>;
  streamRun(program, args?, options?): Promise<...>;
}
```

Await `run` for the end of the program: it gives its exit code and what it printed.

```typescript
const { exitCode, output, errorOutput } = await runner.run("git", ["status"]);
```

Await `streamRun` for its start: it gives what the program prints while it runs.

```typescript
const build = await runner.streamRun("npm", ["run", "build"], { as: "lines" });
for await (const line of build.output) show(line);
const { exitCode } = await build.waitForExit();
```

Both take the options `input`, `output`, `errorOutput`, `as` and `signal`. `currentDirectory` and `environmentVariables` are given to `createProcessProvider()` for one program, and to each call of a runner.

### A program in the background

A started program goes on after the function that started it returns, and yours waits for it before ending by itself. When you need it only for a while, `await using` terminates it at the end of the scope:

```typescript
async function withServer(server: IProcessProvider, work: () => Promise<void>): Promise<void> {
  await using running = await server.streamRun({ as: "lines" });
  for await (const line of running.output) if (line === "ready") break;
  await work();
} // using's scope makes the server stop here, even if work() throws
```

```typescript
// PROD: a real server, with its arguments
const server = createProcessProvider("node", ["server.js", "--port", "80", "--logs", "server.log"])
  .asNative()
  .create();

// TEST: a fake one, ready at once, which runs until it is terminated
const server = createProcessProvider("fakeServer")
  .asArranged((arrange) =>
    arrange.withFixedRun({ eventSequence: [{ output: "ready\n" }, { signal: "SIGTERM" }] }),
  )
  .create();
```

### Your own program

`createCurrentProcessProvider()` gives the program that your code runs in. What a started program receives and prints, your code reads and writes here:

```typescript
async function greet(current: ICurrentProcessProvider): Promise<void> {
  const greeting = current.args[0] ?? "hello";
  for await (const name of current.input.streamRead({ as: "lines" })) {
    await current.output.write(`${greeting} ${name}\n`);
  }
}
```

It also handles and sends signals, with `onSignal`, `waitForSignal` and `sendSignal`, and ends the program with `exit`.

In a test, declare its arguments and input, and read what it printed:

```typescript
const current = createCurrentProcessProvider()
  .asArranged((arrange) => arrange.withFixedRun({ args: ["hi"], input: "ana\nbob\n" }))
  .create();
await greet(current);
expect(await current.output.read()).toBe("hi ana\nhi bob\n");
```

> [!WARNING]
> Don't call `current.exit()` inside a `try`, a `catch` or a `finally`. In production nothing runs after it. In tests it can only stop your code by throwing a `ProcessExitInterruption`, so a `catch` would receive it and a `finally` would run. Choose the exit code there, and exit after:

```typescript
let exitCode = 0;
try {
  await deploy();
} catch {
  exitCode = 1;
}
current.exit(exitCode);
```

## Errors

- `ProcessError`: a program that can't be started. `run` and `streamRun` both reject with it. Its `reason` is `"programNotFound"`, `"currentDirectoryNotFound"`, `"permissionDenied"`, `"fileNotFound"`, `"fileAlreadyExists"` or `"other"`.
- `TypeError`: a wrong argument.

## Learn more

- [Guide](https://solidora.github.io/typescript/process/) - Read the guide
- [API](https://solidora.github.io/typescript/process/api/) - Browse the library API
- [CONTRIBUTING.md](https://github.com/solidora/.github/blob/main/CONTRIBUTING.md) - reporting bugs/features, workflow, releases (shared by every solidora repository).
- [DEVELOPMENT.md](https://github.com/solidora/process-ts/blob/main/DEVELOPMENT.md) - development setup and commands for this repository.
- [CHANGELOG.md](https://github.com/solidora/process-ts/blob/main/packages/core/CHANGELOG.md) - changes log.

## Compatibility

[See compatibility](https://solidora.github.io/typescript/#compatibility)

## License

[MIT](https://github.com/solidora/process-ts/blob/main/LICENSE)
