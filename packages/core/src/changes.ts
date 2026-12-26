interface IWait {
  readonly check: () => void;
  readonly reject: (error: unknown) => void;
}

/** Lets several parties wait for each other. */
export class Changes {
  readonly #waits = new Set<IWait>();
  #stopped: { readonly error: unknown } | undefined;

  /** Waits until `isReady`, called again after each change. Rejects once stopped. */
  until(isReady: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.#stopped !== undefined) throw this.#stopped.error;
      const wait: IWait = {
        check: () => {
          if (!isReady()) return;
          this.#waits.delete(wait);
          resolve();
        },
        reject,
      };
      this.#waits.add(wait);
      wait.check();
    });
  }

  /** Something changed: whoever waits looks at it at once. */
  notify(): void {
    for (const { check } of this.#waits) check();
  }

  /** Nothing more will change: whoever waits gets `error`. */
  stop(error: unknown): void {
    this.#stopped = { error };
    for (const { reject } of this.#waits) reject(error);
    this.#waits.clear();
  }
}
