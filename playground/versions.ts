import { ProcessError, type IProcessRunner } from "@solidora/process";

// Your application code: it receives a runner of programs and never knows which mode is behind it.
export async function readVersion(runner: IProcessRunner, program: string) {
  try {
    const { exitCode, output, errorOutput } = await runner.run(program, ["--version"]);
    return exitCode === 0 ? output.trim() : `failed: ${errorOutput.trim()}`;
  } catch (error) {
    if (error instanceof ProcessError && error.reason === "programNotFound") return "not installed";
    throw error;
  }
}
