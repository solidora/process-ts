import type { IProcessFilesystem } from "./arranged-types.ts";
import { ProcessError, type ProcessErrorReason } from "./errors.ts";
import { isPath, type IPathTarget, type IPieceSink, type IStartRequest } from "./host.ts";
import { StreamSink } from "./sinks.ts";
import type { IAsyncDisposable, IDisposableStream } from "./streams.ts";
import { describe } from "./validation.ts";

/** The reasons of a `FilesystemError` that have an equivalent. */
const REASONS: Readonly<Record<string, ProcessErrorReason>> = {
  notFound: "fileNotFound",
  notADirectory: "fileNotFound",
  alreadyExists: "fileAlreadyExists",
  permissionDenied: "permissionDenied",
};

/** Where the outputs of an arranged program go, and what its input file holds. */
export interface IOpenFiles extends IAsyncDisposable {
  readonly input: AsyncIterable<Uint8Array> | undefined;
  readonly output: IPieceSink;
  readonly errorOutput: IPieceSink;
}

/** The paths of `request`, if it has any. */
const pathsOf = ({ input, output, errorOutput }: IStartRequest): string[] =>
  [input, output, errorOutput].flatMap((place) =>
    typeof place === "object" && "path" in place ? [place.path] : [],
  );

/** @throws {Error} If `request` has a path, but the test gave no filesystem. */
export function assertFilesystem(
  request: IStartRequest,
  filesystem: IProcessFilesystem | undefined,
): void {
  const [path] = pathsOf(request);
  if (path !== undefined && filesystem === undefined) {
    throw new Error(
      `run(${describe(request.program)}) uses the path ${describe(path)}, but no filesystem was arranged: add withFilesystemSource(filesystem)`,
    );
  }
}

/** Opens a file at once: the streams of a filesystem only do it when first used. */
async function open<T>(program: string, path: string, first: () => Promise<T>): Promise<T> {
  try {
    return await first();
  } catch (cause) {
    const reason = REASONS[String((cause as { reason?: unknown } | null)?.reason)] ?? "other";
    throw new ProcessError({ reason, program, path, cause });
  }
}

async function* resume(
  first: IteratorResult<Uint8Array>,
  rest: AsyncIterator<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  for (let step = first; !step.done; step = await rest.next()) yield step.value;
}

/**
 * Opens the files of `request`, in the same order as the native provider. `onError` gets the
 * error of an output that can't be written later.
 * @throws {ProcessError} If one can't be opened: those already open are then closed.
 */
export async function openFiles(
  request: IStartRequest,
  filesystem: IProcessFilesystem | undefined,
  onError: (error: unknown) => void,
): Promise<IOpenFiles> {
  const { program } = request;
  // Without a filesystem, no option has a path: see assertFilesystem.
  const { file } = (filesystem ?? {}) as IProcessFilesystem;
  const opened: IAsyncDisposable["dispose"][] = [];
  const dispose = async (): Promise<void> => {
    for (const close of opened) await close();
  };

  const openInput = (path: string): Promise<AsyncIterable<Uint8Array>> =>
    open(program, path, async () => {
      const stream: IDisposableStream<Uint8Array> = file.streamRead(path, { as: "bytes" });
      opened.push(() => stream.dispose());
      const pieces = stream[Symbol.asyncIterator]();
      return resume(await pieces.next(), pieces);
    });
  const openOutput = async (target: IPathTarget | IPieceSink): Promise<IPieceSink> => {
    if (!isPath(target)) return target;
    const { path, whenExists } = target;
    return open(program, path, async () => {
      const stream = file.streamWrite(path, { whenExists });
      const sink = new StreamSink(stream, onError);
      opened.push(() => sink.finish());
      await stream.write(new Uint8Array());
      return sink;
    });
  };

  try {
    const input =
      typeof request.input === "object" ? await openInput(request.input.path) : undefined;
    const output = await openOutput(request.output);
    const errorOutput =
      request.errorOutput === request.output ? output : await openOutput(request.errorOutput);
    return { input, output, errorOutput, dispose, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    await dispose().catch(() => {});
    throw error;
  }
}
