import { assertFilesystem } from "./arranged-files.ts";
import { ArrangedProgram, type IArrangedSources } from "./arranged-program.ts";
import { createRunPicker, type ProgramPlan, type RunPicker } from "./arranged-runs.ts";
import type { ProcessErrorReason } from "./errors.ts";
import type { IProcessHost, IStartedProgram, IStartRequest } from "./host.ts";
import { describe } from "./validation.ts";

/** Runs the programs that a test declared, and no other. */
export class ArrangedHost implements IProcessHost {
  readonly #outcomes: ReadonlyMap<string, RunPicker | ProcessErrorReason>;
  readonly #sources: IArrangedSources;

  readonly #assertNotOver: () => void;

  /** `assertNotOver` throws once our own program has ended: it can't start any other. */
  constructor(
    plans: ReadonlyMap<string, ProgramPlan>,
    sources: IArrangedSources,
    assertNotOver: () => void,
  ) {
    this.#sources = sources;
    this.#assertNotOver = assertNotOver;
    this.#outcomes = new Map(
      [...plans].map(([program, plan]) => [
        program,
        plan.kind === "failure" ? plan.reason : createRunPicker(program, plan),
      ]),
    );
  }

  start(request: IStartRequest): IStartedProgram {
    this.#assertNotOver();
    const { program, args } = request;
    const outcome = this.#outcomes.get(program);
    if (outcome === undefined) {
      throw new Error(
        `The program ${describe(program)} was not arranged: declare it with forProcess(${describe(program)}, ...)`,
      );
    }
    assertFilesystem(request, this.#sources.filesystem);
    const chosen = typeof outcome === "string" ? outcome : outcome(args);
    return new ArrangedProgram(request, chosen, this.#sources);
  }
}
