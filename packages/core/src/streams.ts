/** Something that may keep a program running or a file open, until it is disposed of. */
export interface IAsyncDisposable {
  /** Ends what it keeps going, and waits for that end. Disposing of it again changes nothing. */
  readonly dispose: () => Promise<void>;
  /** The same as `dispose`, for `await using`. */
  readonly [Symbol.asyncDispose]: () => Promise<void>;
}

/** Pieces to loop over, such as what a program prints. */
export interface IDisposableStream<T> extends AsyncIterable<T>, IAsyncDisposable {}

/** Something to write pieces to, such as a file kept open. */
export interface IWritableStream extends IAsyncDisposable {
  /** Writes after what is already written. */
  readonly write: (content: string | Uint8Array) => Promise<void>;
}

/** Exactly one of the types of the union `T`: the keys of the others are refused. */
export type OneOf<
  T,
  TKeys extends PropertyKey = T extends unknown ? keyof T : never,
> = T extends unknown ? T & { readonly [K in Exclude<TKeys, keyof T>]?: never } : never;

/** Both ways to call `dispose`: by its name, and with `await using`. */
export const disposable = (dispose: () => Promise<void>): IAsyncDisposable => ({
  dispose,
  [Symbol.asyncDispose]: dispose,
});

/** What `promise` gives, or `undefined` once `signal` is aborted: it may never settle. */
export const unlessAborted = <T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    const abort = (): void => resolve(undefined);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(resolve, reject).then(() => signal.removeEventListener("abort", abort));
  });
