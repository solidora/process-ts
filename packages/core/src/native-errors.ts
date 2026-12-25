import { ProcessError, type ProcessErrorReason } from "./errors.ts";
import type { IStartRequest } from "./host.ts";
import type { INodeModules } from "./node-modules.ts";

type Fs = INodeModules["fs"];

/** The system error code of `error`, e.g. `"ENOENT"`: Deno 1 only has some in the message. */
function codeOf(error: unknown): string {
  const { code, message } = error as Error & { readonly code?: string };
  return code ?? message.split(":")[0];
}

const FILE_REASONS: Readonly<Record<string, ProcessErrorReason>> = {
  ENOENT: "fileNotFound",
  ENOTDIR: "fileNotFound",
  EEXIST: "fileAlreadyExists",
  EACCES: "permissionDenied",
  EPERM: "permissionDenied",
};

const PROGRAM_REASONS: Readonly<Record<string, ProcessErrorReason>> = {
  ENOENT: "programNotFound",
  ENOTDIR: "programNotFound",
  EACCES: "permissionDenied",
  EPERM: "permissionDenied",
};

/** The error for the file at `path` of an option, which `cause` prevented from being opened. */
export function toFileError(program: string, path: string, cause: unknown): ProcessError {
  const reason = FILE_REASONS[codeOf(cause)] ?? "other";
  return new ProcessError({ reason, program, path, cause });
}

const isDirectory = (fs: Fs, path: string): boolean =>
  fs.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Bun 1 throws the same misleading error for a program that is missing or can't be executed. */
function readBunCode(fs: Fs, program: string): string {
  return program.includes("/") && fs.existsSync(program) ? "EACCES" : "ENOENT";
}

/** The error for the program of `request`, which `cause` prevented from being started. */
export function toStartError(
  fs: Fs,
  { program, currentDirectory }: IStartRequest,
  cause: unknown,
): ProcessError {
  // The system reports both a missing program and a missing directory as ENOENT.
  if (currentDirectory !== undefined && !isDirectory(fs, currentDirectory)) {
    return new ProcessError({
      reason: "currentDirectoryNotFound",
      program,
      path: currentDirectory,
      cause,
    });
  }
  const code = codeOf(cause) === "ERR_INVALID_ARG_TYPE" ? readBunCode(fs, program) : codeOf(cause);
  return new ProcessError({ reason: PROGRAM_REASONS[code] ?? "other", program, cause });
}
