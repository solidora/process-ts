/**
 * Deterministic process providers: arranged, only the programs a test declares, which answer, fail
 * or wait as it says, and never start a real one.
 * @module
 */
export { createDeterministicProcessProvider as createProcessProvider } from "./deterministic-builder.ts";
export { ProcessExitInterruption } from "./exit-interruption.ts";
export * from "./common.ts";
export type {
  IArrangedProcessProviderBuilder,
  IDeterministicProcessProviderBuilder,
} from "./deterministic-builder.ts";
export type * from "./arranged-types.ts";
export type { ISequenceOptions, SequenceExhaustionBehavior } from "@solidora/core";
