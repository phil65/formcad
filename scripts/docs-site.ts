/**
 * Builds the guides (`docs/site/`, zensical.toml) into `_site/docs`, published next to the
 * playground and the API reference.
 *
 * The recipe manual's chapters come from `docs/agent/references/`. Their code fences carry notes for
 * the test suite (```json recipe size=60x40x5) that the site's Markdown parser doesn't know, and it
 * reads lists and tables a little differently: `docs/site/manual/` (not in git) has adapted copies.
 *
 * `bun scripts/docs-site.ts` builds; `--serve` previews.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FROM = "docs/agent/references";
const TO = "docs/site/manual";

/** GitHub's Markdown -> what the site's parser (Python-Markdown) reads the same way. */
function forSite(markdown: string): string {
  const out: string[] = [];
  let fence = false; // inside a code block that is not part of a list
  let item = 0; // width of the current list item's marker ("- " 2, "1. " 3), 0 outside a list
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) {
      fence = !fence;
      item = 0;
    } else if (!fence) {
      const marker = /^(?:[-*]|\d+\.) /.exec(line);
      if (marker) {
        // a list item right after an indented paragraph needs a blank line
        if (/^ +\S/.test(out.at(-1) ?? "")) out.push("");
        item = marker[0].length;
      } else if (item && line.startsWith(" ".repeat(item))) {
        // content of a list item is indented by 4
        out.push(" ".repeat(4 - item) + line.replace(/^(\s*```\w+)[ \t]+\S.*$/, "$1"));
        continue;
      } else if (line.trim()) item = 0;
    }
    out.push(
      line
        .replace(/^(```\w+)[ \t]+\S.*$/, "$1")
        // GitHub needs `a \| b` in a table's code; the parser would show the backslash
        .replace(/^\|.*$/, (row) => row.replace(/`[^`]*`/g, (code) => code.replaceAll("\\|", "|"))),
    );
  }
  return out.join("\n");
}

rmSync(TO, { recursive: true, force: true });
mkdirSync(TO, { recursive: true });
for (const name of readdirSync(FROM).filter((f) => f.endsWith(".md"))) {
  const markdown = readFileSync(join(FROM, name), "utf8");
  const page = forSite(markdown);
  writeFileSync(join(TO, name), page);
}

const zensical = ["uvx", "--python", "3.14", "--from", "zensical>=0.1.6,<0.2", "zensical"];
const args = process.argv.includes("--serve") ? ["serve"] : ["build", "--clean", "--strict"];
const { exitCode } = Bun.spawnSync([...zensical, ...args], { stdio: ["inherit", "inherit", "inherit"] });
process.exit(exitCode);
