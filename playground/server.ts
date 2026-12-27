import type { IProcessProvider } from "@solidora/process";

// Your application code: it needs a server for a while, and doesn't know how to start it.
export async function withServer(server: IProcessProvider, work: () => Promise<void>) {
  const running = await server.streamRun({ as: "lines" });
  try {
    for await (const line of running.output) if (line === "ready") break;
    await work();
  } finally {
    // Stops the server. From Node 24, `await using running = ...` above does it without a `try`.
    await running.dispose();
  }
}
