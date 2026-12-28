import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Plugin } from "vite";

/** The directories the id walks, relative to the client root */
const SOURCE_DIRS = ["src", "components", "public/audio"];

/** The root files the id covers, relative to the client root */
const ROOT_FILES = [
  "package.json",
  "vite.config.ts",
  "vitest.config.ts",
  "codegen.plugin.ts",
  "fontpreload.plugin.ts",
  "buildStamp.plugin.ts",
];

/** The file the bundle is served with, and the one the browser compares against */
const STAMP_FILE = "build.txt";

/** One file the id hashes */
export interface BuildStampEntry {
  /** The file's path, relative to the client root */
  path: string;
  /** The file's bytes */
  bytes: Uint8Array;
}

/**
 * The sha256 over the sorted paths and bytes, the first eight hex chars: the same
 * files in any order hash the same, so the id depends on the tree and not on the
 * walk.
 */
export function buildStampId(entries: BuildStampEntry[]): string {
  const hash = createHash("sha256");
  const sorted = [...entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  for (const entry of sorted) {
    hash.update(entry.path).update(entry.bytes);
  }
  return hash.digest("hex").slice(0, 8);
}

/** Every file under one directory, relative to the client root */
const walk = (root: string, dir: string): BuildStampEntry[] => {
  const entries: BuildStampEntry[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() ?? "";
    for (const found of readdirSync(join(root, current), {
      withFileTypes: true,
    })) {
      const path = current ? current + "/" + found.name : found.name;
      if (found.isDirectory()) {
        stack.push(path);
      } else if (found.isFile()) {
        entries.push({ path, bytes: readFileSync(join(root, path)) });
      }
    }
  }
  return entries;
};

/** The id for a client root, over its sources and its config */
export function collectBuildStampId(root: string): string {
  const entries: BuildStampEntry[] = [];
  for (const dir of SOURCE_DIRS) {
    if (existsSync(join(root, dir))) entries.push(...walk(root, dir));
  }
  for (const file of ROOT_FILES) {
    if (existsSync(join(root, file))) {
      entries.push({ path: file, bytes: readFileSync(join(root, file)) });
    }
  }
  return buildStampId(entries);
}

/**
 * The build id, computed once per process: `__STOAT_BUILD_ID__` is defined for the
 * app so the stale service-worker check can compare the bundle's own id with the
 * served one, and `build.txt` carries the same id so the two agree.
 */
export default function buildStamp(): Plugin {
  const root = fileURLToPath(new URL(".", import.meta.url));
  let id: string | null = null;

  const stamp = (): string => id ?? (id = collectBuildStampId(root));

  return {
    name: "build-stamp",
    config() {
      return { define: { __STOAT_BUILD_ID__: JSON.stringify(stamp()) } };
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: STAMP_FILE,
        source: stamp() + "\n",
      });
    },
  };
}
