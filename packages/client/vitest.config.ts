import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import solidPlugin from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

import buildStamp from "./buildStamp.plugin";
import codegenPlugin from "./codegen.plugin";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [solidPlugin(), buildStamp(), codegenPlugin()],
  resolve: {
    alias: {
      "styled-system": root + "styled-system",
      ...readdirSync(root + "components").reduce(
        (p, f) => ({
          ...p,
          [`@revolt/${f}`]: root + "components/" + f,
        }),
        {},
      ),
      "@stoat/lib": root + "src/lib",
    },
  },
  test: {
    // vite-plugin-solid defaults the test environment to jsdom. Pin node so the
    // suites that never touch the DOM keep it, and let the one that renders a
    // component opt in with its own `@vitest-environment` docblock.
    environment: "node",
    include: ["**/*.test.ts"],
    server: {
      deps: {
        // solid-forms core imports the `fast-deep-equal/es6` directory, which
        // Node's ESM loader rejects; inlining keeps Vite's resolver in the loop.
        inline: ["solid-forms"],
      },
    },
  },
});
