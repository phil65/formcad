import {
  AcpClient,
  applyUsageUpdate,
  approveAllPermissions,
  createByokTransport,
  createHttpSseTransport,
  createWebSocketTransport,
  rejectAllPermissions,
} from "acp-web";
import { CAD_AGENT_GUIDE, init } from "./dist/index.js";
import { createMcpHandler } from "./dist/mcp.js";

const STORAGE_KEY = "formcad:acp-web:settings:v1";

/** The bridge's `/health` URL for its WebSocket URL (`ws://host:port` -> `http://host:port/health`). */
function bridgeHealthUrl(wsUrl) {
  return wsUrl.replace(/^ws(s?):\/\//, "http$1://").replace(/\/+$/, "") + "/health";
}

/**
 * The bridge agent's working directory (acp-web >= 0.4.1 reports it on `/health`), used as the ACP
 * session `cwd`: a web page can't know paths on the user's machine. Falls back to `/`.
 */
async function bridgeSessionCwd(wsUrl) {
  try {
    const data = await (await fetch(bridgeHealthUrl(wsUrl))).json();
    const absolute = typeof data.cwd === "string" && /^(\/|[A-Za-z]:[\\/])/.test(data.cwd);
    return absolute ? data.cwd : "/";
  } catch {
    return "/";
  }
}

/** Shows the agent's permission request (ACP v2 `session/request_permission`) to the user. */
async function askPermission(params) {
  const subject = params.subject ?? {};
  let detail = "";
  if (subject.type === "command") {
    detail = `\n\n$ ${subject.command}\n(in ${subject.cwd})`;
  } else if (subject.type === "tool_call" && subject.toolCall?.rawInput !== undefined) {
    detail = `\n\n${JSON.stringify(subject.toolCall.rawInput, null, 2).slice(0, 600)}`;
  }
  const what = params.title || subject.toolCall?.title || "an action";
  return window.confirm(`The agent wants to: ${what}${detail}\n\nAllow this once?`)
    ? approveAllPermissions(params)
    : rejectAllPermissions(params);
}

/**
 * The playground's MCP server: formcad's tools plus `get_active_recipe`, which reads the live
 * viewport. Served to every agent: in-browser BYOK and, over ACP (`mcp/message`), bridge/remote agents.
 */
function withPlaygroundTools(base, { getActiveRecipe, getSelectionSummary, getReferenceSummary }) {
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
        const recipe = getActiveRecipe();
        const sel = getSelectionSummary?.() ?? "";
        const refSummary = getReferenceSummary?.() ?? "";
        const loadedAssets = base.listAssets?.() ?? [];
        if (recipe) base.setModel("active", recipe);
        const text = JSON.stringify(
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
        return { jsonrpc: "2.0", id: req.id ?? null, result: { content: [{ type: "text", text }] } };
      }
      return base.handleRequest(req);
    },
  };
}

const PROVIDER_PRESETS = {
  openrouter: {
    label: "OpenRouter (CORS)",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    models: [
      { id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" },
      { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro" },
      { id: "openai/gpt-4.1", name: "GPT-4.1" },
      { id: "anthropic/claude-3.7-sonnet", name: "Claude 3.7 Sonnet" },
      { id: "deepseek/deepseek-r1", name: "DeepSeek R1" },
    ],
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    models: [
      { id: "gpt-4.1", name: "GPT-4.1" },
      { id: "gpt-4.1-mini", name: "GPT-4.1 Mini" },
      { id: "o4-mini", name: "o4-mini" },
    ],
  },
  ollama: {
    label: "Local Ollama",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5-coder:14b",
    models: [
      { id: "qwen2.5-coder:14b", name: "Qwen 2.5 Coder 14B" },
      { id: "llama3.3", name: "Llama 3.3" },
    ],
  },
  custom: {
    label: "Custom OpenAI-compatible",
    baseUrl: "",
    defaultModel: "",
    models: [],
  },
};

const CAD_SYSTEM_PROMPT = `You are FormCAD AI, an expert mechanical CAD engineer running inside the live FormCAD browser playground.

Every time you call \`build_recipe\`, the 3D B-Rep viewport, parameter sliders, and Recipe JSON editor update LIVE for the user!

Playground workflow rules:
1. The user's currently open model is always seeded as \`modelId: "active"\`. Call \`get_active_recipe\` first if you need to inspect its exact steps/parameters before editing.
2. Call \`get_recipe_schema\` if you are unsure of any FormCAD op syntax.
3. Target \`modelId: "active"\` when patching the current model or passing a complete \`recipe\` for a new part from scratch.
4. Always include \`preview: true\` on \`build_recipe\` to visually verify your geometry before answering.
5. Check DFM printability warnings returned by \`build_recipe\` and mention key dimensions & mass/volume concisely in your reply.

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

/** Local Ollama and custom servers (llama.cpp, vLLM, ...) often run without a key. */
function keyRequired(provider) {
  return provider !== "ollama" && provider !== "custom";
}

/** A connect that was overtaken by a reset ("New", new settings); not an error to show. */
class ConnectionReset extends Error {
  constructor() {
    super("Connection was reset");
  }
}

function loadSettings() {
  const defaults = {
    mode: "byok", // "byok" | "bridge" | "http"
    provider: "openrouter",
    baseUrl: PROVIDER_PRESETS.openrouter.baseUrl,
    apiKey: "",
    model: PROVIDER_PRESETS.openrouter.defaultModel,
    bridgeUrl: "ws://127.0.0.1:4174",
    httpUrl: "",
    httpApiKey: "",
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

/**
 * Mounts the ACP-powered AI CAD Assistant drawer into the FormCAD Playground.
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
  const settings = loadSettings();
  let isOpen = false;
  let settingsExpanded =
    settings.mode === "byok" && !settings.apiKey && keyRequired(settings.provider);
  let client = null;
  let sessionId = null;
  /** In-flight connect, so two callers (drawer open + send) share one session. */
  let connecting = null;
  /** Bumped by every reset: a connect started before it must not install its session. */
  let generation = 0;
  /** The session's ACP config options (`configOptions`), as the agent last reported them. */
  let configOptions = [];
  let unsubConfigUpdates = null;
  /**
   * The last turn's tokens and the agent's `usage_update`s folded together (each one is a patch:
   * context fill, window, session cost; a value the agent cleared or never sent is `null`).
   */
  let lastTurnTokens = "";
  let sessionContext = null;
  /** The agent's quota snapshot (`quota/status`, replaced by each `quota/status_update`). */
  let quota = null;
  let unsubQuota = null;
  /** Counts option changes: only the newest one's reply is applied. */
  let optionChangeSeq = 0;
  let optionChangePending = false;
  let busy = false;
  let mcpHandler = null;
  let wasmInitPromise = null;
  const pendingAssets = new Map();

  function ensureMcpHandler() {
    if (mcpHandler) return mcpHandler;
    mcpHandler = createMcpHandler({
      browserMode: true,
      onModelBuilt: ({ recipe }) => {
        applyRecipe(recipe);
      },
    });
    for (const [k, v] of pendingAssets) {
      mcpHandler.setAsset(k, v);
    }
    return mcpHandler;
  }

  async function ensureWasmReady() {
    if (!wasmInitPromise) {
      wasmInitPromise = init(new URL("./pkg/formcad_bg.wasm", import.meta.url));
    }
    await wasmInitPromise;
  }

  // Build drawer DOM structure
  drawerEl.innerHTML = `
    <div class="ai-header">
      <div class="ai-title">
        <span>✨ AI Agent</span>
        <span class="ai-proto-pill">acp-web</span>
      </div>
      <div class="ai-header-actions">
        <button type="button" id="aiSettingsBtn" title="Connection & model settings">⚙ Setup</button>
        <button type="button" id="aiNewChatBtn" title="Start a fresh ACP session">New</button>
        <button type="button" id="aiCloseBtn" title="Close AI drawer">✕</button>
      </div>
    </div>

    <div id="aiConnBar" class="ai-conn-bar">
      <span id="aiConnDot" class="ai-dot"></span>
      <span id="aiConnLabel" class="ai-conn-label"></span>
      <button type="button" id="aiQuickConfigBtn" class="ai-link-btn">Configure</button>
    </div>

    <div id="aiOptionsBar" class="ai-options-bar" style="display:none"></div>

    <div id="aiSettingsPanel" class="ai-settings">
      <div class="ai-field">
        <label for="aiModeSelect">ACP Transport</label>
        <select id="aiModeSelect">
          <option value="byok">BYOK in Browser (OpenRouter / OpenAI / Ollama)</option>
          <option value="bridge">Local ACP Agent (acp-web bridge)</option>
          <option value="http">Remote ACP Server (HTTP/SSE)</option>
        </select>
      </div>

      <div id="aiByokFields" class="ai-mode-group">
        <div class="ai-field">
          <label for="aiProviderSelect">Provider</label>
          <select id="aiProviderSelect">
            <option value="openrouter">OpenRouter (recommended for static browser)</option>
            <option value="openai">OpenAI</option>
            <option value="ollama">Local Ollama (http://localhost:11434/v1)</option>
            <option value="custom">Custom OpenAI-compatible URL</option>
          </select>
        </div>
        <div class="ai-field" id="aiBaseUrlField">
          <label for="aiBaseUrlInput">Base URL</label>
          <input id="aiBaseUrlInput" type="text" placeholder="https://openrouter.ai/api/v1" />
        </div>
        <div class="ai-field">
          <label for="aiApiKeyInput">API Key <span class="ai-muted">(stored locally in browser only)</span></label>
          <input id="aiApiKeyInput" type="password" placeholder="sk-or-v1-..." autocomplete="off" />
        </div>
        <!-- Only for a custom URL: otherwise the model is picked in the drawer's Model option. -->
        <div class="ai-field" id="aiModelField">
          <label for="aiModelInput">Model ID <span class="ai-muted">(others in the Model picker once connected, if the server lists them)</span></label>
          <input id="aiModelInput" type="text" placeholder="e.g. llama-3.1-8b-instruct" />
        </div>
      </div>

      <div id="aiBridgeFields" class="ai-mode-group" style="display:none">
        <div class="ai-field">
          <label for="aiBridgeUrlInput">WebSocket Bridge URL</label>
          <input id="aiBridgeUrlInput" type="text" placeholder="ws://127.0.0.1:4174" />
        </div>
        <div class="ai-hint-box">
          Run any local stdio ACP agent on your machine:
          <code id="aiBridgeCmd"></code>
          <div class="ai-hint-actions">
            <button type="button" id="aiCopyBridgeBtn">Copy command</button>
            <button type="button" id="aiProbeBridgeBtn">Test bridge</button>
          </div>
          <div id="aiBridgeStatus" class="ai-muted"></div>
        </div>
      </div>

      <div id="aiHttpFields" class="ai-mode-group" style="display:none">
        <div class="ai-field">
          <label for="aiHttpUrlInput">ACP Streamable HTTP Endpoint</label>
          <input id="aiHttpUrlInput" type="text" placeholder="https://contexter.net/api/acp" />
        </div>
        <div class="ai-field">
          <label for="aiHttpKeyInput">X-API-Key <span class="ai-muted">(optional)</span></label>
          <input id="aiHttpKeyInput" type="password" placeholder="ctx_..." autocomplete="off" />
        </div>
      </div>

      <div class="ai-settings-footer">
        <button type="button" id="aiSaveSettingsBtn" class="primary">Save & Connect</button>
      </div>
    </div>

    <div id="aiMessages" class="ai-messages"></div>

    <div id="aiContextBar" class="ai-context-bar" style="display:none"></div>

    <form id="aiForm" class="ai-composer">
      <textarea
        id="aiInput"
        rows="2"
        placeholder="Ask AI to design or modify this CAD part… (Enter to send, Shift+Enter for newline)"
      ></textarea>
      <div class="ai-composer-actions">
        <div style="display:flex;align-items:center;gap:8px;min-width:0">
          <label class="ai-attach-view" title="Attach a PNG screenshot of your current 3D camera angle to this prompt">
            <input type="checkbox" id="aiAttachViewChk" />
            <span>📷 Send 3D view</span>
          </label>
          <span id="aiUsageLabel" class="ai-muted"></span>
        </div>
        <div style="display:flex;gap:6px">
          <button type="button" id="aiCancelBtn" style="display:none">Stop</button>
          <button type="submit" id="aiSendBtn" class="primary">Send</button>
        </div>
      </div>
    </form>

    <div id="aiLightbox" class="ai-lightbox" style="display:none">
      <img id="aiLightboxImg" alt="CAD render preview" />
    </div>
  `;

  const $ = (id) => drawerEl.querySelector(`#${id}`);
  const settingsBtn = $("aiSettingsBtn");
  const newChatBtn = $("aiNewChatBtn");
  const closeBtn = $("aiCloseBtn");
  const connDot = $("aiConnDot");
  const connLabel = $("aiConnLabel");
  const quickConfigBtn = $("aiQuickConfigBtn");
  const optionsBar = $("aiOptionsBar");
  const settingsPanel = $("aiSettingsPanel");
  const modeSelect = $("aiModeSelect");
  const byokFields = $("aiByokFields");
  const bridgeFields = $("aiBridgeFields");
  const httpFields = $("aiHttpFields");
  const providerSelect = $("aiProviderSelect");
  const baseUrlField = $("aiBaseUrlField");
  const baseUrlInput = $("aiBaseUrlInput");
  const apiKeyInput = $("aiApiKeyInput");
  const modelField = $("aiModelField");
  const modelInput = $("aiModelInput");
  const bridgeUrlInput = $("aiBridgeUrlInput");
  const bridgeCmdEl = $("aiBridgeCmd");
  const copyBridgeBtn = $("aiCopyBridgeBtn");
  const probeBridgeBtn = $("aiProbeBridgeBtn");
  const bridgeStatusEl = $("aiBridgeStatus");
  const httpUrlInput = $("aiHttpUrlInput");
  const httpKeyInput = $("aiHttpKeyInput");
  const saveSettingsBtn = $("aiSaveSettingsBtn");
  const messagesEl = $("aiMessages");
  const contextBar = $("aiContextBar");
  const formEl = $("aiForm");
  const inputEl = $("aiInput");
  const sendBtn = $("aiSendBtn");
  const cancelBtn = $("aiCancelBtn");
  const attachViewChk = $("aiAttachViewChk");
  const usageLabel = $("aiUsageLabel");
  const lightbox = $("aiLightbox");
  const lightboxImg = $("aiLightboxImg");

  lightbox.addEventListener("click", () => {
    lightbox.style.display = "none";
    lightboxImg.src = "";
  });

  function openLightbox(src) {
    lightboxImg.src = src;
    lightbox.style.display = "flex";
  }

  function syncSettingsUi() {
    modeSelect.value = settings.mode;
    providerSelect.value = settings.provider;
    baseUrlInput.value = settings.baseUrl;
    apiKeyInput.value = settings.apiKey;
    apiKeyInput.placeholder = keyRequired(settings.provider) ? "sk-or-v1-..." : "optional";
    modelInput.value = settings.model;
    bridgeUrlInput.value = settings.bridgeUrl;
    httpUrlInput.value = settings.httpUrl;
    httpKeyInput.value = settings.httpApiKey;

    byokFields.style.display = settings.mode === "byok" ? "flex" : "none";
    bridgeFields.style.display = settings.mode === "bridge" ? "flex" : "none";
    httpFields.style.display = settings.mode === "http" ? "flex" : "none";
    baseUrlField.style.display = settings.provider === "custom" ? "flex" : "none";
    modelField.style.display = settings.provider === "custom" ? "flex" : "none";

    const origin = location.origin && location.origin !== "null" ? location.origin : "https://phil65.github.io";
    bridgeCmdEl.textContent = `npx acp-web bridge --agent claude-agent-acp --unset-env ANTHROPIC_API_KEY --allow-origin ${origin}`;

    settingsPanel.style.display = settingsExpanded ? "flex" : "none";
    updateConnectionBadge();
  }

  function updateConnectionBadge() {
    if (settings.mode === "byok") {
      const ready = Boolean(settings.apiKey || !keyRequired(settings.provider));
      connDot.className = `ai-dot ${ready ? "ok" : "warn"}`;
      connLabel.textContent = ready
        ? `BYOK · ${settings.model || "no model"}`
        : "BYOK · Add API key to start";
    } else if (settings.mode === "bridge") {
      connDot.className = `ai-dot ${client ? "ok" : "idle"}`;
      connLabel.textContent = `Local Bridge · ${settings.bridgeUrl}`;
    } else {
      const ready = Boolean(settings.httpUrl);
      connDot.className = `ai-dot ${ready ? "ok" : "warn"}`;
      connLabel.textContent = ready ? `Remote ACP · ${settings.httpUrl}` : "Remote ACP · Set URL";
    }
  }

  function renderEmptyState() {
    messagesEl.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "ai-empty";
    const title = document.createElement("div");
    title.className = "ai-empty-title";
    title.textContent = "Design & inspect B-Rep CAD with ACP";
    const desc = document.createElement("p");
    desc.className = "ai-muted";
    desc.textContent =
      "Every edit runs directly through FormCAD WASM in your browser. The agent builds exact solids, renders 4-view PNGs to inspect its work, and live-updates the 3D viewport.";
    const chips = document.createElement("div");
    chips.className = "ai-chips";
    for (const s of STARTER_PROMPTS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ai-chip";
      btn.textContent = s.label;
      btn.addEventListener("click", () => {
        inputEl.value = s.prompt;
        void handleSend();
      });
      chips.appendChild(btn);
    }
    wrap.append(title, desc, chips);
    messagesEl.appendChild(wrap);
  }

  /**
   * Renders the agent's session config options (ACP `configOptions`: modes, models, thought level,
   * ...) as selects and toggles. A change goes to the agent with `session/set_config_option`; the
   * agent's reply (or a later `config_option_update`) is what the bar then shows.
   */
  function renderConfigOptions(statusText) {
    optionsBar.innerHTML = "";
    if (configOptions.length === 0 && !statusText) {
      optionsBar.style.display = "none";
      return;
    }
    optionsBar.style.display = "flex";
    for (const opt of configOptions) {
      const wrap = document.createElement("label");
      wrap.className = "ai-option";
      if (opt.description) wrap.title = opt.description;
      const name = document.createElement("span");
      name.className = "ai-option-name";
      name.textContent = opt.name || opt.configId;
      if (opt.type === "boolean") {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.disabled = optionChangePending;
        box.checked = Boolean(opt.currentValue);
        box.addEventListener("change", () => void changeConfigOption(opt.configId, box.checked));
        wrap.append(box, name);
      } else if (opt.type === "select") {
        // One choice is nothing to pick (e.g. a server without a model list: the model typed in
        // Setup is the only one). The connection line still names it.
        const choiceCount = (opt.options ?? []).reduce(
          (n, entry) => n + (Array.isArray(entry.options) ? entry.options.length : 1),
          0,
        );
        if (choiceCount <= 1) continue;
        const sel = document.createElement("select");
        sel.disabled = optionChangePending;
        const addChoice = (parent, choice) => {
          const o = document.createElement("option");
          o.value = choice.value;
          o.textContent = choice.name || choice.value;
          if (choice.description) o.title = choice.description;
          parent.appendChild(o);
        };
        for (const entry of opt.options ?? []) {
          if (Array.isArray(entry.options)) {
            const group = document.createElement("optgroup");
            group.label = entry.name;
            for (const choice of entry.options) addChoice(group, choice);
            sel.appendChild(group);
          } else {
            addChoice(sel, entry);
          }
        }
        if (![...sel.options].some((o) => o.value === opt.currentValue)) {
          addChoice(sel, { value: opt.currentValue, name: opt.currentValue });
        }
        sel.value = opt.currentValue;
        sel.addEventListener("change", () => void changeConfigOption(opt.configId, sel.value));
        wrap.append(name, sel);
      } else {
        continue; // an option type this client does not know: leave it to the agent's default
      }
      optionsBar.appendChild(wrap);
    }
    if (statusText) {
      const status = document.createElement("span");
      status.className = "ai-option-status";
      status.textContent = statusText;
      optionsBar.appendChild(status);
    }
    if (!optionsBar.hasChildNodes()) optionsBar.style.display = "none";
  }

  function formatTokenCount(n) {
    return n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
  }

  function formatCost({ amount, currency }) {
    const digits = amount >= 0.01 ? amount.toFixed(2) : amount === 0 ? "0" : amount.toPrecision(2);
    return currency === "USD" ? `$${digits}` : `${digits} ${currency}`;
  }

  function formatAmount(value, unit) {
    if (unit && /^[A-Z]{3}$/.test(unit)) return formatCost({ amount: value, currency: unit });
    const n = Number.isInteger(value) ? String(value) : value.toFixed(2);
    return unit ? `${n} ${unit}` : n;
  }

  /** One meter as text: "42% used", "71.3% used, $14.35 left", "3 of 1000 requests". */
  function describeMeter(m) {
    const left = m.remaining != null ? `${formatAmount(m.remaining, m.unit)} left` : "";
    if (m.usedPercent != null) return [`${+m.usedPercent.toFixed(1)}% used`, left].filter(Boolean).join(", ");
    if (left) return left;
    if (m.used != null && m.limit != null) return `${formatAmount(m.used, m.unit)} of ${formatAmount(m.limit, m.unit)}`;
    if (m.used != null) return `${formatAmount(m.used, m.unit)} used`;
    return "";
  }

  /** Short quota summary: an exhausted pool, else the most used meter. */
  function quotaSummary(pools) {
    const exhausted = pools.find((p) => p.state === "exhausted");
    if (exhausted) return `${exhausted.label ?? exhausted.poolId} exhausted`;
    let best = null;
    for (const pool of pools) {
      for (const m of pool.meters ?? []) {
        if (m.usedPercent != null && (!best || m.usedPercent > best.meter.usedPercent)) best = { pool, meter: m };
      }
    }
    if (best) return `${best.pool.label ?? best.pool.poolId} ${Math.round(best.meter.usedPercent)}%`;
    const left = pools.flatMap((p) => (p.meters ?? []).map((m) => ({ p, m }))).find(({ m }) => m.remaining != null);
    return left ? `${left.p.label ?? left.p.poolId}: ${formatAmount(left.m.remaining, left.m.unit)} left` : "";
  }

  /** Composer line: last turn's tokens · context used / window · session cost · quota. */
  function renderUsageLabel() {
    const parts = [];
    const titles = [];
    if (lastTurnTokens) parts.push(lastTurnTokens);
    const used = sessionContext?.used ?? null;
    const size = sessionContext?.size ?? null;
    if (used != null && size != null) {
      parts.push(`${formatTokenCount(used)} / ${formatTokenCount(size)} ctx`);
      titles.push(`Context: ${used} of ${size} tokens`);
    } else if (used != null) {
      parts.push(`${formatTokenCount(used)} ctx`);
      titles.push(`Context: ${used} tokens (window unknown)`);
    }
    if (sessionContext?.cost) {
      parts.push(formatCost(sessionContext.cost));
      titles.push(`Session cost so far: ${formatCost(sessionContext.cost)}`);
    }
    const pools = quota?.pools ?? [];
    const summary = pools.length ? quotaSummary(pools) : "";
    if (summary) {
      parts.push(summary);
      for (const pool of pools) {
        const name = pool.label ?? pool.poolId;
        const meters = (pool.meters ?? []).map((m) => `${m.label ?? m.meterId}: ${describeMeter(m)}`).filter(Boolean);
        const state = pool.state && pool.state !== "available" ? ` (${pool.state})` : "";
        const detail = meters.length ? meters.join("; ") : (pool.description ?? "");
        titles.push(`${name}${state}${detail ? ` — ${detail}` : ""}`);
      }
    }
    usageLabel.textContent = parts.join(" · ");
    usageLabel.title = titles.join("\n");
  }

  function setConfigOptions(next) {
    configOptions = Array.isArray(next) ? next : [];
    // BYOK: the picked model is also the one a fresh session starts with.
    const model = configOptions.find((o) => o.configId === "model" && o.type === "select");
    if (settings.mode === "byok" && model && model.currentValue !== settings.model) {
      settings.model = model.currentValue;
      saveSettings(settings);
      modelInput.value = settings.model;
      updateConnectionBadge();
    }
    renderConfigOptions();
  }

  async function changeConfigOption(configId, value) {
    if (!client || !sessionId) return;
    const acp = client;
    const seq = ++optionChangeSeq;
    optionChangePending = true;
    for (const el of optionsBar.querySelectorAll("select, input")) el.disabled = true;
    const current = () => acp === client && seq === optionChangeSeq;
    try {
      const res = await acp.setConfigOption(sessionId, configId, value);
      if (!current()) return;
      optionChangePending = false;
      setConfigOptions(res?.configOptions ?? configOptions);
    } catch (err) {
      if (!current()) return;
      optionChangePending = false;
      // Show the agent's values again, with the reason the change was refused.
      renderConfigOptions(`Could not change ${configId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Starts the session ahead of the first prompt, so its config options show right away. */
  function connectInBackground() {
    ensureConnectedSession().catch((err) => {
      // Overtaken by a reset: the bar belongs to the newer connect now.
      if (err instanceof ConnectionReset) return;
      renderConfigOptions(`Not connected: ${err instanceof Error ? err.message : err}`);
    });
  }

  function byokReady() {
    return settings.mode === "byok" && Boolean(settings.apiKey.trim() || !keyRequired(settings.provider));
  }

  function disposeClient() {
    generation += 1;
    connecting = null;
    unsubConfigUpdates?.();
    unsubConfigUpdates = null;
    configOptions = [];
    lastTurnTokens = "";
    sessionContext = null;
    unsubQuota?.();
    unsubQuota = null;
    quota = null;
    renderUsageLabel();
    optionChangeSeq += 1;
    optionChangePending = false;
    renderConfigOptions();
    if (client) {
      try {
        client.dispose();
      } catch {
        // ignore
      }
      client = null;
      sessionId = null;
    }
    updateConnectionBadge();
  }

  function ensureConnectedSession() {
    if (client && sessionId) return Promise.resolve({ client, sessionId });
    if (connecting) return connecting;
    disposeClient();
    const attempt = connectSession();
    connecting = attempt;
    attempt.then(
      () => {
        if (connecting === attempt) connecting = null;
      },
      () => {
        if (connecting === attempt) connecting = null;
      },
    );
    return attempt;
  }

  async function connectSession() {
    const gen = generation;
    // The settings this connect was started with (the panel may change them meanwhile).
    const mode = settings.mode;
    const bridgeUrl = settings.bridgeUrl.trim() || "ws://127.0.0.1:4174";
    try {
      await ensureWasmReady();
    } catch (err) {
      throw gen !== generation ? new ConnectionReset() : err;
    }
    if (gen !== generation) throw new ConnectionReset();
    const mcp = ensureMcpHandler();
    const activeRecipe = getActiveRecipe();
    if (activeRecipe) mcp.setModel("active", activeRecipe);
    const playgroundMcp = withPlaygroundTools(mcp, {
      getActiveRecipe,
      getSelectionSummary,
      getReferenceSummary,
    });

    let transport;
    if (mode === "byok") {
      if (keyRequired(settings.provider) && !settings.apiKey.trim()) {
        settingsExpanded = true;
        syncSettingsUi();
        throw new Error("Please enter an API key in Setup (e.g. an OpenRouter key) first.");
      }
      const preset = PROVIDER_PRESETS[settings.provider];
      const baseUrl =
        settings.provider === "custom"
          ? settings.baseUrl.trim()
          : preset?.baseUrl || settings.baseUrl.trim();
      const extraHeaders =
        settings.provider === "openrouter"
          ? {
              "HTTP-Referer": location.href,
              "X-Title": "FormCAD Playground",
            }
          : undefined;

      transport = createByokTransport({
        apiKey: settings.apiKey.trim() || "ollama",
        model: settings.model.trim() || PROVIDER_PRESETS.openrouter.defaultModel,
        baseUrl,
        headers: extraHeaders,
        systemPrompt: CAD_SYSTEM_PROMPT,
        mcpHandlers: [playgroundMcp],
        // The session's `model` config option (picker in the options bar): the provider's own
        // list (`/models`, acp-web >= 0.7), the presets until it arrives or when it can't load.
        availableModels: preset?.models ?? [],
        discoverModels: true,
        maxSteps: 10,
        ...(customFetch ? { fetch: customFetch } : {}),
      });
    } else if (mode === "bridge") {
      transport = createWebSocketTransport(bridgeUrl);
    } else {
      const httpUrl = settings.httpUrl.trim();
      if (!httpUrl) {
        settingsExpanded = true;
        syncSettingsUi();
        throw new Error("Please enter a Remote ACP HTTP/SSE endpoint URL in Setup.");
      }
      transport = createHttpSseTransport(httpUrl, {
        headers: settings.httpApiKey.trim() ? { "x-api-key": settings.httpApiKey.trim() } : undefined,
        ...(customFetch ? { fetch: customFetch } : {}),
      });
    }

    const acp = new AcpClient(transport, {
      clientInfo: { name: "formcad-playground", title: "FormCAD Playground", version: "0.7.3" },
      // Served to bridge/remote agents over ACP (`type: "acp"` MCP server, `mcp/message`).
      mcpServers: { formcad: playgroundMcp },
      // A local or remote agent asks before it runs commands or edits files: let the user decide.
      onPermissionRequest: askPermission,
    });

    client = acp;
    unsubConfigUpdates = acp.onUpdate(({ sessionId: sid, update }) => {
      if (acp !== client || sid !== sessionId) return;
      if (update?.sessionUpdate === "config_option_update") {
        setConfigOptions(update.configOptions);
      } else if (update?.sessionUpdate === "usage_update") {
        sessionContext = applyUsageUpdate(sessionContext, update);
        renderUsageLabel();
      }
    });

    let res;
    try {
      await acp.initialize();
      if (acp.supportsQuota) {
        // Quota is per connection: each snapshot (the answer and every update) replaces the last.
        unsubQuota = acp.onQuotaStatus((snapshot) => {
          if (acp !== client) return;
          quota = snapshot;
          renderUsageLabel();
        });
        acp.quotaStatus().catch(() => {}); // Unknown quota: nothing to show
      }
      // Bridge: the folder the bridge runs the agent in; elsewhere no local folder applies.
      const cwd = mode === "bridge" ? await bridgeSessionCwd(bridgeUrl) : "/";
      // Reset meanwhile: don't open a session nobody will use.
      if (acp !== client) throw new ConnectionReset();
      res = await acp.newSession({
        cwd,
        // Sent as an ACP v2 system prompt to every agent that accepts one.
        systemPrompt: CAD_SYSTEM_PROMPT,
        // Claude Code (claude-agent-acp): no own tools, no global MCP config: only the playground's
        // formcad server. Other agents ignore this.
        ...(mode === "byok"
          ? {}
          : { _meta: { claudeCode: { options: { tools: [], strictMcpConfig: true } } } }),
      });
    } catch (err) {
      // Reset meanwhile: someone else's connect owns the drawer now.
      if (acp !== client) throw new ConnectionReset();
      disposeClient();
      throw err;
    }
    // Disposed while connecting ("New", new settings): drop this session.
    if (acp !== client) throw new ConnectionReset();
    sessionId = res.sessionId;
    setConfigOptions(res.configOptions);
    updateConnectionBadge();
    return { client: acp, sessionId };
  }

  function appendUserBubble(text, selectionNote, attachedImgDataUrl) {
    const empty = messagesEl.querySelector(".ai-empty");
    if (empty) empty.remove();

    const el = document.createElement("div");
    el.className = "ai-msg ai-msg-user";
    if (selectionNote) {
      const tag = document.createElement("div");
      tag.className = "ai-msg-context";
      tag.textContent = selectionNote;
      el.appendChild(tag);
    }
    const body = document.createElement("div");
    body.className = "ai-msg-text";
    body.textContent = text;
    el.appendChild(body);
    if (attachedImgDataUrl) {
      const thumb = document.createElement("img");
      thumb.src = attachedImgDataUrl;
      thumb.alt = "Attached 3D viewport view";
      thumb.className = "ai-user-thumb";
      thumb.addEventListener("click", () => openLightbox(attachedImgDataUrl));
      el.appendChild(thumb);
    }
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function createAssistantBubble() {
    const el = document.createElement("div");
    el.className = "ai-msg ai-msg-assistant";

    const thoughtDetails = document.createElement("details");
    thoughtDetails.className = "ai-thought";
    thoughtDetails.style.display = "none";
    const thoughtSummary = document.createElement("summary");
    thoughtSummary.textContent = "Reasoning";
    const thoughtPre = document.createElement("pre");
    thoughtDetails.append(thoughtSummary, thoughtPre);

    const toolsWrap = document.createElement("div");
    toolsWrap.className = "ai-tools";

    const textEl = document.createElement("div");
    textEl.className = "ai-msg-text";
    textEl.textContent = "Thinking…";

    const metaEl = document.createElement("div");
    metaEl.className = "ai-msg-meta";

    el.append(thoughtDetails, toolsWrap, textEl, metaEl);
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;

    let textAccum = "";
    let thoughtAccum = "";
    const toolCards = new Map();

    function upsertToolCard(toolCallId, title, status) {
      let card = toolCards.get(toolCallId);
      if (!card) {
        card = document.createElement("div");
        card.className = "ai-tool-card";
        const head = document.createElement("div");
        head.className = "ai-tool-head";
        const badge = document.createElement("span");
        badge.className = "ai-tool-status";
        const nameEl = document.createElement("span");
        nameEl.className = "ai-tool-name";
        head.append(badge, nameEl);
        const gallery = document.createElement("div");
        gallery.className = "ai-tool-gallery";
        card.append(head, gallery);
        toolsWrap.appendChild(card);
        toolCards.set(toolCallId, card);
      }
      const badge = card.querySelector(".ai-tool-status");
      const nameEl = card.querySelector(".ai-tool-name");
      if (title) nameEl.textContent = title;
      if (status) {
        badge.className = `ai-tool-status ${status}`;
        badge.textContent =
          status === "completed" ? "✓" : status === "failed" ? "✕" : "⋯";
      }
      return card;
    }

    return {
      handleUpdate(u) {
        if (u.sessionUpdate === "agent_thought_chunk" && u.content?.type === "text") {
          thoughtAccum += u.content.text;
          thoughtDetails.style.display = "block";
          thoughtPre.textContent = thoughtAccum;
        } else if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
          textAccum += u.content.text;
          textEl.textContent = textAccum;
        } else if (u.sessionUpdate === "tool_call") {
          upsertToolCard(u.toolCallId, u.title, u.status);
          if (!textAccum) textEl.textContent = `Running ${u.title}…`;
        } else if (u.sessionUpdate === "tool_call_update") {
          const card = upsertToolCard(u.toolCallId, u.title, u.status);
          if (Array.isArray(u.content)) {
            const gallery = card.querySelector(".ai-tool-gallery");
            for (const c of u.content) {
              if (c?.content?.type === "image") {
                const src = `data:${c.content.mimeType};base64,${c.content.data}`;
                const img = document.createElement("img");
                img.src = src;
                img.alt = `${u.title || "CAD"} preview`;
                img.title = "Click to zoom render";
                img.addEventListener("click", () => openLightbox(src));
                gallery.appendChild(img);
              }
            }
          }
        } else if (u.sessionUpdate === "tool_call_content_chunk" && u.content?.content?.type === "image") {
          // ACP v2 streams tool output as chunks; show returned renders like full updates.
          const card = upsertToolCard(u.toolCallId, undefined, undefined);
          const c = u.content.content;
          const src = `data:${c.mimeType};base64,${c.data}`;
          const img = document.createElement("img");
          img.src = src;
          img.alt = "CAD preview";
          img.title = "Click to zoom render";
          img.addEventListener("click", () => openLightbox(src));
          card.querySelector(".ai-tool-gallery").appendChild(img);
        }
        messagesEl.scrollTop = messagesEl.scrollHeight;
      },
      finish(turn) {
        if (!textAccum && turn.text) {
          textEl.textContent = turn.text;
        } else if (!textAccum) {
          textEl.textContent =
            turn.stopReason === "cancelled" ? "Cancelled." : "Done.";
        }
        if (turn.usage) {
          const u = turn.usage;
          const parts = [`↑${u.inputTokens}`, `↓${u.outputTokens}`];
          const extra = [];
          if (u.thoughtTokens) extra.push(`${u.thoughtTokens} reasoning`);
          if (u.cachedReadTokens) extra.push(`${u.cachedReadTokens} cached`);
          metaEl.textContent = `${parts.join(" / ")} tokens${extra.length ? ` (${extra.join(", ")})` : ""}`;
          lastTurnTokens = `${parts.join(" / ")} tok`;
          renderUsageLabel();
        }
        messagesEl.scrollTop = messagesEl.scrollHeight;
      },
      fail(errMessage) {
        el.classList.add("ai-msg-error");
        textEl.textContent = `Error: ${errMessage}`;
        messagesEl.scrollTop = messagesEl.scrollHeight;
      },
    };
  }

  async function handleSend() {
    const rawText = inputEl.value.trim();
    if (!rawText || busy) return;

    if (settingsExpanded && (settings.mode !== "byok" || settings.apiKey.trim() || !keyRequired(settings.provider))) {
      settingsExpanded = false;
      syncSettingsUi();
    }

    const selSummary = getSelectionSummary?.() ?? "";
    const wantView = Boolean(attachViewChk?.checked && captureViewportPng);
    let capturedDataUrl = "";
    let capturedBase64 = "";
    if (wantView) {
      try {
        capturedDataUrl = captureViewportPng() || "";
        if (capturedDataUrl.startsWith("data:image/png;base64,")) {
          capturedBase64 = capturedDataUrl.slice("data:image/png;base64,".length);
        }
      } catch {
        // ignore capture errors
      }
      attachViewChk.checked = false;
    }

    inputEl.value = "";
    busy = true;
    sendBtn.disabled = true;
    cancelBtn.style.display = "inline-block";

    appendUserBubble(rawText, selSummary ? `Viewport: ${selSummary}` : "", capturedDataUrl);
    const assistantBubble = createAssistantBubble();

    try {
      const { client: acp, sessionId: sid } = await ensureConnectedSession();

      // Always keep the stateful "active" model in sync with the editor/sliders right before prompting
      const activeRecipe = getActiveRecipe();
      if (activeRecipe && mcpHandler) {
        mcpHandler.setModel("active", activeRecipe);
      }

      const fullPrompt = selSummary
        ? `${rawText}\n\n[Viewport selection context: ${selSummary}]`
        : rawText;

      const promptPayload = capturedBase64
        ? [
            { type: "text", text: fullPrompt },
            { type: "image", data: capturedBase64, mimeType: "image/png" },
          ]
        : fullPrompt;

      const turn = await acp.prompt(sid, promptPayload, {
        onUpdate: (u) => assistantBubble.handleUpdate(u),
      });
      assistantBubble.finish(turn);
    } catch (err) {
      assistantBubble.fail(err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
      sendBtn.disabled = false;
      cancelBtn.style.display = "none";
      inputEl.focus();
    }
  }

  function setOpen(next) {
    isOpen = Boolean(next);
    drawerEl.classList.toggle("open", isOpen);
    toggleBtn.classList.toggle("active", isOpen);
    onLayoutChange?.(isOpen);
    if (isOpen) {
      setTimeout(() => inputEl.focus(), 40);
      if (byokReady() && !client) connectInBackground();
    }
  }

  function updateSelectionContext(summary) {
    if (!summary) {
      contextBar.style.display = "none";
      contextBar.textContent = "";
    } else {
      contextBar.style.display = "block";
      contextBar.textContent = `Selected: ${summary}`;
    }
  }

  // Event bindings
  toggleBtn.addEventListener("click", () => setOpen(!isOpen));
  closeBtn.addEventListener("click", () => setOpen(false));
  settingsBtn.addEventListener("click", () => {
    settingsExpanded = !settingsExpanded;
    syncSettingsUi();
  });
  quickConfigBtn.addEventListener("click", () => {
    settingsExpanded = !settingsExpanded;
    syncSettingsUi();
  });

  async function probeBridgeHealth() {
    const wsUrl = bridgeUrlInput.value.trim() || "ws://127.0.0.1:4174";
    const healthUrl = bridgeHealthUrl(wsUrl);
    bridgeStatusEl.textContent = `Checking ${healthUrl}…`;
    try {
      const res = await fetch(healthUrl);
      const data = await res.json();
      bridgeStatusEl.textContent = data.ok
        ? `✓ Bridge online (${data.agent}${data.cwd ? ` in ${data.cwd}` : ""})`
        : `Unexpected response (${res.status})`;
    } catch {
      bridgeStatusEl.textContent = "Not reachable yet — start `npx acp-web bridge ...` locally.";
    }
  }

  modeSelect.addEventListener("change", () => {
    settings.mode = modeSelect.value;
    syncSettingsUi();
    if (settings.mode === "bridge") {
      void probeBridgeHealth();
    }
  });

  providerSelect.addEventListener("change", () => {
    settings.provider = providerSelect.value;
    const preset = PROVIDER_PRESETS[settings.provider];
    if (preset && settings.provider !== "custom") {
      settings.baseUrl = preset.baseUrl;
      settings.model = preset.defaultModel;
    } else if (settings.provider === "custom") {
      settings.model = ""; // the previous provider's model means nothing on another server
    }
    syncSettingsUi();
  });

  saveSettingsBtn.addEventListener("click", () => {
    settings.mode = modeSelect.value;
    settings.provider = providerSelect.value;
    settings.baseUrl =
      settings.provider === "custom"
        ? baseUrlInput.value.trim()
        : PROVIDER_PRESETS[settings.provider]?.baseUrl ?? baseUrlInput.value.trim();
    settings.apiKey = apiKeyInput.value.trim();
    // Known providers keep the model picked in the drawer (or their preset default).
    if (settings.provider === "custom") settings.model = modelInput.value.trim();
    settings.bridgeUrl = bridgeUrlInput.value.trim() || "ws://127.0.0.1:4174";
    settings.httpUrl = httpUrlInput.value.trim();
    settings.httpApiKey = httpKeyInput.value.trim();
    saveSettings(settings);
    disposeClient();
    settingsExpanded = false;
    syncSettingsUi();
    if (settings.mode !== "byok" || byokReady()) connectInBackground();
  });

  copyBridgeBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard?.writeText(bridgeCmdEl.textContent);
      copyBridgeBtn.textContent = "Copied!";
      setTimeout(() => (copyBridgeBtn.textContent = "Copy command"), 1200);
    } catch {
      // ignore
    }
  });

  probeBridgeBtn.addEventListener("click", () => {
    void probeBridgeHealth();
  });

  newChatBtn.addEventListener("click", () => {
    const hadSession = Boolean(client && sessionId);
    disposeClient();
    usageLabel.textContent = "";
    renderEmptyState();
    if (isOpen && (hadSession || byokReady())) connectInBackground();
  });

  cancelBtn.addEventListener("click", () => {
    if (client && sessionId) {
      void client.cancel(sessionId);
    }
  });

  formEl.addEventListener("submit", (e) => {
    e.preventDefault();
    void handleSend();
  });

  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  });

  syncSettingsUi();
  renderEmptyState();

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    isOpen: () => isOpen,
    updateSelectionContext,
    registerAsset(name, stepText) {
      pendingAssets.set(name, stepText);
      mcpHandler?.setAsset(name, stepText);
    },
    setCustomFetch(fn) {
      customFetch = fn;
      disposeClient();
    },
    configure(patch) {
      Object.assign(settings, patch);
      saveSettings(settings);
      disposeClient();
      syncSettingsUi();
    },
    sendPrompt(text) {
      inputEl.value = text;
      return handleSend();
    },
  };
}
