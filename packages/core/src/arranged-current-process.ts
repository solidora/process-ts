import type { ArrangedCurrentHost } from "./arranged-current-host.ts";
import type {
  IArrangedCurrentProcessProvider,
  IArrangedCurrentProcessOutput,
} from "./arranged-types.ts";
import { readAs } from "./content.ts";
import type { OutputName } from "./current-host.ts";
import { createCurrentProcess, createOutput } from "./current-process.ts";
import { FORMATS, readFormat } from "./validation.ts";

const createReadableOutput = (
  host: ArrangedCurrentHost,
  name: OutputName,
): IArrangedCurrentProcessOutput =>
  Object.freeze({
    ...createOutput(host, name),
    read: async (options?: object) => readAs[readFormat(options, FORMATS)](host.printedTo(name)),
  }) as IArrangedCurrentProcessOutput;

/** Our own program on `host`, with what a test reads back. */
export const createArrangedCurrentProcess = (
  host: ArrangedCurrentHost,
): IArrangedCurrentProcessProvider =>
  createCurrentProcess(host, {
    output: createReadableOutput(host, "output"),
    errorOutput: createReadableOutput(host, "errorOutput"),
    waitForExit: () => host.waitForExit(),
  });
