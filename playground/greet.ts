import type { ICurrentProcessProvider } from "@solidora/process";

// Your application code again, this time a program of your own: it greets each name it reads.
export async function greet(current: ICurrentProcessProvider) {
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
