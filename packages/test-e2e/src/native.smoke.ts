// The native provider, from the package's main entry. Bundles for browsers and Workers get an empty
// node:child_process: there the entry must load, and only create() throw.
import {
  createCurrentProcessProvider,
  createProcessProvider,
  createProcessRunnerProvider,
} from "@solidora/process";
import { check, checkRejects, checkThrows, scenario } from "./scenario.ts";

const { navigator } = globalThis as { navigator?: { userAgent?: string } };
const hasProcesses = !/^(Mozilla|Cloudflare-Workers)/.test(navigator?.userAgent ?? "");

// Programs of any Linux or macOS, rather than the runtime itself: each has its own options.
async function checkPrograms(): Promise<void> {
  const { run, streamRun } = createProcessRunnerProvider().asNative().create();
  const sh = (code: string): [string, string[]] => ["sh", ["-c", code]];
  const path = `/tmp/solidora-smoke-${Date.now()}-${Math.random()}`;

  const both = await run(...sh("printf 'héllo\\nworld'; printf careful >&2; exit 3"));
  check(both.exitCode === 3, `exit code: got ${both.exitCode}`);
  check(both.output === "héllo\nworld" && both.errorOutput === "careful", "outputs");
  check((await run("cat")).output === "", "no input");
  const large = "0123456789".repeat(20_000);
  const copied = await run("cat", [], { input: { content: large }, as: "bytes" });
  check(copied.output.length === large.length, "large input");
  const variables = { environmentVariables: { ADDED: "yes" }, currentDirectory: "/" };
  const context = await run(...sh('printf "$ADDED $(pwd) ${PATH:+kept}"'), variables);
  check(context.output === "yes / kept", `context: got ${context.output}`);

  try {
    const log = { path, whenExists: "replace" } as const;
    await run(...sh("printf 'b\\n'; printf 'a\\n' >&2"), { output: log, errorOutput: log });
    const sorted = await run("sort", [], { input: { path } });
    check(sorted.output === "a\nb\n", `paths: got ${sorted.output}`);
    await run("cat", [], { input: { content: "c" }, output: { path } });
    const appended = await run("cat", [path]);
    check(appended.output.length === 5, `append: got ${appended.output}`);
    const again = { output: { path, whenExists: "throw" } } as const;
    await checkRejects(() => run("cat", [], again), "fileAlreadyExists", "existing file");
  } finally {
    await run("rm", ["-f", path]);
  }

  const lines: string[] = [];
  const counted = await streamRun(...sh("echo one; sleep 0.1; echo two"), { as: "lines" });
  for await (const line of counted.output) lines.push(line);
  check(lines.join() === "one,two", `lines: got ${lines.join()}`);
  check((await counted.waitForExit()).exitCode === 0, "exit code of a stream");

  for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) {
    const sleeping = await streamRun("sleep", ["20"]);
    sleeping.sendSignal(signal);
    const { exitCode } = await sleeping.waitForExit();
    check(
      exitCode === { SIGINT: 130, SIGTERM: 143, SIGKILL: 137 }[signal],
      `${signal}: ${exitCode}`,
    );
  }
  const disposed = await streamRun("sleep", ["20"]);
  await disposed.dispose();
  check((await disposed.waitForExit()).exitCode === 143, "disposed");
  const late: Promise<unknown> = run("sleep", ["20"], { signal: AbortSignal.timeout(50) });
  const reason = await late.catch((error: unknown) => (error as Error).name);
  check(reason === "TimeoutError", `abort: got ${String(reason)}`);

  await checkRejects(() => run("solidora-missing"), "programNotFound", "missing program");
  await checkRejects(() => run("/etc/hostname"), "permissionDenied", "not a program");
  const nowhere = { currentDirectory: "/solidora/missing" };
  await checkRejects(() => run("cat", [], nowhere), "currentDirectoryNotFound", "directory");
  const missing = { input: { path: "/solidora/missing" } };
  await checkRejects(() => run("cat", [], missing), "fileNotFound", "missing file");
  await checkRejects(() => streamRun("solidora-missing"), "programNotFound", "start");
  await checkRejects(() => streamRun("/etc/hostname"), "permissionDenied", "start");

  const configuration = { currentDirectory: "/", environmentVariables: { ADDED: "yes" } };
  const command = ["-c", 'printf %s "$1 $ADDED $(pwd)"', "sh", "--port"];
  const configured = createProcessProvider("sh", command, configuration).asNative().create();
  check(configured.program === "sh" && configured.args.length === 4, "command");
  const { output } = await configured.run();
  check(output === "--port yes /", `configured: got ${output}`);
}

// Not the end of the input nor exit(): this program is also the one that runs the tests.
async function checkCurrentProgram(): Promise<void> {
  const current = createCurrentProcessProvider().asNative().create();
  check(Array.isArray(current.args), "arguments");
  await current.output.write("");
  await current.errorOutput.streamWrite().write(new Uint8Array());

  const input = current.input.streamRead({ as: "lines" });
  const first = input[Symbol.asyncIterator]().next();
  await input.dispose();
  await first;

  const handled: string[] = [];
  const handling = current.onSignal(["SIGHUP", "SIGUSR2"], (signal) => void handled.push(signal));
  const waiting = current.waitForSignal("SIGHUP");
  current.sendSignal("SIGHUP");
  check((await waiting) === "SIGHUP", "signal waited for");
  handling.dispose();
  check(handled.join() === "SIGHUP", `signals handled: got ${handled.join()}`);
}

export const done: Promise<void> = scenario({
  "every operation works, or create() says why not": async () => {
    if (hasProcesses) await checkPrograms();
    else {
      const builders = [
        createProcessProvider("sh"),
        createProcessRunnerProvider(),
        createCurrentProcessProvider(),
      ];
      for (const builder of builders) {
        checkThrows(() => builder.asNative().create(), TypeError, "create()");
      }
    }
  },
  "our own program reads, prints and handles signals": async () => {
    if (hasProcesses) await checkCurrentProgram();
  },
});
