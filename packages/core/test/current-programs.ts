import { createProcessProvider, type IProcessProvider } from "../src/index.ts";

export type ProgramName =
  | "greet"
  | "question"
  | "copy"
  | "serve"
  | "insist"
  | "selfTerminate"
  | "selfSignal"
  | "impatient";

/*
 * Programs that use nothing but their provider: the contract tests run each one here in an
 * arranged run, and as a real program with `node current-programs.ts <name> [args]`.
 */
export const PROGRAMS: Readonly<Record<ProgramName, (process: IProcessProvider) => Promise<void>>> =
  {
    /** Greets each name of the input. */
    greet: async ({ current }) => {
      let count = 0;
      for await (const name of current.input.streamRead({ as: "lines" })) {
        await current.output.write(`${current.args[0] ?? "hello"} ${name}\n`);
        count++;
      }
      if (count > 0) return;
      await current.errorOutput.write("no name given\n");
      current.exit(3);
    },
    /** One line, then one more, then everything else: nothing is lost in between. */
    question: async ({ current }) => {
      const ask = async (): Promise<string> => {
        for await (const line of current.input.streamRead({ as: "lines" })) return line;
        return "nothing";
      };
      const [first, second] = [await ask(), await ask()];
      const rest = await current.input.read();
      await current.output.write(JSON.stringify([first, second, rest, await current.input.read()]));
    },
    copy: async ({ current }) => {
      const stream = current.output.streamWrite();
      for await (const piece of current.input.streamRead({ as: "bytes" })) void stream.write(piece);
      await stream.dispose();
      await current.output.write("|end");
    },
    serve: async ({ current }) => {
      // Before saying so: a signal could come at once.
      const stopping = current.waitForSignal(["SIGINT", "SIGTERM"]);
      await current.output.write("ready\n");
      const signal = await stopping;
      await current.output.write(`stopped by ${signal}\n`);
    },
    /** Handles the signals until the second one. */
    insist: async ({ current }) => {
      let count = 0;
      using _handling = current.onSignal("SIGHUP", async () => {
        count++;
        await current.output.write(`reload ${count}\n`);
        if (count === 2) current.exit(5);
      });
      await current.output.write("ready\n");
      await current.waitForSignal("SIGUSR2");
    },
    /** Ends itself with a signal that nothing handles any more. */
    selfTerminate: async ({ current }) => {
      const handling = current.onSignal("SIGTERM", () => {});
      handling.dispose();
      current.sendSignal("SIGTERM");
      await current.waitForSignal("SIGINT");
    },
    selfSignal: async ({ current }) => {
      const handled = new Promise<string>((resolve) => {
        current.onSignal("SIGHUP", resolve);
      });
      const waiting = current.waitForSignal("SIGHUP");
      current.sendSignal("SIGHUP");
      await current.output.write(`${await handled} ${await waiting}`);
      current.exit();
    },
    /** Stops waiting for an input that never comes. */
    impatient: async ({ current }) => {
      const input = current.input.streamRead();
      const reading = (async () => {
        let count = 0;
        for await (const _piece of input) count++;
        return count;
      })();
      await input.dispose();
      await current.output.write(`read ${await reading}`);
      current.exit(0);
    },
  };

const [, script, name, ...args] = globalThis.process.argv;
if (script === import.meta.filename) {
  const provider = createProcessProvider().asNative().create();
  // What a compiled program would see: its own arguments only.
  globalThis.process.argv.splice(2, Infinity, ...args);
  await PROGRAMS[name as ProgramName](provider);
}
