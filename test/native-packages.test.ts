import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { NATIVE_TARGETS, nativePackageFor } from "../ts/native-packages.js";

describe("native platform packages", () => {
  test("the repo's package.json has none: the release adds them before npm publish", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg.optionalDependencies).toBeUndefined();
    expect(new Set(NATIVE_TARGETS.map((t) => t.name)).size).toBe(NATIVE_TARGETS.length);
  });

  test("the platform picks its package, musl and glibc apart", () => {
    expect(nativePackageFor("linux", "x64", () => false)).toBe("formcad-linux-x64-gnu");
    expect(nativePackageFor("linux", "x64", () => true)).toBe("formcad-linux-x64-musl");
    expect(nativePackageFor("linux", "arm64", () => false)).toBe("formcad-linux-arm64-gnu");
    expect(nativePackageFor("linux", "arm64", () => true)).toBe("formcad-linux-arm64-musl");
    expect(nativePackageFor("darwin", "arm64", () => false)).toBe("formcad-darwin-arm64");
  });

  test("no package for a platform without a build (WASM then)", () => {
    expect(nativePackageFor("win32", "x64", () => false)).toBeUndefined();
    expect(nativePackageFor("darwin", "x64", () => false)).toBeUndefined();
    expect(nativePackageFor("linux", "riscv64", () => false)).toBeUndefined();
  });

  test("musl is asked only where both libcs have a build", () => {
    let asked = false;
    nativePackageFor("darwin", "arm64", () => {
      asked = true;
      return false;
    });
    expect(asked).toBe(false);
  });
});
