# Changelog

## [0.2.0](https://github.com/solidora/process-ts/compare/process-v0.1.0...process-v0.2.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* **core:** `createProcessProvider()` now takes the program and its arguments, and gives an `IProcessProvider` that runs only this program. To run any program, use `createProcessRunnerProvider()` and `IProcessRunnerProvider` instead: tests declare the programs with `forProcess()` as before.
* **core:** `streamRun()` now returns a promise, to be awaited: it waits for the start of the program, and rejects with a `ProcessError` if it can't start.
* **core:** some types are renamed: `IProcessProviderBuilder` to `IProviderBuilder`, `INativeProcessProviderBuilder` to `INativeProviderBuilder` and, in `/deterministic`, `IArrangedProcessProviderBuilder` to `IArrangedProviderBuilder`, `IArrangedProcessOptions` to `IArrangedProcessRunnerOptions` and `IDeterministicProcessProviderBuilder` to `IDeterministicProcessRunnerProviderBuilder`. The type parameter of `IArrangedRunsOptions` is now the run instead of its events.

### Features

* **core:** inject one configured program, a runner of any program, or our own program ([#11](https://github.com/solidora/process-ts/issues/11)) ([c55dde6](https://github.com/solidora/process-ts/commit/c55dde6d42de0aea3092962210136c133ca550dd))
* **core:** read, print, handle signals and exit in the current program ([#7](https://github.com/solidora/process-ts/issues/7)) ([be383cf](https://github.com/solidora/process-ts/commit/be383cf6c1497008db2f500338ea7e59fa2fb917))
* **core:** wait for the start of a program with `await streamRun()` ([#11](https://github.com/solidora/process-ts/issues/11)) ([c55dde6](https://github.com/solidora/process-ts/commit/c55dde6d42de0aea3092962210136c133ca550dd))


### Code Refactoring

* **core:** name the types after the three providers ([#11](https://github.com/solidora/process-ts/issues/11)) ([c55dde6](https://github.com/solidora/process-ts/commit/c55dde6d42de0aea3092962210136c133ca550dd))

## 0.1.0 (2026-12-25)


### Features

* **core:** run programs through an injectable process provider ([#1](https://github.com/solidora/process-ts/issues/1)) ([0eb3175](https://github.com/solidora/process-ts/commit/0eb31751fe98fb8d73ea409c18ae034e4c699eb1))
