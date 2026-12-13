# Command line

`npx formcad --help` lists every command and flag. Recipes are JSON files, by convention
`*.cad.json`; [the recipe manual](manual/recipes.md) describes them.

--8<-- "README.md:cli"

## Useful flags

| Flag | For | |
|---|---|---|
| `-p name=value` | build, inspect, diff | set a parameter |
| `-o FILE` | build, diff, compare, call | write a file; the extension picks the format (`.step`, `.3mf`, `.stl`, `.glb`, `.svg`, `.png`, `.apng` for `build`) |
| `--view VIEW` | build | camera of a PNG: `iso`, `front`, `top`, ... or `azimuth,elevation` |
| `--strict` | build, inspect | a warning fails the build |
| `--json` | build, inspect | print one JSON object instead of text |
| `--no-param-check` | build | skip building the model again at the ends of every parameter range |

The exit status is 1 when a tool fails or a build or check reports a problem, so `formcad build`
works as a CI check. Warnings don't change it, unless you pass `--strict`.
