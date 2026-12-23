/**
 * The agent manual by section: one operation or value type of `operations.md` (`fillet`,
 * `loopSpec`, ...) instead of the whole file (some 60 KB), and a search by words. Pure text: it
 * loads no engine, so hosts can serve it anywhere (`formcad/manual`).
 */
import { AGENT_REFERENCE_DOCS } from "./agent-docs.js";
import { suggestName } from "./suggest.js";

/** The reference sections of operations.md (`### hole`, `### loopSpec`, ...) by name. */
const SECTIONS: ReadonlyMap<string, string> = (() => {
  const ops = AGENT_REFERENCE_DOCS.find((d) => d.name === "operations.md")?.markdown ?? "";
  const sections = new Map<string, string>();
  for (const part of ops.split(/^(?=### )/m).slice(1)) {
    const heading = /^### `?([A-Za-z0-9]+)`?/.exec(part);
    if (heading) sections.set(heading[1], part.split(/^(?=## )/m)[0].trimEnd());
  }
  return sections;
})();

/**
 * The topics of the hand-written references, by the names agents ask for (`expect`, `when`,
 * `outputs`): each a `## ` section of a reference file, whole (with its `### ` subsections).
 * `when` and `repeat` share one section.
 */
const TOPIC_HEADINGS: readonly (readonly [name: string, file: string, heading: string])[] = [
  ["expressions", "recipes.md", "Parameters and expressions"],
  ["ranges", "recipes.md", "Parameter ranges"],
  ["requires", "recipes.md", "Values a recipe refuses"],
  ["when", "recipes.md", "Optional and repeated steps"],
  ["repeat", "recipes.md", "Optional and repeated steps"],
  ["outputs", "recipes.md", "Outputs"],
  ["expect", "recipes.md", "Expected numbers in the recipe"],
  ["trace", "recipes.md", "The step trace"],
  ["paramCheck", "recipes.md", "The param check"],
  ["patterns", "placement.md", "Patterns"],
  ["groups", "placement.md", "Groups"],
  ["components", "placement.md", "Components"],
  ["anchors", "placement.md", "Anchors"],
  ["checks", "placement.md", "Checks between parts"],
];

const TOPICS: ReadonlyMap<string, string> = (() => {
  const topics = new Map<string, string>();
  for (const [name, file, heading] of TOPIC_HEADINGS) {
    const md = AGENT_REFERENCE_DOCS.find((d) => d.name === file)?.markdown ?? "";
    const part = md.split(/^(?=## )/m).find((p) => p.startsWith(`## ${heading}`));
    if (part) topics.set(name, `${part.trimEnd()}\n\n(from ${file})`);
  }
  return topics;
})();

/**
 * The names of the manual's sections: every operation and value type of operations.md in
 * manual order, then the topics of the other references (`expect`, `when`, `checks`, ...).
 */
export function manualSectionNames(): string[] {
  return [...SECTIONS.keys(), ...TOPICS.keys()];
}

/** One section of the manual (an operation's fields, types, defaults, example; or a topic), or `undefined`. */
export function manualSection(name: string): string | undefined {
  return SECTIONS.get(name) ?? TOPICS.get(name);
}

/** The section name closest to a misspelled one (`filet` → `fillet`, `output` → `outputs`), if any is close. */
export function suggestManualSection(name: string): string | undefined {
  return suggestName(name, manualSectionNames());
}

/** A section found by `findManualSections`. */
export interface ManualMatch {
  name: string;
  /** The first sentence of its description. */
  summary: string;
}

/** The first sentence of a section's description (the first prose line after its heading). */
function summaryOf(section: string): string {
  const line = section
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("|") && !l.startsWith("```") && !l.startsWith("#"));
  if (!line) return "";
  const end = line.search(/\.(\s|$)/);
  return end >= 0 ? line.slice(0, end + 1) : line;
}

/**
 * The sections that best match the query's words (`"round edges"`, `"thread"`): a word that is
 * a section's name counts most, then one in its name or heading, then one in its description,
 * then one anywhere in it. Best first, at most `limit`.
 */
export function findManualSections(query: string, limit = 5): ManualMatch[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
  if (words.length === 0) return [];
  const scored: { name: string; section: string; score: number }[] = [];
  for (const [name, section] of [...SECTIONS, ...TOPICS]) {
    const lname = name.toLowerCase();
    // a topic's heading says more than its name (`## Optional and repeated steps` for `when`)
    const heading = section.slice(0, section.indexOf("\n") >>> 0).toLowerCase();
    const summary = summaryOf(section).toLowerCase();
    const body = section.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (lname === w) score += 10;
      else if (lname.includes(w) || heading.includes(w)) score += 5;
      if (summary.includes(w)) score += 3;
      else if (body.includes(w)) score += 1;
    }
    if (score > 0) scored.push({ name, section, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, section }) => ({ name, summary: summaryOf(section) }));
}
