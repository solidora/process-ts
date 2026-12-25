/**
 * Why a program couldn't be started. `"fileNotFound"` is an input's `path`, or the directory of an
 * output's, `"fileAlreadyExists"` is an output's `path`, and `"other"` stands for any system error
 * without a reason of its own: see the error's `cause`.
 */
export type ProcessErrorReason =
  | "programNotFound"
  | "currentDirectoryNotFound"
  | "permissionDenied"
  | "fileNotFound"
  | "fileAlreadyExists"
  | "other";

/** Every reason, in documentation order. */
export const errorReasons: readonly ProcessErrorReason[] = Object.freeze([
  "programNotFound",
  "currentDirectoryNotFound",
  "permissionDenied",
  "fileNotFound",
  "fileAlreadyExists",
  "other",
]);

/** What a `ProcessError` tells about the program that couldn't be started. */
export interface IProcessErrorDetails {
  /** Why it couldn't be started. */
  readonly reason: ProcessErrorReason;
  /** The program, as it was given. */
  readonly program: string;
  /** The file or directory the reason is about, if it isn't the program. */
  readonly path?: string;
  /** The system's own error. */
  readonly cause?: unknown;
}

/** The error thrown for a program that can't be started, whatever the mode. */
export class ProcessError extends Error {
  /** Always `"ProcessError"`. */
  override readonly name = "ProcessError";
  /** Why the program couldn't be started. */
  readonly reason: ProcessErrorReason;
  /** The program, as it was given. */
  readonly program: string;

  /** Describes the failed start; `cause` is the system's own error, if there is one. */
  constructor({ reason, program, path, cause }: IProcessErrorDetails) {
    super(
      `"${program}" can't be started: ${reason}${path === undefined ? "" : ` ("${path}")`}`,
      cause === undefined ? undefined : { cause },
    );
    this.reason = reason;
    this.program = program;
  }
}
