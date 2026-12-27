# Developing @solidora/process

How to work on this repository: setup, commands, and what a change here has to keep true.
The rules shared by every solidora repository (reporting issues, branch and commit
conventions, pull requests, releases) are in the organization's
[CONTRIBUTING.md](https://github.com/solidora/.github/blob/main/CONTRIBUTING.md), and
vulnerabilities are reported as its
[SECURITY.md](https://github.com/solidora/.github/blob/main/SECURITY.md) describes.

## Setup

Requires [Vite+](https://viteplus.dev/) (`vp`) and [Deno](https://deno.com/) in the PATH. Vite+
downloads the pinned package manager ([Bun](https://bun.com/)) and a compatible
[Node.js](https://nodejs.org/) on its own.

```bash
git clone https://github.com/solidora/process-ts.git
cd process-ts
vp install
```

## Development Commands

| Command                  | What it does                                                                      |
| ------------------------ | --------------------------------------------------------------------------------- |
| `vp test`                | Run all tests                                                                     |
| `vp run build`           | Build every package                                                               |
| `vp check`               | Format, lint, and type-check                                                      |
| `vp run verify-packages` | Pack every publishable package and check the tarball (needs a build first)        |
| `vp run fallow`          | Analyze code quality from the coverage report                                     |
| `vp run bench`           | Run the benchmarks in `packages/*/bench` (CodSpeed measures them in CI)           |
| `vp run ready`           | The full local gate: build, check, verify, e2e, TypeScript floor, tests, mutation |

## Local gate

Before pushing, run `vp run ready`. Commit scopes are the package folder names, e.g.
`feat(core): ...`.

## Benchmarks

`packages/core/bench/*.bench.ts` measures the arranged provider with Vitest's `bench` fixture; with
real programs, the system's own work would dominate. The `CodSpeed` workflow runs `vp run bench`
under [CodSpeed](https://codspeed.io)'s CPU simulation on every push to `main` and every pull
request, and reports on the pull request which benchmarks got faster or slower. To measure locally
the same way, install the [CodSpeed CLI](https://codspeed.io/docs/cli) and run
`codspeed run -m simulation -- vp run bench`.

## Two modes, one behavior

A test on the arranged provider is only worth what the native one does the same way: both end, fail
and give their outputs in the same way. `packages/core/test/contract.test.ts` runs every test with
real programs and with arranged ones; a behavior both modes have belongs there, and only what one
mode alone has goes in `native.test.ts` or `arranged.test.ts`.

Both are hosts (`packages/core/src/host.ts`) that `launch.ts` drives: options, streams, aborts and
errors are handled there once, and a host only starts programs.

`createProcessProvider()` and `createProcessRunnerProvider()` share all of it: the former only gives
its program and arguments to each call. Our own program is built the same way:
`createCurrentProcess()` on a host (`current-host.ts`).
`current-contract.test.ts` runs the programs of `current-programs.ts` in an arranged run, and as
real programs of their own.

## Browsers

`src/index.ts` imports Node modules, which browsers don't have. The `browser` field of
`packages/core/package.json` makes bundlers replace them by empty modules there, so the main entry
loads and `create()` throws. Nothing `src/deterministic.ts` imports may import a Node module.
