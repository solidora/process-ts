import codspeedPlugin from "@codspeed/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  // Only active when the CodSpeed runner drives the benchmarks; plain test runs are unaffected.
  plugins: [codspeedPlugin()],
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      "dist/**",
      "**/CHANGELOG.md",
      "packages/*/deno.json",
      // release-please rewrites its manifest in its own compact style.
      ".release-please-manifest.json",
    ],
  },
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
    // The playground installs the published packages on its own, so its imports don't resolve here.
    ignorePatterns: ["dist/**", "playground/**"],
  },
  run: {
    cache: true,
    tasks: {
      // Uncached: the check itself comes from solidora/_workflows, which no cache input tracks.
      "verify-packages": {
        command: "node scripts/verify-packages.ts --allow-dependency @solidora/core",
        cache: false,
      },
      check: {
        command: "vp check && vp run -r check",
        cache: { input: [{ auto: true }, "!coverage/**"] },
      },
      // Uncached: a benchmark run is a measurement, and a replayed one measures nothing.
      bench: {
        command: "vp test bench --run",
        cache: false,
      },
      mutation: {
        command: "fallow mutation packages/core/src --format json -o reports/mutation/fallow.json",
        cache: false,
      },
    },
  },
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    reporters: ["default", "junit"],
    outputFile: "test-report.junit.xml",
    include: ["packages/**/*.test.ts"],
    passWithNoTests: false,
    coverage: {
      provider: "v8",
      reporter: ["json", "text", "lcov"],
      clean: true,
      reportsDirectory: "coverage",
      include: ["packages/*/src/**"],
      exclude: ["**/index.ts", "**/deterministic.ts", "**/test-e2e/**"],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
    },
  },
});
