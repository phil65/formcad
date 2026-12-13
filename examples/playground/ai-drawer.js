import { mountAcpChat } from "acp-web/ui";
import { CAD_AGENT_GUIDE, init } from "./dist/index.js";
import { createMcpHandler } from "./dist/mcp.js";

/** Kept from the drawer before acp-web/ui: saved keys and settings carry over. */
const STORAGE_KEY = "formcad:acp-web:settings:v1";

const CAD_SYSTEM_PROMPT = `You are FormCAD AI, an expert mechanical CAD engineer running inside the live FormCAD browser playground.

Every time you call \`build_recipe\`, the 3D B-Rep viewport, parameter sliders, and Recipe JSON editor update LIVE for the user!

Playground workflow rules:
1. The user's currently open model is always seeded as \`modelId: "active"\`. Each message carries a compact playground context (resource \`formcad://playground/context\`: the recipe's name, params, step ids and ops, outputs, and the face picked in the viewport). Call \`get_active_recipe\` first if you need its exact steps before editing.
2. Call \`get_recipe_schema\` if you are unsure of any FormCAD op syntax.
3. Target \`modelId: "active"\` when patching the current model or passing a complete \`recipe\` for a new part from scratch.
4. Always include \`preview: true\` on \`build_recipe\` to visually verify your geometry before answering.
5. Check DFM printability warnings returned by \`build_recipe\` and mention key dimensions & mass/volume concisely in your reply.
6. There is no disk here: \`exports\` and \`outputPath\` are skipped (the build is still stored and shown). To get a file, tell the user to use the Export buttons at the bottom of the 3D view (STEP, 2D SVG, 3MF, STL, GLB).
7. These playground instructions take precedence over any generic process skills you may have (e.g. "brainstorm before building" or "write a plan first"): act directly with the formcad tools and show the result in the viewport.

${CAD_AGENT_GUIDE}`;

const STARTER_PROMPTS = [
  {
    label: "NEMA-17 motor mount",
    prompt:
      "Design a parametric 60mm NEMA-17 stepper motor mounting bracket (31mm bolt square with 4× M3 clearance holes, 22.5mm center pilot bore, 6mm thick plate with rounded corners, plus a perpendicular base flange with 2× M4 mounting holes). Build it with preview: true and verify it visually.",
  },
  {
    label: "Add 4× M4 counterbored holes",
    prompt:
      "Inspect the active recipe, then patch it to add 4 symmetric M4 counterbored mounting holes near the corners with clean edge clearance. Render a preview and confirm DFM.",
  },
  {
    label: "DFM & overhang check",
    prompt:
      "Inspect the active model with preview (highlightOverhangs: true), report any DFM printability issues or thin walls, and suggest or apply improvements.",
  },
  {
    label: "Compare 3 wall variants",
    prompt:
      "Inspect the active recipe and run compare_variants across 3 thickness/size variants with preview: true so we can compare size, volume and whether its expect and checks hold side by side.",
  },
];

/**
 * The `/` menu (acp-web page prompts): filled in by the chat and sent as the user's message, so
 * they work with every agent. They name formcad's tools and their arguments (`ts/mcp.ts`).
 */
const PROMPTS = [
  {
    name: "fillet",
    title: "Fillet edges",
    description: "Round the edges of the picked face (or the outer vertical edges) of the active model",
    arguments: [{ name: "radius", description: "Fillet radius in mm", required: true }],
    template:
      'Round edges of the active model with a {radius} mm fillet: the edges around the face picked in the viewport (see the playground context), or the outer vertical edges when nothing is picked. Find them with `inspect_model` (`modelId: "active"`, `edges: true`, `near` the picked point), add the radius as a param, patch the recipe with `build_recipe` (`modelId: "active"`, `patches`, `preview: true`) and say which edges you rounded.',
  },
  {
    name: "explain",
    title: "Explain the recipe",
    description: "Explain the active recipe, or one step or param of it",
    arguments: [{ name: "focus", description: "A step id or param name (optional)" }],
    template: ({ focus }) =>
      focus?.trim()
        ? `Explain \`${focus.trim()}\` in the active recipe: what it builds or controls, what it depends on and what changes with it (\`validate_recipe\` with \`modelId: "active"\` and \`focus: "${focus.trim()}"\`). Don't change the recipe.`
        : 'Explain the active recipe step by step: what each step builds, how the params drive it and what the outputs are (`validate_recipe` with `modelId: "active"` and `outline: true`). Keep it short and don\'t change the recipe.',
  },
  {
    name: "check-print",
    title: "Printability check",
    description: "3D-printing check of the active model, with an overhang preview",
    arguments: [{ name: "material", description: "PLA (default), PETG, ABS, ASA, TPU, Nylon, Resin" }],
    template: ({ material }) => {
      const printability = material?.trim() ? `{ "material": "${material.trim()}" }` : "{}";
      return `Check whether the active model prints well: \`inspect_model\` with \`modelId: "active"\` and \`printability: ${printability}\`, then \`render_preview_png\` with \`modelId: "active"\` and \`highlightOverhangs: true\`. Report the verdict per body, overhangs, the thinnest wall and the mass, and suggest fixes; don't change the recipe unless I ask.`;
    },
  },
  {
    name: "variant",
    title: "Compare a variant",
    description: "Compare the active model with one param changed, without changing it",
    arguments: [
      { name: "param", description: "A param of the recipe", required: true },
      { name: "value", description: "Its new value (a number)", required: true },
    ],
    template:
      'Compare the active model with `{param}` = {value}, without changing it: `compare_variants` (`modelId: "active"`, variants `{ "label": "current", "params": {} }` and `{ "label": "{param}={value}", "params": { "{param}": {value} } }`, `preview: true`), then `diff_models` (`modelId: "active"`, `afterParamOverrides: { "{param}": {value} }`) for what is added and removed. Report size, volume, any `expect` or `checks` that no longer hold, and whether the change is worth applying.',
  },
];

const RECIPE_RESOURCE_URI = "formcad://playground/recipe";
const CONTEXT_RESOURCE_URI = "formcad://playground/context";
/** Steps listed in the per-message context; a longer recipe is cut with a count. */
const CONTEXT_MAX_STEPS = 40;

/**
 * What `get_active_recipe` and the "Current recipe" resource give: the active recipe (with the
 * slider values), loaded STEP assets, reference features and the viewport selection, as JSON.
 */
function activeRecipeJson(base, { getActiveRecipe, getSelectionSummary, getReferenceSummary, listAssets }) {
  const recipe = getActiveRecipe();
  const sel = getSelectionSummary?.() ?? "";
  const refSummary = getReferenceSummary?.() ?? "";
  const loadedAssets = base?.listAssets?.() ?? listAssets?.() ?? [];
  if (recipe) base?.setModel("active", recipe);
  return JSON.stringify(
    {
      modelId: "active",
      recipe,
      ...(loadedAssets.length > 0 ? { loadedAssets } : {}),
      ...(refSummary ? { referenceFeatures: refSummary } : {}),
      ...(sel ? { viewportSelection: sel } : {}),
    },
    null,
    2,
  );
}

/**
 * The page context sent with each message (a resource, one line of JSON): the recipe's outline,
 * not its steps' fields (those are a `get_active_recipe` call or the `@` resource away).
 */
function playgroundContext(recipe, selection) {
  if (!recipe && !selection) return null;
  const context = { modelId: "active" };
  if (recipe) {
    const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
    context.recipe = {
      ...(recipe.name ? { name: recipe.name } : {}),
      ...(recipe.params ? { params: recipe.params } : {}),
      steps: steps.slice(0, CONTEXT_MAX_STEPS).map((s) => `${s?.id ?? "?"}:${s?.op ?? "?"}`),
      ...(steps.length > CONTEXT_MAX_STEPS ? { moreSteps: steps.length - CONTEXT_MAX_STEPS } : {}),
      ...(recipe.outputs ? { outputs: recipe.outputs } : {}),
    };
  }
  if (selection) context.viewportSelection = selection;
  return {
    uri: CONTEXT_RESOURCE_URI,
    name: "Playground context",
    mimeType: "application/json",
    text: JSON.stringify(context),
  };
}

/**
 * The playground's MCP server: formcad's tools plus `get_active_recipe`, which reads the live
 * viewport. Served to every agent: in-browser BYOK and, over ACP (`mcp/message`), bridge/remote agents.
 */
function withPlaygroundTools(base, deps) {
  const activeRecipeTool = {
    name: "get_active_recipe",
    description:
      "Returns the currently active FormCAD recipe JSON, slider overrides, loaded STEP brownfield assets & detected mounting features, and any selected B-Rep face or caliper measurement from the 3D viewport.",
    inputSchema: { type: "object", properties: {} },
  };
  return {
    async handleRequest(req) {
      if (req.method === "tools/list") {
        const resp = await base.handleRequest(req);
        if (resp?.result?.tools) resp.result.tools = [...resp.result.tools, activeRecipeTool];
        return resp;
      }
      if (req.method === "tools/call" && req.params?.name === activeRecipeTool.name) {
        const text = activeRecipeJson(base, deps);
        return { jsonrpc: "2.0", id: req.id ?? null, result: { content: [{ type: "text", text }] } };
      }
      return base.handleRequest(req);
    },
  };
}

/**
 * Mounts the AI CAD Assistant drawer: acp-web/ui's chat, with formcad's tools, instructions and
 * starter prompts.
 */
export function mountAiDrawer({
  drawerEl,
  toggleBtn,
  getActiveRecipe,
  applyRecipe,
  getSelectionSummary,
  getReferenceSummary,
  captureViewportPng,
  onLayoutChange,
  customFetch,
}) {
  let mcpHandler = null;
  let wasmReady = null;
  const pendingAssets = new Map();

  function ensureMcpHandler() {
    if (mcpHandler) return mcpHandler;
    mcpHandler = createMcpHandler({ browserMode: true, onModelBuilt: ({ recipe }) => applyRecipe(recipe) });
    for (const [name, stepText] of pendingAssets) mcpHandler.setAsset(name, stepText);
    return mcpHandler;
  }

  /** Keeps the stateful "active" model in step with the editor and sliders. */
  function syncActiveModel() {
    const recipe = getActiveRecipe();
    if (recipe && mcpHandler) mcpHandler.setModel("active", recipe);
  }

  const recipeDeps = {
    getActiveRecipe,
    getSelectionSummary,
    getReferenceSummary,
    listAssets: () => [...pendingAssets.keys()],
  };

  // The selection shows next to the composer (the chat's `composer` slot).
  const selectionEl = document.createElement("span");
  selectionEl.slot = "composer";
  selectionEl.className = "ai-selection";
  drawerEl.append(selectionEl);

  const chat = mountAcpChat(drawerEl, {
    title: "✨ AI Agent",
    appName: "FormCAD Playground",
    clientInfo: { name: "formcad-playground", title: "FormCAD Playground", version: "0.7.3" },
    storageKey: STORAGE_KEY,
    theme: "dark",
    closable: true,
    // Code blocks and diffs highlighted with @pierre/highlights, loaded on the first code block.
    highlight: { langs: ["typescript", "json", "python", "shellscript", "diff"] },
    systemPrompt: CAD_SYSTEM_PROMPT,
    // The formcad WebAssembly kernel loads before the first connect; the tools need it.
    prepare: () => (wasmReady ??= init(new URL("./pkg/formcad_bg.wasm", import.meta.url))),
    mcpServers: () => {
      ensureMcpHandler();
      syncActiveModel();
      return { formcad: withPlaygroundTools(mcpHandler, recipeDeps) };
    },
    // A compact outline of the active recipe and the picked face, sent with each message as a
    // resource (the full recipe is `get_active_recipe` or the "Current recipe" resource).
    getContext: () => {
      syncActiveModel();
      return playgroundContext(getActiveRecipe(), getSelectionSummary?.() ?? "");
    },
    prompts: PROMPTS,
    resources: [
      {
        uri: RECIPE_RESOURCE_URI,
        name: "Current recipe",
        description: "The active recipe as JSON (slider values, loaded STEP assets, viewport selection)",
        mimeType: "application/json",
        read: () => activeRecipeJson(mcpHandler, recipeDeps),
      },
    ],
    attachments: captureViewportPng
      ? [
          {
            label: "📷 Send 3D view",
            title: "Attach a PNG screenshot of your current 3D camera angle to this prompt",
            capture: captureViewportPng,
          },
        ]
      : [],
    byokOptions: { maxSteps: 10 },
    // Claude Code (claude-agent-acp): no own tools, no global MCP config: only the playground's
    // formcad server. Other agents ignore this.
    sessionMeta: (mode) => (mode === "byok" ? undefined : { claudeCode: { options: { tools: [], strictMcpConfig: true } } }),
    bridgeCommand: (origin) =>
      `npx acp-web bridge --agent claude-agent-acp --unset-env ANTHROPIC_API_KEY --allow-origin ${origin}`,
    emptyState: {
      title: "Design & inspect B-Rep CAD with ACP",
      description:
        "Every edit runs directly through FormCAD WASM in your browser. The agent builds exact solids, renders 4-view PNGs to inspect its work, and live-updates the 3D viewport.",
    },
    starterPrompts: STARTER_PROMPTS,
    placeholder: "Ask AI to design or modify this CAD part… (Enter to send, Shift+Enter for newline)",
    fetch: customFetch,
  });

  drawerEl.addEventListener("acp-open", () => {
    toggleBtn.classList.add("active");
    onLayoutChange?.(true);
  });
  drawerEl.addEventListener("acp-close", () => {
    toggleBtn.classList.remove("active");
    onLayoutChange?.(false);
  });
  toggleBtn.addEventListener("click", () => chat.toggle());

  return {
    chat,
    open: () => chat.open(),
    close: () => chat.close(),
    isOpen: () => chat.isOpen,
    updateSelectionContext(summary) {
      selectionEl.textContent = summary ? `Selected: ${summary}` : "";
      selectionEl.title = selectionEl.textContent;
    },
    registerAsset(name, stepText) {
      pendingAssets.set(name, stepText);
      mcpHandler?.setAsset(name, stepText);
    },
    setCustomFetch: (fn) => chat.setFetch(fn),
    configure: (patch) => chat.updateSettings(patch),
    sendPrompt: (text) => chat.send(text),
  };
}
