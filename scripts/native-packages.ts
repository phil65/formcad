// The platform packages with the prebuilt native addon (ts/native-packages.ts lists them).
//
//   bun scripts/native-packages.ts sync
//     sets package.json's optionalDependencies to every platform package at formcad's version.
//     The release job runs it just before `npm publish`, after publishing the platform packages:
//     the repo's package.json has none, so installs here and the lockfile never need them.
//   bun scripts/native-packages.ts pack <package-name> <formcad.node> <out-dir>
//     writes one platform package (package.json, formcad.node, LICENSE, NOTICE) for `npm publish`
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NATIVE_TARGETS } from "../ts/native-packages.js";

const ROOT = path.resolve(import.meta.dir, "..");
const rootPkgPath = path.join(ROOT, "package.json");
const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
const [command, ...args] = process.argv.slice(2);

if (command === "sync") {
  rootPkg.optionalDependencies = Object.fromEntries(NATIVE_TARGETS.map((t) => [t.name, rootPkg.version]));
  writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`);
  console.log(`optionalDependencies: ${NATIVE_TARGETS.length} platform packages at ${rootPkg.version}`);
} else if (command === "pack" && args.length === 3) {
  const [name, addon, outDir] = args as [string, string, string];
  const target = NATIVE_TARGETS.find((t) => t.name === name);
  if (!target) throw new Error(`Unknown platform package ${name}: ${NATIVE_TARGETS.map((t) => t.name).join(", ")}`);
  const platform = [target.os, target.cpu, target.libc].filter(Boolean).join(" ");
  const pkg = {
    name,
    version: rootPkg.version,
    description: `formcad's native Node-API geometry kernel for ${platform} (installed by formcad as an optional dependency)`,
    license: rootPkg.license,
    repository: rootPkg.repository,
    homepage: rootPkg.homepage,
    os: [target.os],
    cpu: [target.cpu],
    ...(target.libc ? { libc: [target.libc] } : {}),
    main: "formcad.node",
    files: ["formcad.node", "LICENSE", "NOTICE"],
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  copyFileSync(addon, path.join(outDir, "formcad.node"));
  for (const f of ["LICENSE", "NOTICE"]) copyFileSync(path.join(ROOT, f), path.join(outDir, f));
  console.log(`${name}@${pkg.version} -> ${outDir}`);
} else {
  console.error("usage: native-packages.ts sync | pack <package-name> <formcad.node> <out-dir>");
  process.exit(2);
}
