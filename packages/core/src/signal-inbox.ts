import type { ProcessSignal } from "./types.ts";

/** The numbers of the signals on Linux: the first ones are the same everywhere. */
const SIGNAL_NUMBERS: Readonly<Record<ProcessSignal, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGKILL: 9,
  SIGTERM: 15,
  SIGUSR1: 10,
  SIGUSR2: 12,
};

/** The exit code of a program that `signal` ended. */
export const exitCodeOf = (signal: ProcessSignal): number => 128 + SIGNAL_NUMBERS[signal];

const remove = (signals: ProcessSignal[], signal: ProcessSignal): boolean => {
  const index = signals.indexOf(signal);
  if (index === -1) return false;
  signals.splice(index, 1);
  return true;
};

/** The signals that a run waits for, and those it received before it did. */
export class SignalInbox {
  readonly #awaited: ProcessSignal[];
  readonly #kept: ProcessSignal[] = [];

  /** `awaited` has one signal per event of the run that waits for one. */
  constructor(awaited: readonly ProcessSignal[]) {
    this.#awaited = [...awaited];
  }

  /** Whether an event is there for `signal`, which is then kept for it. */
  accept(signal: ProcessSignal): boolean {
    const accepted = remove(this.#awaited, signal);
    if (accepted) this.#kept.push(signal);
    return accepted;
  }

  /** Takes `signal`, if it was received. */
  take(signal: ProcessSignal): boolean {
    return remove(this.#kept, signal);
  }
}
