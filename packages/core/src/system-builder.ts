import { createCurrentProcess } from "./current-process.ts";
import { NativeCurrentHost } from "./native-current-host.ts";
import { NativeHost } from "./native-host.ts";
import { assertNodeModules, type ICurrentNodeModules, type INodeModules } from "./node-modules.ts";
import { createProvider } from "./process-provider.ts";
import type { IProcessProvider } from "./types.ts";

/** Builds a native process provider. */
export interface INativeProcessProviderBuilder {
  /**
   * Builds the process provider.
   * @throws {TypeError} If the runtime has no `node:child_process`, as browsers.
   */
  create(): IProcessProvider;
}

/** Starts building a native process provider: pick the mode first. */
export interface IProcessProviderBuilder {
  /** Runs the programs of the system, through `node:child_process`. */
  asNative(): INativeProcessProviderBuilder;
}

/** Starts building a native process provider on the Node modules `node`. */
export function createNativeProcessProvider(
  node: INodeModules & ICurrentNodeModules,
): IProcessProviderBuilder {
  return {
    asNative: () => ({
      create: () => {
        assertNodeModules(node);
        return createProvider(
          new NativeHost(node),
          createCurrentProcess(new NativeCurrentHost(node), {}),
        );
      },
    }),
  };
}
