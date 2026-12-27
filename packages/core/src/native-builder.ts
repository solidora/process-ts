import type { ICommand } from "./call.ts";
import { createCurrentProcess } from "./current-process.ts";
import type { ICurrentProcessProvider } from "./current-types.ts";
import { NativeCurrentHost } from "./native-current-host.ts";
import { NativeHost } from "./native-host.ts";
import { assertNodeModules, type ICurrentNodeModules, type INodeModules } from "./node-modules.ts";
import { createProvider, createRunnerProvider } from "./process-provider.ts";
import type { IProcessProvider, IProcessRunnerProvider } from "./types.ts";

/** Builds a native provider. */
export interface INativeProviderBuilder<TProvider> {
  /**
   * Builds the provider.
   * @throws {TypeError} If the runtime has no `node:child_process`, as browsers.
   */
  create(): TProvider;
}

/** Starts building a provider: pick the mode first. */
export interface IProviderBuilder<TProvider> {
  /** The real thing, through `node:child_process` and `node:process`. */
  asNative(): INativeProviderBuilder<TProvider>;
}

type NodeModules = INodeModules & ICurrentNodeModules;

const build = <TProvider>(
  node: NodeModules,
  create: () => TProvider,
): IProviderBuilder<TProvider> => ({
  asNative: () => ({
    create: () => {
      assertNodeModules(node);
      return create();
    },
  }),
});

/** Starts building the native provider of one program, on the Node modules `node`. */
export function createNativeProcessProvider(
  node: NodeModules,
  command: ICommand,
): IProviderBuilder<IProcessProvider> {
  return build(node, () => createProvider(new NativeHost(node), command));
}

/** Starts building the native provider of any program, on the Node modules `node`. */
export function createNativeRunnerProvider(
  node: NodeModules,
): IProviderBuilder<IProcessRunnerProvider> {
  return build(node, () => createRunnerProvider(new NativeHost(node)));
}

/** Starts building the native provider of our own program, on the Node modules `node`. */
export function createNativeCurrentProvider(
  node: NodeModules,
): IProviderBuilder<ICurrentProcessProvider> {
  return build(node, () => createCurrentProcess(new NativeCurrentHost(node), {}));
}
