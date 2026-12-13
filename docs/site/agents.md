# Agents and MCP

FormCAD has an MCP server with the same tools as the [command line](cli.md): validate and build a
recipe, inspect faces and edges, render previews, compare variants, export.

```json
{
  "mcpServers": {
    "formcad": { "command": "npx", "args": ["-y", "formcad", "mcp"] }
  }
}
```

`formcad tools` lists the tools, and `formcad call TOOL JSON` runs one from a shell.

## The manual as a skill

The [recipe manual](manual/recipes.md) on this site is written for agents too. The npm package ships
it in `docs/agent/`, with a
[`SKILL.md`](https://github.com/phil65/formcad/blob/main/docs/agent/SKILL.md) that adds the plan,
build and verify workflow: copy the folder into your agent's skills directory. Over MCP an agent
reads the same text with the `read_manual` tool.

An application with its own tools can ship the chapters with its own `SKILL.md`; they are available
as data:

```ts
import { AGENT_REFERENCE_DOCS } from "formcad/agent-docs";

for (const doc of AGENT_REFERENCE_DOCS) console.log(doc.name, doc.description);
```
