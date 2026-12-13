/**
 * Builds the guides (`docs/site/`, zensical.toml) into `_site/docs`, published next to the
 * playground and the API reference.
 *
 * The recipe manual's chapters come from `docs/agent/references/`. Their code fences carry notes for
 * the test suite (```json recipe size=60x40x5) that the site's Markdown parser doesn't know, so
 * the copies in `docs/site/manual/` (not in git) keep the language only.
 *
 * `bun scripts/docs-site.ts` builds; `--serve` previews.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FROM = "docs/agent/references";
const TO = "docs/site/manual";

rmSync(TO, { recursive: true, force: true });
mkdirSync(TO, { recursive: true });
for (const name of readdirSync(FROM).filter((f) => f.endsWith(".md"))) {
  const markdown = readFileSync(join(FROM, name), "utf8");
  writeFileSync(join(TO, name), markdown.replace(/^(\s*```\w+)[ \t]+\S.*$/gm, "$1"));
}

const zensical = ["uvx", "--python", "3.14", "--from", "zensical>=0.1.6,<0.2", "zensical"];
const args = process.argv.includes("--serve") ? ["serve"] : ["build", "--clean", "--strict"];
const { exitCode } = Bun.spawnSync([...zensical, ...args], { stdio: ["inherit", "inherit", "inherit"] });
process.exit(exitCode);
