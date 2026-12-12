/**
 * The prebuilt native addons: one npm package per platform, each an optional dependency of
 * `formcad` holding `formcad.node`. npm and bun install the one whose `os`, `cpu` (and
 * `libc`) match; `init()` loads it when no local build (`native/`) is there.
 * `scripts/native-packages.ts` writes their `package.json` files from this list.
 */
export interface NativeTarget {
  /** npm package name. */
  name: string;
  /** `process.platform`. */
  os: "linux" | "darwin";
  /** `process.arch`. */
  cpu: "x64" | "arm64";
  /** Linux only: the C library the addon links against. */
  libc?: "glibc" | "musl";
}

export const NATIVE_TARGETS: readonly NativeTarget[] = [
  { name: "formcad-linux-x64-gnu", os: "linux", cpu: "x64", libc: "glibc" },
  { name: "formcad-linux-x64-musl", os: "linux", cpu: "x64", libc: "musl" },
  { name: "formcad-linux-arm64-gnu", os: "linux", cpu: "arm64", libc: "glibc" },
  { name: "formcad-linux-arm64-musl", os: "linux", cpu: "arm64", libc: "musl" },
  { name: "formcad-darwin-arm64", os: "darwin", cpu: "arm64" },
];

/** The package with this platform's addon, or `undefined` when there is none. */
export function nativePackageFor(platform: string, arch: string, musl: () => boolean): string | undefined {
  const candidates = NATIVE_TARGETS.filter((t) => t.os === platform && t.cpu === arch);
  if (candidates.length <= 1) return candidates[0]?.name;
  const libc = musl() ? "musl" : "glibc";
  return candidates.find((t) => t.libc === libc)?.name;
}
