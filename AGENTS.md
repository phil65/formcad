# AGENTS.md

B-Rep CAD engine: the Rust kernel `solidcore`, compiled to WASM and a native Node addon, under a
TypeScript API, JSON recipes, a CLI and an MCP server. This file is for working **on** formcad. To
build parts **with** it, read `docs/agent/SKILL.md`.

## Commands

Needs Rust with the `wasm32-unknown-unknown` target, Bun, and `wasm-bindgen-cli` in exactly the
version `Cargo.toml` pins.

```bash
bun install
bun run build            # pkg/ (WASM, slow) + dist/ (TypeScript)
bun run build:ts         # enough when no Rust changed
bun run typecheck        # bun check; tsc only builds dist/ and checks the packed package
bun run lint             # bun lint, warnings fail
bun run fmt              # bun fmt, not on generated files
bun run test --parallel=4   # all Bun tests, faster (60 s per test: the kernel is slow at some shapes)
bun test test/ops.test.ts   # one file
bun run test:all         # Bun tests, Node smoke test, npm pack test
bun run gen:agent-docs   # after changing an op, the schema or docs/agent/
bun run playground       # http://localhost:4173
```

`init()` prefers the native addon in Node and Bun when there is one (`bun run build:native`) and falls
back to WASM. After a Rust change rebuild the one you test with, or you test the old kernel;
`FORMCAD_BACKEND=wasm|native` forces one.

**Build the kernel locally as little as possible.** After a solidcore bump each target takes 25 to 45 minutes
on a busy machine and slows everything else down. TypeScript work needs no Rust build (`build:ts`). For a
Rust change or a bump build one target once, the native one, test with it and leave WASM to CI. A
fresh worktree also needs `pkg/`: copy it from another checkout instead of building it (its types may be
older than the bridge). The Rust unit tests
(`cargo test --lib`) run in CI too, in one native job. No extra kernel builds (`cargo check`, profiler features, an old revision to compare with) unless the owner asks.

## Layout

- `src/`: the Rust bridge to solidcore (`core.rs` shared, `wasm.rs` and `napi.rs` per target).
- `ts/ops/`: one module per recipe operation, registered in `OP_LIST` (`ts/ops/index.ts`).
- `ts/recipe.ts` (the runner), `ts/schema.ts`, `ts/solid.ts` (the imperative API), `ts/mcp.ts`; the
  CLI is a thin layer over the MCP tools.
- `docs/site/`: the guides at https://phil65.github.io/formcad/docs/ (`bun run docs:site`); they include
  sections of the README (`<!-- --8<-- [start:name] -->` markers) and the manual's chapters.
- `docs/agent/`: the manual shipped to agents. `docs/kernel.md`: what we know about the kernel.
- `evals/`: did a release help agents? Tasks, their graders and references, run by RepoDeck (`evals/README.md`).

## Rules

- A new op is its module in `ts/ops/`, a line in `OP_LIST` and its type in `RecipeStep`. Schema,
  validation, catalog and reference come from that.
- Never edit generated files: `ts/agent-docs.ts`, `docs/agent/references/operations.md`,
  `test/generated/`. Change the source and run `bun run gen:agent-docs`; a test compares them.
- `formcad/schema`, `outline`, `manual`, `agent-docs`, `ops` and `timeline` load without the engine: no
  imports from `ts/solid.ts`, `ts/recipe.ts` or `pkg/` there (`test/engine-free.test.ts`).
- No runtime npm dependencies. The native packages are added to `package.json` by the release, not
  in the repo.
- Every example in `docs/agent/` and `docs/typescript-api.md` is run by the tests.
- Errors and warnings are read by agents: say what is wrong and what to write instead.
- All `solidcore*` entries in `Cargo.toml` move to the same rev together (steps: task `sync-solidcore`
  in `.repodeck.toml`). Note kernel bugs and
  speed findings in `docs/kernel.md`.
- `evals/` compares published versions with RepoDeck's runner (`evals/README.md`); it uses model quota too.
- `bun evals/check-reference.ts` is free and checks the graders.
- User-visible changes get a line under `[Unreleased]` in `CHANGELOG.md`.
- Ideas already evaluated, with the reasons: `docs/roadmap.md` and `docs/plans/`. Look there first.

## Releases

The version is in `package.json`, `Cargo.toml` and `Cargo.lock`. A pushed tag `vX.Y.Z` builds the
native packages and publishes to npm through Trusted Publishing.
