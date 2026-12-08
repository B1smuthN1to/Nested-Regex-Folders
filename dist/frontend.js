// src/tree.ts
var PATH_KEY_SEP = "\x1F";
var VIRTUAL_FULL_PATH_PREFIX = "=";
var DEFAULT_SETTINGS = {
  enabled: true,
  delimiters: ["/", "\\"],
  customDelimiter: "",
  trimLeafPrefix: true,
  showGuideLines: true,
  showSubtreeCounts: true,
  startCollapsed: true,
  rememberExpandedState: true,
  indentPx: 16,
  sortTreeAlphabetically: false,
  mutationMode: "auto",
  customParents: {},
  virtualFolders: [],
  expandedPaths: []
};
var BUILTIN_DELIMITERS = [
  { id: "/", label: "Forward slash ( / )", example: "Pack / HUD / Bars" },
  { id: "\\", label: "Backslash ( \\ )", example: "Pack \\ HUD \\ Bars" },
  { id: ">", label: "Chevron ( > or › )", example: "Pack > HUD > Bars" },
  { id: "::", label: "Double colon ( :: )", example: "Pack :: HUD :: Bars" },
  { id: " - ", label: "Spaced dash ( - )", example: "Pack - 01. Section" },
  { id: " · ", label: "Middle dot ( · )", example: "Section · Author" },
  { id: " | ", label: "Spaced pipe ( | )", example: "Pack | HUD" }
];
function sanitizeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const delimiters = Array.isArray(src.delimiters) ? Array.from(new Set(src.delimiters.filter((d) => typeof d === "string" && d.length > 0 && d.length <= 16))) : [...DEFAULT_SETTINGS.delimiters];
  const customParents = {};
  if (src.customParents && typeof src.customParents === "object") {
    for (const [k, v] of Object.entries(src.customParents)) {
      const key = k.trim();
      const val = typeof v === "string" ? v.trim() : "";
      if (key && val && key.length <= 300 && val.length <= 320) {
        customParents[key] = val;
      }
    }
  }
  const virtualFolders = Array.isArray(src.virtualFolders) ? Array.from(new Set(src.virtualFolders.filter((v) => typeof v === "string").map((v) => v.trim()).filter((v) => v.length > 0 && v.length <= 300))) : [];
  const expandedPaths = Array.isArray(src.expandedPaths) ? Array.from(new Set(src.expandedPaths.filter((v) => typeof v === "string" && v.length > 0 && v.length <= 500))) : [];
  const indentNum = typeof src.indentPx === "number" && Number.isFinite(src.indentPx) ? Math.round(src.indentPx) : DEFAULT_SETTINGS.indentPx;
  const mutationMode = src.mutationMode === "virtual" || src.mutationMode === "script_folder" || src.mutationMode === "auto" ? src.mutationMode : "auto";
  return {
    enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_SETTINGS.enabled,
    delimiters,
    customDelimiter: typeof src.customDelimiter === "string" ? src.customDelimiter.slice(0, 16) : "",
    trimLeafPrefix: typeof src.trimLeafPrefix === "boolean" ? src.trimLeafPrefix : DEFAULT_SETTINGS.trimLeafPrefix,
    showGuideLines: typeof src.showGuideLines === "boolean" ? src.showGuideLines : DEFAULT_SETTINGS.showGuideLines,
    showSubtreeCounts: typeof src.showSubtreeCounts === "boolean" ? src.showSubtreeCounts : DEFAULT_SETTINGS.showSubtreeCounts,
    startCollapsed: typeof src.startCollapsed === "boolean" ? src.startCollapsed : DEFAULT_SETTINGS.startCollapsed,
    rememberExpandedState: typeof src.rememberExpandedState === "boolean" ? src.rememberExpandedState : DEFAULT_SETTINGS.rememberExpandedState,
    indentPx: Math.max(10, Math.min(28, indentNum)),
    sortTreeAlphabetically: typeof src.sortTreeAlphabetically === "boolean" ? src.sortTreeAlphabetically : DEFAULT_SETTINGS.sortTreeAlphabetically,
    mutationMode,
    customParents,
    virtualFolders,
    expandedPaths
  };
}
function escapeRegex(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function buildSplitterRegex(settings) {
  const weightedParts = [];
  const active = new Set(settings.delimiters);
  const custom = settings.customDelimiter.trim();
  if (custom) {
    weightedParts.push({ weight: custom.length + 100, pattern: `\\s*${escapeRegex(custom)}\\s*` });
  }
  if (active.has("::")) {
    weightedParts.push({ weight: 20, pattern: "\\s*::\\s*" });
  }
  if (active.has(" - ")) {
    weightedParts.push({ weight: 30, pattern: "\\s+-\\s+" });
  }
  if (active.has(" | ")) {
    weightedParts.push({ weight: 30, pattern: "\\s+\\|\\s+" });
  }
  if (active.has(" · ")) {
    weightedParts.push({ weight: 15, pattern: "\\s*·\\s*" });
  }
  if (active.has(">")) {
    weightedParts.push({ weight: 10, pattern: "\\s*[>›→]\\s*" });
  }
  if (active.has("/")) {
    weightedParts.push({ weight: 10, pattern: "\\s*\\/\\s*" });
  }
  if (active.has("\\")) {
    weightedParts.push({ weight: 10, pattern: "\\s*\\\\\\s*" });
  }
  for (const d of active) {
    if (!["/", "\\", ">", "::", " - ", " · ", " | "].includes(d)) {
      const trimmed = d.trim();
      if (trimmed) {
        weightedParts.push({ weight: trimmed.length + 40, pattern: `\\s*${escapeRegex(trimmed)}\\s*` });
      }
    }
  }
  if (weightedParts.length === 0) {
    return null;
  }
  weightedParts.sort((a, b) => b.weight - a.weight);
  return new RegExp(`(?:${weightedParts.map((p) => p.pattern).join("|")})`, "g");
}
function splitRawPath(raw, splitter) {
  const trimmed = raw.trim();
  if (!trimmed)
    return [];
  if (!splitter)
    return [trimmed];
  const segments = trimmed.split(splitter).map((s) => s.trim()).filter((s) => s.length > 0);
  return segments.length > 0 ? segments : [trimmed];
}
function splitSlashOrActivePath(raw, settings) {
  const trimmed = raw.trim();
  if (!trimmed)
    return [];
  const splitter = buildSplitterRegex({
    delimiters: Array.from(new Set(["/", "\\", ...settings.delimiters])),
    customDelimiter: settings.customDelimiter
  });
  return splitRawPath(trimmed, splitter);
}
function resolveFolderSegments(rawFolder, settings) {
  const trimmed = rawFolder.trim();
  if (!trimmed)
    return [];
  const splitter = buildSplitterRegex(settings);
  const ownSegments = splitRawPath(trimmed, splitter);
  const virtualEntry = settings.customParents[trimmed];
  if (!virtualEntry) {
    return ownSegments;
  }
  if (virtualEntry === "__ROOT__") {
    const leaf = ownSegments[ownSegments.length - 1] || trimmed;
    return [leaf];
  }
  if (virtualEntry.startsWith(VIRTUAL_FULL_PATH_PREFIX)) {
    const explicitPath = virtualEntry.slice(VIRTUAL_FULL_PATH_PREFIX.length).trim();
    const explicitSegs = splitSlashOrActivePath(explicitPath, settings);
    return explicitSegs.length > 0 ? explicitSegs : ownSegments;
  }
  const parentSegments = splitSlashOrActivePath(virtualEntry, settings);
  if (parentSegments.length === 0) {
    return ownSegments;
  }
  let alreadyPrefixed = parentSegments.length <= ownSegments.length;
  if (alreadyPrefixed) {
    for (let i = 0;i < parentSegments.length; i++) {
      if (parentSegments[i].toLowerCase() !== ownSegments[i].toLowerCase()) {
        alreadyPrefixed = false;
        break;
      }
    }
  }
  return alreadyPrefixed ? ownSegments : [...parentSegments, ...ownSegments];
}
function toPathKey(segments, depthInclusive) {
  const slice = typeof depthInclusive === "number" ? segments.slice(0, depthInclusive + 1) : segments;
  return slice.join(PATH_KEY_SEP);
}
function getPrimaryJoinDelimiter(settings) {
  if (settings.delimiters.includes("/"))
    return "/";
  if (settings.delimiters.includes("\\"))
    return "\\";
  if (settings.delimiters.includes(">"))
    return " > ";
  if (settings.delimiters.includes("::"))
    return "::";
  if (settings.delimiters.includes(" - "))
    return " - ";
  if (settings.delimiters.includes(" · "))
    return " · ";
  if (settings.delimiters.includes(" | "))
    return " | ";
  if (settings.customDelimiter.trim())
    return settings.customDelimiter;
  return "/";
}
function joinSegmentsForScript(segments, settings) {
  const clean = segments.map((s) => s.trim()).filter(Boolean);
  return clean.join(getPrimaryJoinDelimiter(settings));
}
function segmentsStartWith(full, prefix) {
  if (prefix.length === 0 || prefix.length > full.length)
    return false;
  for (let i = 0;i < prefix.length; i++) {
    if (full[i].toLowerCase() !== prefix[i].toLowerCase())
      return false;
  }
  return true;
}
var defaultCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function compareSegmentPaths(a, b, collator = defaultCollator) {
  const len = Math.min(a.length, b.length);
  for (let i = 0;i < len; i++) {
    const cmp = collator.compare(a[i], b[i]);
    if (cmp !== 0)
      return cmp;
  }
  return a.length - b.length;
}

// src/frontend.ts
var LOCAL_CACHE_KEY = "spindle:regex_nested_folders:settings_v1";
var ICON_TREE = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h6l2 2h10v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5z"/><path d="M8 12h8"/><path d="M8 16h5"/></svg>`;
var ICON_CHEVRON = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;
var ICON_FOLDER = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
var ICON_EXPAND_ALL = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 13 12 18 17 13"/><polyline points="7 6 12 11 17 6"/></svg>`;
var ICON_COLLAPSE_ALL = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 11 12 6 7 11"/><polyline points="17 18 12 13 7 18"/></svg>`;
var ICON_PLUS = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
var ICON_GEAR = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
var ICON_MORE = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg>`;
var naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function loadCachedSettings() {
  try {
    const raw = window.localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw)
      return sanitizeSettings(DEFAULT_SETTINGS);
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return sanitizeSettings(DEFAULT_SETTINGS);
  }
}
function saveCachedSettings(settings) {
  try {
    window.localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(settings));
  } catch {}
}
function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
var GENERIC_CLASS_TOKENS = {
  flex: true,
  grid: true,
  row: true,
  col: true,
  column: true,
  btn: true,
  button: true,
  item: true,
  card: true,
  box: true,
  wrap: true,
  wrapper: true,
  container: true,
  active: true,
  open: true,
  closed: true,
  expanded: true,
  collapsed: true,
  selected: true,
  disabled: true
};
function setup(ctx) {
  let settings = loadCachedSettings();
  let permissions = {
    uiPanels: false,
    regexRead: false,
    regexUnrestricted: false
  };
  let regexTabInfo = null;
  let scripts = [];
  let knownFolders = new Map;
  let initialSnapshotReceived = false;
  const initialRemembered = settings.rememberExpandedState ? settings.expandedPaths : [];
  const sessionExpanded = new Set(initialRemembered);
  const seenVirtualKeys = new Set(initialRemembered);
  let currentTreeVirtualKeys = new Set;
  let drawerState = { open: false, tabId: null };
  let currentPanelRoot = null;
  let currentListContainer = null;
  let toolbarEl = null;
  const virtualRowCache = new Map;
  const virtualRowNodeMap = new WeakMap;
  let learnedHeaderClass = null;
  let activePrimaryModal = null;
  let activePromptModal = null;
  let isApplyingDom = false;
  let rafHandle = null;
  let expandPersistTimer = null;
  let activeSearchCleanup = null;
  let activeSearchInput = null;
  function sendBackend(msg) {
    ctx.sendToBackend(msg);
  }
  function rebuildKnownFolders() {
    knownFolders = new Map;
    for (const s of scripts) {
      const f = (s.folder || "").trim();
      if (!f)
        continue;
      knownFolders.set(f, (knownFolders.get(f) ?? 0) + 1);
    }
  }
  function syncExpandedFromBackendSettings(isInitialSnapshot) {
    if (expandPersistTimer)
      return;
    if (settings.rememberExpandedState) {
      if (isInitialSnapshot) {
        sessionExpanded.clear();
        seenVirtualKeys.clear();
      } else {
        sessionExpanded.clear();
      }
      for (const k of settings.expandedPaths) {
        sessionExpanded.add(k);
        seenVirtualKeys.add(k);
      }
    } else if (isInitialSnapshot) {
      sessionExpanded.clear();
      seenVirtualKeys.clear();
    }
  }
  function persistSettingsPatch(patch) {
    const prevStartCollapsed = settings.startCollapsed;
    settings = sanitizeSettings({ ...settings, ...patch });
    saveCachedSettings(settings);
    if (patch.startCollapsed === false && prevStartCollapsed === true) {
      for (const key of currentTreeVirtualKeys) {
        sessionExpanded.add(key);
        seenVirtualKeys.add(key);
      }
      if (settings.rememberExpandedState) {
        const expandedPaths = Array.from(sessionExpanded);
        settings = sanitizeSettings({ ...settings, expandedPaths });
        saveCachedSettings(settings);
        sendBackend({ type: "update_settings", patch: { ...patch, expandedPaths } });
        scheduleApply();
        return;
      }
    }
    sendBackend({ type: "update_settings", patch });
    scheduleApply();
  }
  function schedulePersistExpanded() {
    if (!settings.rememberExpandedState)
      return;
    clearTimeout(expandPersistTimer ?? undefined);
    expandPersistTimer = setTimeout(() => {
      expandPersistTimer = null;
      const expandedPaths = Array.from(sessionExpanded);
      settings = sanitizeSettings({ ...settings, expandedPaths });
      saveCachedSettings(settings);
      sendBackend({ type: "update_settings", patch: { expandedPaths } });
    }, 220);
  }
  function isNodeExpanded(pathKey, forceExpandForSearch) {
    if (forceExpandForSearch)
      return true;
    if (!seenVirtualKeys.has(pathKey)) {
      seenVirtualKeys.add(pathKey);
      if (!settings.startCollapsed) {
        sessionExpanded.add(pathKey);
        if (initialSnapshotReceived) {
          schedulePersistExpanded();
        }
      }
    }
    return sessionExpanded.has(pathKey);
  }
  const removeStyle = ctx.dom.addStyle(`
    .rnf-toolbar,
    .rnf-virtual-folder,
    .rnf-modal-body,
    [data-rnf-nested="true"] {
      --rnf-accent: var(--lumiverse-accent, var(--lumiverse-primary, #8b5cf6));
    }
    .rnf-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px 6px;
      padding: 4px 6px;
      margin: 4px 10px 6px;
      border-radius: var(--lumiverse-radius, 8px);
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.1));
      background: var(--lumiverse-fill-subtle, rgba(255, 255, 255, 0.03));
      color: var(--lumiverse-text, #e5e7eb);
      font-size: 12px;
      flex-shrink: 0;
      flex-wrap: wrap;
      box-sizing: border-box;
    }
    .rnf-toolbar-left {
      display: flex;
      align-items: center;
      gap: 5px;
      flex: 0 1 auto;
      min-width: 0;
    }
    .rnf-toolbar-right {
      display: flex;
      align-items: center;
      gap: 3px;
      flex-wrap: wrap;
      margin-left: auto;
      min-width: 0;
    }
    .rnf-toggle-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      min-height: 25px;
      border-radius: 999px;
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.14));
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.05));
      color: var(--lumiverse-text-muted, #9ca3af);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
      line-height: 1.2;
    }
    .rnf-toggle-pill:hover {
      border-color: var(--lumiverse-border-hover, rgba(255, 255, 255, 0.28));
      color: var(--lumiverse-text, #fff);
    }
    .rnf-toggle-pill[data-active="true"] {
      border-color: color-mix(in srgb, var(--rnf-accent) 60%, var(--lumiverse-border, transparent));
      background: color-mix(in srgb, var(--rnf-accent) 16%, var(--lumiverse-fill, transparent));
      color: var(--lumiverse-text, #fff);
    }
    .rnf-toggle-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--lumiverse-text-dim, #6b7280);
      transition: background 0.15s ease, box-shadow 0.15s ease;
      flex-shrink: 0;
    }
    .rnf-toggle-pill[data-active="true"] .rnf-toggle-dot {
      background: var(--rnf-accent);
      box-shadow: 0 0 6px var(--rnf-accent);
    }
    .rnf-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      min-height: 25px;
      min-width: 25px;
      padding: 3px 6px;
      border-radius: calc(var(--lumiverse-radius, 8px) - 2px);
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.1));
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.04));
      color: var(--lumiverse-text-muted, #9ca3af);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
      line-height: 1;
      box-sizing: border-box;
    }
    .rnf-icon-btn:hover:not(:disabled) {
      color: var(--lumiverse-text, #fff);
      border-color: var(--lumiverse-border-hover, rgba(255, 255, 255, 0.25));
      background: var(--lumiverse-fill-subtle, rgba(255, 255, 255, 0.08));
    }
    .rnf-icon-btn[data-active="true"] {
      border-color: var(--rnf-accent);
      background: color-mix(in srgb, var(--rnf-accent) 16%, var(--lumiverse-fill, transparent));
      color: var(--lumiverse-text, #fff);
    }
    .rnf-icon-btn[data-hidden="true"] {
      display: none;
    }
    .rnf-toggle-pill:focus-visible,
    .rnf-icon-btn:focus-visible,
    .rnf-virtual-folder:focus-visible,
    .rnf-virtual-more:focus-visible,
    .rnf-btn:focus-visible,
    .rnf-org-input:focus-visible,
    .rnf-org-select:focus-visible {
      outline: 2px solid var(--rnf-accent);
      outline-offset: 1px;
    }
    .rnf-tree-container {
      display: flex !important;
      flex-direction: column !important;
    }
    .rnf-virtual-folder {
      --rnf-clamped-depth: min(var(--rnf-depth, 0), 6);
      --rnf-indent-offset: calc(var(--rnf-clamped-depth) * var(--rnf-indent-step, 16px));
      position: relative;
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 6px 10px;
      margin-top: 2px;
      margin-bottom: 2px;
      margin-left: var(--rnf-indent-offset);
      max-width: calc(100% - var(--rnf-indent-offset));
      min-width: 0;
      box-sizing: border-box;
      border-radius: var(--lumiverse-radius, 8px);
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.1));
      background: color-mix(in srgb, var(--lumiverse-fill-subtle, rgba(255, 255, 255, 0.04)) 88%, var(--rnf-accent) 12%);
      color: var(--lumiverse-text, #e5e7eb);
      cursor: pointer;
      user-select: none;
      -webkit-user-select: none;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .rnf-virtual-folder:hover {
      border-color: var(--lumiverse-border-hover, rgba(255, 255, 255, 0.24));
      background: color-mix(in srgb, var(--lumiverse-fill, rgba(255, 255, 255, 0.07)) 84%, var(--rnf-accent) 16%);
    }
    .rnf-virtual-chevron {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--lumiverse-text-muted, #9ca3af);
      transition: transform 0.16s ease, color 0.16s ease;
      flex-shrink: 0;
    }
    .rnf-virtual-folder[data-rnf-expanded="true"] .rnf-virtual-chevron {
      transform: rotate(90deg);
      color: var(--lumiverse-text, #fff);
    }
    .rnf-virtual-icon {
      display: inline-flex;
      align-items: center;
      color: var(--rnf-accent);
      flex-shrink: 0;
    }
    .rnf-virtual-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.35;
    }
    .rnf-virtual-meta {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .rnf-virtual-badge {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.35;
      white-space: nowrap;
      color: var(--lumiverse-text-muted, #9ca3af);
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.06));
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.08));
    }
    .rnf-virtual-more {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border-radius: 5px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--lumiverse-text-muted, #9ca3af);
      cursor: pointer;
    }
    .rnf-virtual-more:hover {
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.08));
      border-color: var(--lumiverse-border, rgba(255, 255, 255, 0.14));
      color: var(--lumiverse-text, #fff);
    }
    [data-rnf-nested="true"] {
      --rnf-clamped-depth: min(var(--rnf-depth, 0), 6);
      --rnf-indent-offset: calc(var(--rnf-clamped-depth) * var(--rnf-indent-step, 16px));
      position: relative;
      margin-left: var(--rnf-indent-offset) !important;
      max-width: calc(100% - var(--rnf-indent-offset)) !important;
      width: auto !important;
      min-width: 0;
      box-sizing: border-box !important;
    }
    [data-rnf-guided="true"]:not([data-rnf-leaf])::before {
      content: "";
      position: absolute;
      left: calc(var(--rnf-indent-step, 16px) * -0.5);
      top: 2px;
      bottom: 2px;
      width: 1.5px;
      border-radius: 2px;
      background: color-mix(in srgb, var(--rnf-accent) 42%, var(--lumiverse-border, rgba(255, 255, 255, 0.2)));
      pointer-events: none;
    }
    [data-rnf-collapsed-ancestor="true"] {
      display: none !important;
    }
    [data-rnf-leaf] {
      display: inline-flex !important;
      align-items: center;
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
      font-size: 0 !important;
      line-height: 1 !important;
      vertical-align: middle;
    }
    [data-rnf-leaf]::before {
      content: attr(data-rnf-leaf);
      display: block;
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: var(--rnf-label-size, 13px);
      line-height: 1.35;
    }
    .rnf-modal-body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      color: var(--lumiverse-text, #e5e7eb);
      font-size: 12.5px;
      min-width: 0;
    }
    .rnf-modal-body input[type="checkbox"],
    .rnf-modal-body input[type="range"] {
      accent-color: var(--rnf-accent);
    }
    .rnf-modal-section {
      padding: 10px 12px;
      border-radius: var(--lumiverse-radius, 8px);
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.1));
      background: var(--lumiverse-fill-subtle, rgba(255, 255, 255, 0.03));
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .rnf-modal-section h4 {
      margin: 0;
      font-size: 12px;
      font-weight: 600;
      color: var(--lumiverse-text, #fff);
      letter-spacing: 0.01em;
    }
    .rnf-muted-copy {
      font-size: 11.5px;
      color: var(--lumiverse-text-muted, #9ca3af);
      line-height: 1.45;
    }
    .rnf-delim-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 6px;
    }
    .rnf-delim-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px 10px;
      padding: 5px 8px;
      border-radius: 6px;
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.03));
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.07));
    }
    .rnf-delim-row label {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      font-size: 12px;
      flex: 1 1 150px;
      min-width: 0;
    }
    .rnf-delim-example {
      font-size: 11px;
      color: var(--lumiverse-text-dim, #9ca3af);
      font-family: var(--lumiverse-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    }
    .rnf-range-fallback {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding-top: 2px;
    }
    .rnf-range-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
    }
    .rnf-btn-row {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 4px;
      flex-wrap: wrap;
    }
    .rnf-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 12px;
      border-radius: var(--lumiverse-radius, 8px);
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.14));
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.06));
      color: var(--lumiverse-text, #e5e7eb);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
    }
    .rnf-btn:hover:not(:disabled) {
      border-color: var(--lumiverse-border-hover, rgba(255, 255, 255, 0.28));
    }
    .rnf-btn:disabled,
    .rnf-icon-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .rnf-btn-primary {
      background: var(--rnf-accent);
      color: var(--lumiverse-accent-fg, #fff);
      border-color: transparent;
    }
    .rnf-btn-primary:hover:not(:disabled) {
      opacity: 0.92;
    }
    .rnf-icon-btn-danger:hover:not(:disabled) {
      border-color: var(--lumiverse-danger, #ef4444);
      color: var(--lumiverse-danger, #ef4444);
    }
    .rnf-org-toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .rnf-org-input,
    .rnf-org-select {
      flex: 1;
      min-width: 140px;
      padding: 6px 9px;
      border-radius: var(--lumiverse-radius, 8px);
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.14));
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.05));
      color: var(--lumiverse-text, #fff);
      font-size: 12px;
      box-sizing: border-box;
    }
    .rnf-org-select {
      width: 100%;
    }
    .rnf-org-tree {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 340px;
      overflow-y: auto;
      overflow-x: hidden;
      padding-right: 2px;
      min-width: 0;
    }
    .rnf-org-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.09));
      background: var(--lumiverse-fill-subtle, rgba(255, 255, 255, 0.03));
      font-size: 12px;
      min-width: 0;
      box-sizing: border-box;
    }
    .rnf-org-row[data-parent="true"] {
      background: color-mix(in srgb, var(--lumiverse-fill-subtle, transparent) 85%, var(--rnf-accent) 15%);
    }
    .rnf-org-row-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .rnf-org-script-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 5px;
      background: var(--lumiverse-fill, rgba(255, 255, 255, 0.02));
      border: 1px dashed var(--lumiverse-border, rgba(255, 255, 255, 0.07));
      font-size: 11.5px;
      color: var(--lumiverse-text-muted, #9ca3af);
      min-width: 0;
      box-sizing: border-box;
    }
    .rnf-perm-banner {
      padding: 8px 10px;
      border-radius: var(--lumiverse-radius, 8px);
      border: 1px solid color-mix(in srgb, var(--lumiverse-warning, #f59e0b) 45%, var(--lumiverse-border, transparent));
      background: color-mix(in srgb, var(--lumiverse-warning, #f59e0b) 12%, var(--lumiverse-fill-subtle, transparent));
      font-size: 11.5px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
  `);
  function isRegexTabId(tabId) {
    if (!tabId)
      return false;
    if (regexTabInfo && tabId === regexTabInfo.id)
      return true;
    return /\bregex\b|^regex[-_]?scripts?$/i.test(tabId);
  }
  function isValidPanelContainer(el) {
    if (!el || !el.isConnected)
      return false;
    const tag = el.tagName;
    if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "LABEL") {
      return false;
    }
    const role = el.getAttribute("role");
    if (role === "tab" || role === "button" || role === "menuitem")
      return false;
    if (el.closest('button, [role="tab"], [data-rnf-own]'))
      return false;
    if (el.getClientRects().length === 0)
      return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 160 && rect.height >= 100;
  }
  function locateRegexPanel() {
    const candidateTabIds = Array.from(new Set([regexTabInfo?.id, "regex", "regex-scripts", "regexScripts", "regex_scripts"].filter(Boolean)));
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      for (const id of candidateTabIds) {
        const drawerRoot = document.querySelector(`[data-spindle-drawer-tab="${CSS.escape(id)}"]`);
        if (isValidPanelContainer(drawerRoot)) {
          return drawerRoot;
        }
      }
    }
    const panelCandidates = document.querySelectorAll('[data-component="RegexScriptsPanel"], [data-component="RegexPanel"], [role="tabpanel"][data-tab-id="regex"], [role="tabpanel"][data-tab-id="regex-scripts"], div[data-tab-id="regex"], section[data-tab-id="regex"], aside[data-tab-id="regex"]');
    for (const candidate of Array.from(panelCandidates)) {
      if (isValidPanelContainer(candidate)) {
        return candidate;
      }
    }
    const builtInTitle = typeof ctx.ui.getBuiltInTabTitle === "function" ? (() => {
      try {
        return ctx.ui.getBuiltInTabTitle(regexTabInfo?.id || "regex");
      } catch {
        return;
      }
    })() : undefined;
    const expectedTitleMap = {};
    for (const candidateTitle of ["Regex Scripts", "Regex", regexTabInfo?.tabName, builtInTitle]) {
      if (candidateTitle && candidateTitle.trim()) {
        expectedTitleMap[candidateTitle.trim()] = true;
      }
    }
    const headings = Array.from(document.querySelectorAll('aside h1, aside h2, aside h3, section h1, section h2, section h3, [class*="drawer" i] [class*="title" i], [class*="Drawer"] [class*="Title"], [data-part="title"]'));
    for (const heading of headings) {
      if (heading.closest('[role="dialog"], [role="listbox"], [data-rnf-own], [class*="commandPalette" i]')) {
        continue;
      }
      const text = (heading.textContent || "").trim();
      if (!expectedTitleMap[text])
        continue;
      if (heading.getClientRects().length === 0)
        continue;
      let curr = heading.parentElement;
      while (curr && curr !== document.body) {
        if (isValidPanelContainer(curr)) {
          const rect = curr.getBoundingClientRect();
          if (rect.height > 180 && rect.width > 200) {
            const hasListOrAction = curr.querySelector('button, input, [class*="folder" i], [class*="script" i]') !== null;
            if (hasListOrAction) {
              return curr;
            }
          }
        }
        curr = curr.parentElement;
      }
    }
    if (permissions.uiPanels && typeof ctx.ui.getBuiltInTabRoot === "function" && drawerState.open && (!drawerState.tabId || isRegexTabId(drawerState.tabId))) {
      const targetId = regexTabInfo?.id || "regex";
      try {
        const root = ctx.ui.getBuiltInTabRoot(targetId);
        if (isValidPanelContainer(root)) {
          return root;
        }
      } catch {}
    }
    return null;
  }
  function extractClassToken(el, pattern) {
    const classes = Array.from(el.classList).filter((cls) => !cls.startsWith("rnf-") && !GENERIC_CLASS_TOKENS[cls.toLowerCase()]);
    if (pattern) {
      return classes.find((cls) => pattern.test(cls)) ?? null;
    }
    return classes.find((cls) => /folder|header|group/i.test(cls) || cls.includes("_")) ?? classes.find((cls) => cls.length >= 6) ?? null;
  }
  function isBadgeOrVersionText(txt) {
    return /^\(?\d+\)?$/.test(txt) || /^v?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?$/i.test(txt);
  }
  function extractHeaderMetadata(headerEl) {
    if (headerEl.querySelector('input:not([type="checkbox"]), textarea')) {
      return {
        rawName: "",
        count: 0,
        titleEl: null,
        isUncategorized: false,
        isRenaming: true
      };
    }
    let matchedTitleEl = headerEl.querySelector('[data-part="folder-name"], [data-part="name"], [class*="folderName" i], [class*="folderTitle" i]');
    let titleEl = null;
    let rawName = "";
    if (matchedTitleEl && matchedTitleEl !== headerEl) {
      if (matchedTitleEl.children.length === 0) {
        titleEl = matchedTitleEl;
        rawName = (matchedTitleEl.textContent || "").trim();
      } else {
        const leafChildren = Array.from(matchedTitleEl.querySelectorAll("span, div, strong")).filter((el) => {
          if (el.hasAttribute("data-rnf-own") || el.children.length > 0)
            return false;
          const txt = (el.textContent || "").trim();
          return Boolean(txt) && !isBadgeOrVersionText(txt);
        });
        const bestChild = leafChildren.find((c) => knownFolders.has((c.textContent || "").trim())) ?? leafChildren[0] ?? null;
        if (bestChild) {
          titleEl = bestChild;
          rawName = (bestChild.textContent || "").trim();
        } else {
          rawName = Array.from(matchedTitleEl.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent || "").join(" ").trim();
          titleEl = null;
        }
      }
    }
    if (!rawName) {
      const candidates = Array.from(headerEl.querySelectorAll("span, div, strong")).filter((el) => {
        if (el === headerEl || el.hasAttribute("data-rnf-own"))
          return false;
        if (el.children.length > 0)
          return false;
        const txt = (el.textContent || "").trim();
        if (!txt || isBadgeOrVersionText(txt))
          return false;
        return true;
      });
      titleEl = candidates.find((c) => knownFolders.has((c.textContent || "").trim())) ?? candidates[0] ?? null;
      if (titleEl) {
        rawName = (titleEl.textContent || "").trim();
      } else {
        rawName = Array.from(headerEl.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent || "").join(" ").trim();
      }
    }
    if (!rawName)
      return null;
    let count = knownFolders.get(rawName) ?? 0;
    const badgeCandidates = Array.from(headerEl.querySelectorAll("span, div, small"));
    for (const b of badgeCandidates) {
      if (b === titleEl || b.hasAttribute("data-rnf-own"))
        continue;
      const m = (b.textContent || "").trim().match(/^\(?(\d+)\)?$/);
      if (m) {
        count = parseInt(m[1], 10);
        break;
      }
    }
    const isUncategorized = !knownFolders.has(rawName) && /^(uncategorized|ungrouped|no folder|unassigned|without folder)$/i.test(rawName);
    return {
      rawName,
      count,
      titleEl,
      isUncategorized,
      isRenaming: false
    };
  }
  function isSingleFolderWrapper(firstParent, headerEl, panelRoot) {
    if (firstParent === panelRoot || !firstParent.parentElement || firstParent.parentElement === document.body) {
      return false;
    }
    if (firstParent.querySelector(":scope > [data-rnf-own]")) {
      return false;
    }
    if (firstParent.tagName === "DETAILS" || firstParent.hasAttribute("data-folder") || /folder(Group|Section|Item|Wrapper|Card|Container)|_folder_|_group_/i.test(firstParent.className || "")) {
      return true;
    }
    try {
      const overflowY = window.getComputedStyle(firstParent).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") {
        return false;
      }
    } catch {}
    if (firstParent.firstElementChild === headerEl && firstParent.children.length === 2 && !firstParent.querySelector('input[type="search"]')) {
      const second = firstParent.children[1];
      if (/body|content|list|items|scripts|children/i.test(second.className || "")) {
        return true;
      }
    }
    return false;
  }
  function findNativeFolderUnits(panelRoot) {
    let headerEls = [];
    const tier1 = Array.from(panelRoot.querySelectorAll('[data-part="folder-header"], [data-part="folderHeader"], [class*="_folderHeader_"], [class*="folderHeader"], [class*="folder-header"], [class*="_folderRow_"]')).filter((el) => !el.closest("[data-rnf-own]"));
    if (tier1.length > 0) {
      headerEls = tier1;
    }
    if (headerEls.length === 0) {
      const groupWrappers = Array.from(panelRoot.querySelectorAll('[class*="_folderGroup_"], [class*="_folderSection_"], [class*="_folderItem_"], [class*="_folder_"]')).filter((el) => {
        if (el.closest("[data-rnf-own]"))
          return false;
        const cls = el.className || "";
        if (/folder(Icon|Name|Title|Badge|Count|Chip|Select|Input|Picker)/i.test(cls))
          return false;
        return true;
      });
      const derived = [];
      for (const group of groupWrappers) {
        const firstHeader = group.querySelector(':scope > button, :scope > [role="button"], :scope > [class*="_header_"], :scope > summary, :scope > div:first-child');
        if (firstHeader && !firstHeader.hasAttribute("data-rnf-own")) {
          derived.push(firstHeader);
        }
      }
      if (derived.length > 0) {
        headerEls = derived;
      }
    }
    if (headerEls.length === 0 && learnedHeaderClass && typeof CSS !== "undefined" && CSS.escape) {
      headerEls = Array.from(panelRoot.querySelectorAll(`.${CSS.escape(learnedHeaderClass)}`)).filter((el) => !el.closest("[data-rnf-own]"));
    }
    if (headerEls.length === 0 && knownFolders.size > 0) {
      const leaves = Array.from(panelRoot.querySelectorAll("span, div, button")).filter((el) => {
        if (el.closest("[data-rnf-own], input, textarea, select"))
          return false;
        if (el.children.length > 0 && el.tagName !== "BUTTON")
          return false;
        const txt = (el.textContent || "").trim();
        return knownFolders.has(txt);
      });
      for (const leaf of leaves) {
        const clickable = leaf.closest('button, [role="button"], summary') ?? (leaf.parentElement && leaf.parentElement.querySelector("svg") ? leaf.parentElement : null);
        if (!clickable || clickable === panelRoot)
          continue;
        const cls = extractClassToken(clickable);
        if (cls && typeof CSS !== "undefined" && CSS.escape) {
          learnedHeaderClass = cls;
          headerEls = Array.from(panelRoot.querySelectorAll(`.${CSS.escape(cls)}`)).filter((el) => !el.closest("[data-rnf-own]"));
          if (headerEls.length > 0)
            break;
        }
      }
    }
    headerEls = headerEls.filter((el, idx, arr) => !arr.some((other, oIdx) => oIdx !== idx && other.contains(el)));
    if (headerEls.length === 0) {
      return { listContainer: null, units: [], abortedForRename: false };
    }
    const firstParent = headerEls[0].parentElement;
    if (!firstParent) {
      return { listContainer: null, units: [], abortedForRename: false };
    }
    const allShareDirectParent = headerEls.length > 1 ? headerEls.every((h) => h.parentElement === firstParent) : !isSingleFolderWrapper(firstParent, headerEls[0], panelRoot);
    let listContainer = null;
    const headerSet = new Set(headerEls);
    if (!allShareDirectParent) {
      const groupParent = firstParent.parentElement;
      if (!groupParent) {
        return { listContainer: null, units: [], abortedForRename: false };
      }
      listContainer = groupParent;
      const childrenIndex = new Map;
      Array.from(listContainer.children).forEach((c, idx) => childrenIndex.set(c, idx));
      const units = [];
      for (const h of headerEls) {
        let unitRoot = h;
        while (unitRoot && unitRoot.parentElement !== listContainer) {
          unitRoot = unitRoot.parentElement;
        }
        if (!unitRoot || unitRoot.parentElement !== listContainer)
          continue;
        const meta = extractHeaderMetadata(h);
        if (!meta)
          continue;
        if (meta.isRenaming) {
          return { listContainer, units: [], abortedForRename: true };
        }
        units.push({
          rawName: meta.rawName,
          count: meta.count,
          headerEl: h,
          unitRootEl: unitRoot,
          followingEls: [],
          titleEl: meta.titleEl,
          isUncategorized: meta.isUncategorized,
          domIndex: childrenIndex.get(unitRoot) ?? 0
        });
      }
      return { listContainer, units, abortedForRename: false };
    }
    listContainer = firstParent;
    const directChildren = Array.from(listContainer.children);
    const units = [];
    for (let i = 0;i < directChildren.length; i++) {
      const child = directChildren[i];
      if (!headerSet.has(child))
        continue;
      const meta = extractHeaderMetadata(child);
      if (!meta)
        continue;
      if (meta.isRenaming) {
        return { listContainer, units: [], abortedForRename: true };
      }
      const followingEls = [];
      const headerCollapsed = child.getAttribute("aria-expanded") === "false" || child.getAttribute("data-state") === "closed" || child.getAttribute("data-expanded") === "false";
      if (!headerCollapsed) {
        for (let j = i + 1;j < directChildren.length; j++) {
          const next = directChildren[j];
          if (headerSet.has(next))
            break;
          if (next.hasAttribute("data-rnf-own"))
            continue;
          if (next.tagName === "HR" || /uncategorized|ungrouped|divider|footer/i.test(`${next.className || ""} ${next.getAttribute("data-part") || ""}`)) {
            break;
          }
          followingEls.push(next);
        }
      }
      units.push({
        rawName: meta.rawName,
        count: meta.count,
        headerEl: child,
        unitRootEl: child,
        followingEls,
        titleEl: meta.titleEl,
        isUncategorized: meta.isUncategorized,
        domIndex: i
      });
    }
    return { listContainer, units, abortedForRename: false };
  }
  function restoreElementDecoration(el) {
    el.removeAttribute("data-rnf-nested");
    el.removeAttribute("data-rnf-guided");
    el.removeAttribute("data-rnf-collapsed-ancestor");
    el.style.removeProperty("--rnf-depth");
    el.style.removeProperty("--rnf-indent-step");
    el.style.removeProperty("order");
    const leafStyled = el.querySelectorAll("[data-rnf-leaf], [data-rnf-orig-size]");
    leafStyled.forEach((t) => {
      t.removeAttribute("data-rnf-leaf");
      t.style.removeProperty("--rnf-label-size");
      delete t.dataset.rnfOrigSize;
    });
    if (el.hasAttribute("data-rnf-leaf") || el.hasAttribute("data-rnf-orig-size")) {
      el.removeAttribute("data-rnf-leaf");
      el.style.removeProperty("--rnf-label-size");
      delete el.dataset.rnfOrigSize;
    }
  }
  function restoreFlatContainer(container) {
    if (!container)
      return;
    container.classList.remove("rnf-tree-container");
    for (const child of Array.from(container.children)) {
      if (child.getAttribute("data-rnf-own") === "virtual") {
        child.remove();
      } else if (child.getAttribute("data-rnf-own") === "toolbar") {
        child.style.removeProperty("order");
      } else {
        restoreElementDecoration(child);
      }
    }
    virtualRowCache.clear();
  }
  function bindLongPressContext(el, onOpen) {
    let timer = null;
    let fired = false;
    let start = { x: 0, y: 0 };
    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    el.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) {
        clearTimer();
        return;
      }
      fired = false;
      const t = e.touches[0];
      if (!t)
        return;
      start = { x: t.clientX, y: t.clientY };
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        fired = true;
        navigator.vibrate?.(40);
        onOpen(t.clientX, t.clientY);
      }, 500);
    }, { passive: true });
    el.addEventListener("touchmove", (e) => {
      if (!timer)
        return;
      const t = e.touches[0];
      if (!t)
        return;
      if (Math.abs(t.clientX - start.x) > 10 || Math.abs(t.clientY - start.y) > 10) {
        clearTimer();
      }
    }, { passive: true });
    el.addEventListener("touchend", (e) => {
      clearTimer();
      if (fired) {
        e.preventDefault();
        fired = false;
      }
    });
    el.addEventListener("touchcancel", () => {
      clearTimer();
      fired = false;
    });
  }
  async function promptTextModal(options) {
    if (activePromptModal) {
      try {
        activePromptModal.dismiss();
      } catch {}
      activePromptModal = null;
    }
    const { promise, resolve } = Promise.withResolvers();
    let settled = false;
    const modal = ctx.ui.showModal({
      title: options.title,
      width: 400,
      maxHeight: 300
    });
    activePromptModal = modal;
    const wrap = ctx.dom.createElement("div", { class: "rnf-modal-body" });
    modal.root.appendChild(wrap);
    if (options.message) {
      const msg = ctx.dom.createElement("div", { class: "rnf-muted-copy" });
      msg.textContent = options.message;
      wrap.appendChild(msg);
    }
    const inputSlot = ctx.dom.createElement("div");
    wrap.appendChild(inputSlot);
    let currentVal = options.defaultValue ?? "";
    let textInputHandle = null;
    const finish = (val) => {
      if (settled)
        return;
      settled = true;
      if (activePromptModal === modal) {
        activePromptModal = null;
      }
      textInputHandle?.destroy();
      resolve(val);
      modal.dismiss();
    };
    if (ctx.components?.mountTextInput) {
      textInputHandle = ctx.components.mountTextInput(inputSlot, {
        value: currentVal,
        placeholder: options.placeholder || "",
        autoFocus: true,
        ariaLabel: options.title,
        onChange: (v) => {
          currentVal = v;
        }
      });
    } else {
      const fallbackInput = ctx.dom.createElement("input", {
        type: "text",
        class: "rnf-org-input",
        placeholder: options.placeholder || "",
        value: currentVal,
        "aria-label": options.title
      });
      fallbackInput.style.width = "100%";
      fallbackInput.addEventListener("input", () => {
        currentVal = fallbackInput.value;
      });
      inputSlot.appendChild(fallbackInput);
      setTimeout(() => fallbackInput.focus(), 20);
    }
    const submitCurrent = () => {
      const v = (textInputHandle ? textInputHandle.getValue() : currentVal).trim();
      if (v || options.allowEmpty)
        finish(v);
    };
    inputSlot.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        submitCurrent();
      }
    });
    const btnRow = ctx.dom.createElement("div", { class: "rnf-btn-row" });
    const cancelBtn = ctx.dom.createElement("button", { type: "button", class: "rnf-btn" });
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => finish(null));
    const okBtn = ctx.dom.createElement("button", {
      type: "button",
      class: "rnf-btn rnf-btn-primary"
    });
    okBtn.textContent = options.submitLabel || "Save";
    okBtn.addEventListener("click", submitCurrent);
    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(okBtn);
    wrap.appendChild(btnRow);
    modal.onDismiss(() => {
      if (activePromptModal === modal) {
        activePromptModal = null;
      }
      if (!settled) {
        settled = true;
        textInputHandle?.destroy();
        resolve(null);
      }
    });
    return promise;
  }
  function collectAllKnownFolderPaths() {
    const paths = new Set;
    for (const vf of settings.virtualFolders) {
      const segs = splitSlashOrActivePath(vf, settings);
      for (let i = 0;i < segs.length; i++) {
        paths.add(joinSegmentsForScript(segs.slice(0, i + 1), settings));
      }
    }
    for (const raw of knownFolders.keys()) {
      const segs = resolveFolderSegments(raw, settings);
      for (let i = 0;i < segs.length; i++) {
        paths.add(joinSegmentsForScript(segs.slice(0, i + 1), settings));
      }
    }
    return Array.from(paths).sort((a, b) => naturalCollator.compare(a, b));
  }
  async function openVirtualFolderMenu(node, x, y) {
    const visibleRawList = Array.from(node.visibleRawFolders);
    const allRawList = Array.from(node.subtreeRawFolders);
    const displayPath = node.segments.join(" / ");
    const canRemoveVirtual = allRawList.length === 0;
    const items = [
      {
        key: "toggle_expand",
        label: sessionExpanded.has(node.pathKey) ? "Collapse Subtree" : "Expand Subtree"
      },
      { key: "expand_recursive", label: "Expand All Descendants" },
      { key: "collapse_recursive", label: "Collapse All Descendants" },
      { key: "div1", label: "", type: "divider" },
      { key: "create_sub", label: "New Subfolder…" },
      { key: "rename_subtree", label: "Rename Folder Path…" },
      { key: "move_into", label: "Move Into Parent Folder…" },
      ...node.depth > 0 ? [{ key: "unnest_root", label: "Move to Top Level" }] : [],
      ...visibleRawList.length > 0 ? [
        { key: "div2", label: "", type: "divider" },
        { key: "enable_all", label: `Enable All Scripts (${node.subtreeScriptCount})` },
        { key: "disable_all", label: `Disable All Scripts (${node.subtreeScriptCount})` }
      ] : [],
      ...canRemoveVirtual ? [
        { key: "div3", label: "", type: "divider" },
        { key: "delete_virtual", label: "Remove Empty Folder", danger: true }
      ] : []
    ];
    const { selectedKey } = await ctx.ui.showContextMenu({
      position: { x, y },
      items
    });
    if (!selectedKey)
      return;
    const collectSubtreeKeys = (n, out = []) => {
      out.push(n.pathKey);
      for (const c of n.children.values())
        collectSubtreeKeys(c, out);
      return out;
    };
    switch (selectedKey) {
      case "toggle_expand": {
        seenVirtualKeys.add(node.pathKey);
        if (sessionExpanded.has(node.pathKey)) {
          sessionExpanded.delete(node.pathKey);
        } else {
          sessionExpanded.add(node.pathKey);
        }
        schedulePersistExpanded();
        scheduleApply();
        break;
      }
      case "expand_recursive": {
        for (const k of collectSubtreeKeys(node)) {
          seenVirtualKeys.add(k);
          sessionExpanded.add(k);
        }
        schedulePersistExpanded();
        scheduleApply();
        break;
      }
      case "collapse_recursive": {
        for (const k of collectSubtreeKeys(node)) {
          seenVirtualKeys.add(k);
          sessionExpanded.delete(k);
        }
        schedulePersistExpanded();
        scheduleApply();
        break;
      }
      case "create_sub": {
        const subName = await promptTextModal({
          title: "Create Subfolder",
          message: `Create a nested folder inside "${displayPath}":`,
          placeholder: "e.g. Combat / Bars",
          submitLabel: "Create"
        });
        if (!subName)
          return;
        const subSegs = splitSlashOrActivePath(subName, settings);
        if (subSegs.length === 0)
          return;
        const fullPath = joinSegmentsForScript([...node.segments, ...subSegs], settings);
        seenVirtualKeys.add(node.pathKey);
        sessionExpanded.add(node.pathKey);
        sendBackend({ type: "create_subfolder", folderPath: fullPath });
        break;
      }
      case "rename_subtree": {
        const currentJoined = joinSegmentsForScript(node.segments, settings);
        const nextVal = await promptTextModal({
          title: "Rename Folder Subtree",
          message: allRawList.length > 0 ? `Updates "${displayPath}" and its ${allRawList.length} child folder group(s):` : `Rename "${displayPath}":`,
          defaultValue: currentJoined,
          submitLabel: "Rename"
        });
        if (!nextVal)
          return;
        const newSegs = splitSlashOrActivePath(nextVal, settings);
        if (newSegs.length === 0)
          return;
        sendBackend({
          type: "rename_subtree",
          oldPathSegments: node.segments,
          newPathSegments: newSegs,
          rawFolders: allRawList
        });
        break;
      }
      case "move_into": {
        const existing = collectAllKnownFolderPaths().filter((p) => !segmentsStartWith(splitSlashOrActivePath(p, settings), node.segments));
        const hint = existing.length > 0 ? `Examples: ${existing.slice(0, 3).join(", ")}` : "e.g. Pack / UI";
        const targetParent = await promptTextModal({
          title: "Move Into Parent Folder",
          message: `Enter the parent folder path to place "${node.name}" under (${hint}):`,
          placeholder: "Parent / Subfolder",
          submitLabel: "Move"
        });
        if (!targetParent)
          return;
        const parentSegs = splitSlashOrActivePath(targetParent, settings);
        if (parentSegs.length === 0)
          return;
        sendBackend({
          type: "rename_subtree",
          oldPathSegments: node.segments,
          newPathSegments: [...parentSegs, node.name],
          rawFolders: allRawList
        });
        break;
      }
      case "unnest_root": {
        sendBackend({
          type: "rename_subtree",
          oldPathSegments: node.segments,
          newPathSegments: [node.name],
          rawFolders: allRawList
        });
        break;
      }
      case "enable_all": {
        sendBackend({ type: "batch_set_disabled", rawFolders: visibleRawList, disabled: false });
        break;
      }
      case "disable_all": {
        sendBackend({ type: "batch_set_disabled", rawFolders: visibleRawList, disabled: true });
        break;
      }
      case "delete_virtual": {
        sendBackend({
          type: "delete_virtual_folder",
          folderPath: joinSegmentsForScript(node.segments, settings)
        });
        break;
      }
    }
  }
  function getOrCreateVirtualRow(node) {
    let row = virtualRowCache.get(node.pathKey);
    if (!row) {
      const rowEl = ctx.dom.createElement("div", {
        class: "rnf-virtual-folder",
        "data-rnf-own": "virtual",
        "data-rnf-virtual": node.pathKey,
        role: "button",
        tabindex: "0",
        "aria-expanded": "false"
      });
      rowEl.innerHTML = `
        <span class="rnf-virtual-chevron" aria-hidden="true">${ICON_CHEVRON}</span>
        <span class="rnf-virtual-icon" aria-hidden="true">${ICON_FOLDER}</span>
        <span class="rnf-virtual-title"></span>
        <span class="rnf-virtual-meta">
          <span class="rnf-virtual-badge rnf-sub-count"></span>
          <button type="button" class="rnf-virtual-more" aria-label="Folder options" title="Folder options">${ICON_MORE}</button>
        </span>
      `;
      const toggleNode = () => {
        const latest = virtualRowNodeMap.get(rowEl) ?? node;
        seenVirtualKeys.add(latest.pathKey);
        if (sessionExpanded.has(latest.pathKey)) {
          sessionExpanded.delete(latest.pathKey);
        } else {
          sessionExpanded.add(latest.pathKey);
        }
        schedulePersistExpanded();
        scheduleApply();
      };
      rowEl.addEventListener("click", (e) => {
        const target = e.target;
        if (target.closest(".rnf-virtual-more"))
          return;
        e.stopPropagation();
        toggleNode();
      });
      rowEl.addEventListener("keydown", (e) => {
        const target = e.target;
        if (target.closest(".rnf-virtual-more"))
          return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleNode();
        }
      });
      rowEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = virtualRowNodeMap.get(rowEl);
        if (latest)
          openVirtualFolderMenu(latest, e.clientX, e.clientY);
      });
      const moreBtn = rowEl.querySelector(".rnf-virtual-more");
      moreBtn?.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = moreBtn.getBoundingClientRect();
        const latest = virtualRowNodeMap.get(rowEl);
        if (latest)
          openVirtualFolderMenu(latest, rect.left, rect.bottom + 4);
      });
      bindLongPressContext(rowEl, (x, y) => {
        const latest = virtualRowNodeMap.get(rowEl);
        if (latest)
          openVirtualFolderMenu(latest, x, y);
      });
      virtualRowCache.set(node.pathKey, rowEl);
      row = rowEl;
    }
    virtualRowNodeMap.set(row, node);
    return row;
  }
  function dismissActiveModalForKind(nextKind) {
    if (activePrimaryModal) {
      if (activePrimaryModal.kind === nextKind) {
        return true;
      }
      if (activePromptModal) {
        try {
          activePromptModal.dismiss();
        } catch {}
        activePromptModal = null;
      }
      try {
        activePrimaryModal.handle.dismiss();
      } catch {}
      activePrimaryModal = null;
    }
    return false;
  }
  function openSettingsModal() {
    if (dismissActiveModalForKind("settings"))
      return;
    const modal = ctx.ui.showModal({
      title: "Regex Nested Folders — Options",
      width: 460,
      maxHeight: 620
    });
    activePrimaryModal = { kind: "settings", handle: modal };
    const cleanups = [];
    const body = ctx.dom.createElement("div", { class: "rnf-modal-body" });
    modal.root.appendChild(body);
    const masterSec = ctx.dom.createElement("div", { class: "rnf-modal-section" });
    const masterRow = ctx.dom.createElement("div");
    masterRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px";
    masterRow.innerHTML = `
      <div>
        <div style="font-weight:600;font-size:13px">Enable Nested Folders</div>
        <div class="rnf-muted-copy">Group folder paths into collapsible trees inside the Regex Scripts tab</div>
      </div>
    `;
    const switchSlot = ctx.dom.createElement("div");
    masterRow.appendChild(switchSlot);
    masterSec.appendChild(masterRow);
    body.appendChild(masterSec);
    if (ctx.components?.mountSwitch) {
      const sw = ctx.components.mountSwitch(switchSlot, {
        checked: settings.enabled,
        ariaLabel: "Enable Nested Folders",
        onChange: (checked) => persistSettingsPatch({ enabled: checked })
      });
      cleanups.push(() => sw.destroy());
    } else {
      const cb = ctx.dom.createElement("input", {
        type: "checkbox",
        "aria-label": "Enable Nested Folders"
      });
      cb.checked = settings.enabled;
      cb.addEventListener("change", () => persistSettingsPatch({ enabled: cb.checked }));
      switchSlot.appendChild(cb);
    }
    const delimSec = ctx.dom.createElement("div", { class: "rnf-modal-section" });
    delimSec.innerHTML = `
      <h4>Folder Path Delimiters</h4>
      <div class="rnf-muted-copy">Any folder containing an enabled separator is automatically nested into parent and child folders.</div>
    `;
    const delimGrid = ctx.dom.createElement("div", { class: "rnf-delim-grid" });
    for (const item of BUILTIN_DELIMITERS) {
      const row = ctx.dom.createElement("div", { class: "rnf-delim-row" });
      const checked = settings.delimiters.includes(item.id);
      row.innerHTML = `
        <label>
          <input type="checkbox" ${checked ? "checked" : ""} />
          <span>${escapeHtml(item.label)}</span>
        </label>
        <span class="rnf-delim-example">${escapeHtml(item.example)}</span>
      `;
      const cb = row.querySelector("input");
      cb.addEventListener("change", () => {
        const nextSet = new Set(settings.delimiters);
        if (cb.checked)
          nextSet.add(item.id);
        else
          nextSet.delete(item.id);
        persistSettingsPatch({ delimiters: Array.from(nextSet) });
      });
      delimGrid.appendChild(row);
    }
    delimSec.appendChild(delimGrid);
    const customWrap = ctx.dom.createElement("div");
    customWrap.style.marginTop = "4px";
    const customLabel = ctx.dom.createElement("div", { class: "rnf-muted-copy" });
    customLabel.style.marginBottom = "4px";
    customLabel.textContent = "Custom delimiter (optional):";
    const customSlot = ctx.dom.createElement("div");
    customWrap.appendChild(customLabel);
    customWrap.appendChild(customSlot);
    delimSec.appendChild(customWrap);
    body.appendChild(delimSec);
    if (ctx.components?.mountTextInput) {
      const customInput = ctx.components.mountTextInput(customSlot, {
        value: settings.customDelimiter,
        placeholder: "e.g. // or ->",
        ariaLabel: "Custom delimiter",
        onChange: (v) => persistSettingsPatch({ customDelimiter: v })
      });
      cleanups.push(() => customInput.destroy());
    } else {
      const inp = ctx.dom.createElement("input", {
        type: "text",
        class: "rnf-org-input",
        placeholder: "e.g. // or ->",
        value: settings.customDelimiter,
        "aria-label": "Custom delimiter"
      });
      inp.style.width = "100%";
      inp.addEventListener("input", () => persistSettingsPatch({ customDelimiter: inp.value }));
      customSlot.appendChild(inp);
    }
    const dispSec = ctx.dom.createElement("div", { class: "rnf-modal-section" });
    dispSec.innerHTML = `<h4>Display & Behavior</h4>`;
    body.appendChild(dispSec);
    const addCheckboxOption = (key, label, hint) => {
      const slot = ctx.dom.createElement("div");
      dispSec.appendChild(slot);
      if (ctx.components?.mountCheckbox) {
        const h = ctx.components.mountCheckbox(slot, {
          checked: Boolean(settings[key]),
          label,
          hint,
          onChange: (on) => persistSettingsPatch({ [key]: on })
        });
        cleanups.push(() => h.destroy());
      } else {
        const fallback = ctx.dom.createElement("label");
        fallback.style.cssText = "display:flex;align-items:flex-start;gap:8px;cursor:pointer";
        const cb = ctx.dom.createElement("input", { type: "checkbox" });
        cb.checked = Boolean(settings[key]);
        cb.addEventListener("change", () => persistSettingsPatch({ [key]: cb.checked }));
        const textWrap = ctx.dom.createElement("div");
        textWrap.innerHTML = `<div>${escapeHtml(label)}</div><div class="rnf-muted-copy" style="font-size:11px">${escapeHtml(hint)}</div>`;
        fallback.appendChild(cb);
        fallback.appendChild(textWrap);
        slot.appendChild(fallback);
      }
    };
    addCheckboxOption("trimLeafPrefix", "Trim parent prefix on child folders", 'Display "Bars" instead of "Combat / HUD / Bars" inside expanded parent folders');
    addCheckboxOption("showGuideLines", "Show tree guide lines", "Draw subtle vertical alignment guides alongside nested levels");
    addCheckboxOption("showSubtreeCounts", "Show aggregate counts on parent folders", "Display total subfolder and script counts on parent headers");
    addCheckboxOption("startCollapsed", "Collapse newly discovered parent folders", "Start parent trees collapsed to match native Regex Scripts folders");
    addCheckboxOption("rememberExpandedState", "Remember expanded parent folders", "Restore open parent trees across sessions");
    addCheckboxOption("sortTreeAlphabetically", "Sort sibling folders alphabetically", "Off preserves Lumiverse script execution sort order");
    const sliderSlot = ctx.dom.createElement("div");
    dispSec.appendChild(sliderSlot);
    if (ctx.components?.mountRangeSlider) {
      const slider = ctx.components.mountRangeSlider(sliderSlot, {
        label: "Nesting indent per level",
        min: 10,
        max: 28,
        step: 2,
        integer: true,
        value: settings.indentPx,
        format: { suffix: "px" },
        onCommit: (v) => persistSettingsPatch({ indentPx: v })
      });
      cleanups.push(() => slider.destroy());
    } else {
      const rangeWrap = ctx.dom.createElement("div", { class: "rnf-range-fallback" });
      const rangeHead = ctx.dom.createElement("div", { class: "rnf-range-header" });
      const rangeTitle = ctx.dom.createElement("span");
      rangeTitle.textContent = "Nesting indent per level";
      const rangeVal = ctx.dom.createElement("span", { class: "rnf-virtual-badge" });
      rangeVal.textContent = `${settings.indentPx}px`;
      rangeHead.appendChild(rangeTitle);
      rangeHead.appendChild(rangeVal);
      const rangeInput = ctx.dom.createElement("input", {
        type: "range",
        min: "10",
        max: "28",
        step: "2",
        value: String(settings.indentPx),
        "aria-label": "Nesting indent per level"
      });
      rangeInput.addEventListener("input", () => {
        rangeVal.textContent = `${rangeInput.value}px`;
      });
      rangeInput.addEventListener("change", () => {
        persistSettingsPatch({ indentPx: parseInt(rangeInput.value, 10) });
      });
      rangeWrap.appendChild(rangeHead);
      rangeWrap.appendChild(rangeInput);
      sliderSlot.appendChild(rangeWrap);
    }
    const modeSec = ctx.dom.createElement("div", { class: "rnf-modal-section" });
    modeSec.innerHTML = `
      <h4>Folder Move & Rename Mode</h4>
      <div class="rnf-muted-copy">Controls whether organizing folders rewrites script folder paths or applies a non-destructive virtual overlay.</div>
    `;
    const modeSlot = ctx.dom.createElement("div");
    modeSec.appendChild(modeSlot);
    body.appendChild(modeSec);
    const modeOptions = [
      {
        value: "auto",
        label: "Automatic (Recommended)",
        sublabel: "Updates writable script folders; uses virtual overlay for versioned/protected folders"
      },
      {
        value: "virtual",
        label: "Virtual Overlay Only",
        sublabel: "Nests visually without changing any script folder names"
      },
      {
        value: "script_folder",
        label: "Script Folder Path",
        sublabel: "Writes full path (e.g. Parent/Child) onto regex scripts"
      }
    ];
    if (ctx.components?.mountSelect) {
      const sel = ctx.components.mountSelect(modeSlot, {
        value: settings.mutationMode,
        ariaLabel: "Folder Move and Rename Mode",
        options: modeOptions,
        onChange: (val) => persistSettingsPatch({ mutationMode: val || "auto" })
      });
      cleanups.push(() => sel.destroy());
    } else {
      const selEl = ctx.dom.createElement("select", {
        class: "rnf-org-select",
        "aria-label": "Folder Move and Rename Mode"
      });
      for (const opt of modeOptions) {
        const optEl = ctx.dom.createElement("option", { value: opt.value });
        optEl.textContent = `${opt.label} — ${opt.sublabel}`;
        optEl.selected = settings.mutationMode === opt.value;
        selEl.appendChild(optEl);
      }
      selEl.addEventListener("change", () => {
        persistSettingsPatch({ mutationMode: selEl.value || "auto" });
      });
      modeSlot.appendChild(selEl);
    }
    modal.onDismiss(() => {
      if (activePrimaryModal?.handle === modal) {
        activePrimaryModal = null;
      }
      for (const fn of cleanups) {
        try {
          fn();
        } catch {}
      }
    });
  }
  function openOrganizerModal() {
    if (dismissActiveModalForKind("organizer")) {
      sendBackend({ type: "refresh" });
      return;
    }
    sendBackend({ type: "refresh" });
    const modal = ctx.ui.showModal({
      title: "Regex Nested Folders — Tree Organizer",
      width: 540,
      maxHeight: 640
    });
    activePrimaryModal = { kind: "organizer", handle: modal };
    let scopeFilter = "all";
    let searchQuery = "";
    const selectedRawFolders = new Set;
    const expandedOrgFolders = new Set;
    const body = ctx.dom.createElement("div", { class: "rnf-modal-body" });
    modal.root.appendChild(body);
    const bannerSlot = ctx.dom.createElement("div");
    body.appendChild(bannerSlot);
    const topControls = ctx.dom.createElement("div", { class: "rnf-org-toolbar" });
    const searchInput = ctx.dom.createElement("input", {
      type: "search",
      class: "rnf-org-input",
      placeholder: "Filter folders or scripts…",
      "aria-label": "Filter folders or scripts",
      value: searchQuery
    });
    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value;
      renderTreeList();
    });
    searchInput.addEventListener("search", () => {
      searchQuery = searchInput.value;
      renderTreeList();
    });
    topControls.appendChild(searchInput);
    const scopeButtons = new Map;
    for (const sc of ["all", "global", "character", "chat"]) {
      const btn = ctx.dom.createElement("button", {
        type: "button",
        class: "rnf-icon-btn"
      });
      btn.textContent = sc.charAt(0).toUpperCase() + sc.slice(1);
      btn.addEventListener("click", () => {
        scopeFilter = sc;
        syncScopeButtons();
        renderTreeList();
      });
      scopeButtons.set(sc, btn);
      topControls.appendChild(btn);
    }
    body.appendChild(topControls);
    const actionBar = ctx.dom.createElement("div", { class: "rnf-org-toolbar" });
    const newFolderBtn = ctx.dom.createElement("button", { type: "button", class: "rnf-btn" });
    newFolderBtn.innerHTML = `${ICON_PLUS}<span>New Nested Folder</span>`;
    newFolderBtn.addEventListener("click", async () => {
      const path = await promptTextModal({
        title: "New Nested Folder",
        message: "Enter a nested folder path (e.g. Combat / HUD / Bars):",
        placeholder: "Parent / Subfolder",
        submitLabel: "Create"
      });
      if (path)
        sendBackend({ type: "create_subfolder", folderPath: path });
    });
    actionBar.appendChild(newFolderBtn);
    const groupSelectedBtn = ctx.dom.createElement("button", {
      type: "button",
      class: "rnf-btn rnf-btn-primary"
    });
    const updateGroupBtnLabel = () => {
      groupSelectedBtn.textContent = selectedRawFolders.size > 0 ? `Nest Selected (${selectedRawFolders.size}) Into…` : "Select folders below to group…";
      groupSelectedBtn.disabled = selectedRawFolders.size === 0;
    };
    updateGroupBtnLabel();
    groupSelectedBtn.addEventListener("click", async () => {
      if (selectedRawFolders.size === 0)
        return;
      const parentPath = await promptTextModal({
        title: `Nest ${selectedRawFolders.size} Folder(s)`,
        message: "Enter the parent folder path to place the selected folders inside:",
        placeholder: "e.g. My Pack / Display",
        submitLabel: "Nest Folders"
      });
      if (!parentPath)
        return;
      sendBackend({
        type: "move_folders",
        rawFolders: Array.from(selectedRawFolders),
        targetParentPath: parentPath
      });
      selectedRawFolders.clear();
      updateGroupBtnLabel();
    });
    actionBar.appendChild(groupSelectedBtn);
    const clearVirtualBtn = ctx.dom.createElement("button", {
      type: "button",
      class: "rnf-btn"
    });
    clearVirtualBtn.textContent = "Reset Virtual Overrides";
    clearVirtualBtn.addEventListener("click", async () => {
      if (activePromptModal) {
        try {
          activePromptModal.dismiss();
        } catch {}
        activePromptModal = null;
      }
      const { confirmed } = await ctx.ui.showConfirm({
        title: "Reset Virtual Parent Overrides",
        message: "Remove all virtual parent folder overrides? Scripts with path delimiters in their own folder names will remain nested.",
        variant: "warning",
        confirmLabel: "Reset"
      });
      if (confirmed) {
        persistSettingsPatch({ customParents: {} });
        syncHeaderChrome();
        renderTreeList();
      }
    });
    actionBar.appendChild(clearVirtualBtn);
    body.appendChild(actionBar);
    const treeListEl = ctx.dom.createElement("div", { class: "rnf-org-tree" });
    body.appendChild(treeListEl);
    function syncScopeButtons() {
      for (const [sc, btn] of scopeButtons.entries()) {
        const active = scopeFilter === sc;
        btn.setAttribute("data-active", String(active));
        btn.setAttribute("aria-pressed", String(active));
      }
    }
    function syncHeaderChrome() {
      bannerSlot.replaceChildren();
      if (!permissions.regexRead) {
        const banner = ctx.dom.createElement("div", { class: "rnf-perm-banner" });
        banner.innerHTML = `
          <span>Enable <strong>regex_scripts</strong> (and optional <strong>regex_scripts_unrestricted</strong>) in Extensions to inspect and batch-organize all scripts here.</span>
        `;
        const openExtBtn = ctx.dom.createElement("button", { type: "button", class: "rnf-btn" });
        openExtBtn.textContent = "Extensions";
        openExtBtn.addEventListener("click", () => {
          modal.dismiss();
          ctx.events.emit("open-settings", { view: "extensions" });
        });
        banner.appendChild(openExtBtn);
        bannerSlot.appendChild(banner);
      } else if (!permissions.regexUnrestricted && settings.mutationMode !== "virtual") {
        const banner = ctx.dom.createElement("div", { class: "rnf-perm-banner" });
        banner.innerHTML = `
          <span>Virtual nesting is active. Grant <strong>regex_scripts_unrestricted</strong> if you also want to rewrite folder strings on existing scripts.</span>
        `;
        bannerSlot.appendChild(banner);
      } else {
        bannerSlot.style.display = "none";
      }
      if (bannerSlot.children.length > 0) {
        bannerSlot.style.display = "";
      }
      clearVirtualBtn.style.display = Object.keys(settings.customParents).length > 0 ? "" : "none";
      syncScopeButtons();
    }
    function renderScriptChildren(list, depth) {
      const indentPx = Math.min(depth, 6) * 16;
      for (const s of list) {
        const sRow = ctx.dom.createElement("div", { class: "rnf-org-script-row" });
        sRow.style.marginLeft = `${indentPx}px`;
        const sTitle = ctx.dom.createElement("span", { class: "rnf-org-row-title" });
        sTitle.textContent = `${s.disabled ? "○ " : "● "}${s.name}`;
        const sScope = ctx.dom.createElement("span", { class: "rnf-virtual-badge" });
        sScope.textContent = s.scope;
        const sMoveBtn = ctx.dom.createElement("button", { type: "button", class: "rnf-icon-btn" });
        sMoveBtn.textContent = "Folder…";
        sMoveBtn.addEventListener("click", async () => {
          const targetFolder = await promptTextModal({
            title: `Assign Folder — ${s.name}`,
            message: "Enter nested folder path (or leave empty to remove folder):",
            defaultValue: s.folder,
            placeholder: "e.g. Combat / HUD",
            submitLabel: "Assign",
            allowEmpty: true
          });
          if (targetFolder === null)
            return;
          sendBackend({
            type: "move_scripts",
            scriptIds: [s.id],
            targetFolder
          });
        });
        sRow.appendChild(sTitle);
        sRow.appendChild(sScope);
        sRow.appendChild(sMoveBtn);
        treeListEl.appendChild(sRow);
      }
    }
    function renderTreeList() {
      treeListEl.replaceChildren();
      const q = searchQuery.trim().toLowerCase();
      const allValidSelectableFolders = new Set;
      for (const s of scripts) {
        const f = s.folder.trim();
        if (f)
          allValidSelectableFolders.add(f);
      }
      for (const vf of settings.virtualFolders) {
        const f = vf.trim();
        if (f)
          allValidSelectableFolders.add(f);
      }
      for (const sel of Array.from(selectedRawFolders)) {
        if (!allValidSelectableFolders.has(sel)) {
          selectedRawFolders.delete(sel);
        }
      }
      updateGroupBtnLabel();
      const filteredScripts = scripts.filter((s) => {
        if (scopeFilter !== "all" && s.scope !== scopeFilter)
          return false;
        if (!q)
          return true;
        const resolvedLabel = resolveFolderSegments(s.folder, settings).join(" / ").toLowerCase();
        return s.name.toLowerCase().includes(q) || s.folder.toLowerCase().includes(q) || resolvedLabel.includes(q);
      });
      const byRawFolder = new Map;
      const uncategorizedScripts = [];
      for (const s of filteredScripts) {
        const f = s.folder.trim();
        if (!f) {
          uncategorizedScripts.push(s);
          continue;
        }
        const arr = byRawFolder.get(f) ?? [];
        arr.push(s);
        byRawFolder.set(f, arr);
      }
      const existingResolvedList = Array.from(byRawFolder.keys()).map((rf) => resolveFolderSegments(rf, settings));
      for (const vf of settings.virtualFolders) {
        const vfSegs = splitSlashOrActivePath(vf, settings);
        if (vfSegs.length === 0)
          continue;
        const vfJoined = vfSegs.join(" / ").toLowerCase();
        if (q && !vf.toLowerCase().includes(q) && !vfJoined.includes(q))
          continue;
        const alreadyCovered = existingResolvedList.some((segs) => segmentsStartWith(segs, vfSegs));
        if (!alreadyCovered && !byRawFolder.has(vf)) {
          byRawFolder.set(vf, []);
        }
      }
      if (byRawFolder.size === 0 && uncategorizedScripts.length === 0) {
        const empty = ctx.dom.createElement("div");
        empty.style.cssText = "padding:20px;text-align:center;color:var(--lumiverse-text-muted)";
        empty.textContent = permissions.regexRead ? "No folders or scripts match the current filter." : "Grant regex_scripts permission or create a virtual nested folder above.";
        treeListEl.appendChild(empty);
        return;
      }
      const entries = Array.from(byRawFolder.entries()).map(([rawFolder, list]) => ({
        rawFolder,
        scripts: list,
        segments: resolveFolderSegments(rawFolder, settings),
        isPureVirtual: list.length === 0 && !knownFolders.has(rawFolder)
      }));
      entries.sort((a, b) => compareSegmentPaths(a.segments, b.segments, naturalCollator));
      const renderedAncestors = new Set;
      for (const entry of entries) {
        for (let d = 0;d < entry.segments.length - 1; d++) {
          const ancKey = toPathKey(entry.segments, d);
          if (renderedAncestors.has(ancKey))
            continue;
          renderedAncestors.add(ancKey);
          const ancRow = ctx.dom.createElement("div", {
            class: "rnf-org-row",
            "data-parent": "true"
          });
          ancRow.style.marginLeft = `${Math.min(d, 6) * 16}px`;
          ancRow.innerHTML = `
            <span class="rnf-virtual-icon" aria-hidden="true">${ICON_FOLDER}</span>
            <span class="rnf-org-row-title" style="font-weight:600">${escapeHtml(entry.segments[d])}</span>
            <span class="rnf-virtual-badge">Parent</span>
          `;
          treeListEl.appendChild(ancRow);
        }
        const selfKey = toPathKey(entry.segments);
        renderedAncestors.add(selfKey);
        const depth = Math.max(0, entry.segments.length - 1);
        const leafLabel = entry.segments[entry.segments.length - 1] || entry.rawFolder;
        const isScriptsExpanded = expandedOrgFolders.has(entry.rawFolder);
        const hasChildEntries = entries.some((other) => other !== entry && segmentsStartWith(other.segments, entry.segments));
        const row = ctx.dom.createElement("div", {
          class: "rnf-org-row",
          ...hasChildEntries ? { "data-parent": "true" } : {}
        });
        row.style.marginLeft = `${Math.min(depth, 6) * 16}px`;
        const cb = ctx.dom.createElement("input", {
          type: "checkbox",
          "aria-label": `Select folder ${leafLabel}`
        });
        cb.checked = selectedRawFolders.has(entry.rawFolder);
        cb.addEventListener("change", () => {
          if (cb.checked)
            selectedRawFolders.add(entry.rawFolder);
          else
            selectedRawFolders.delete(entry.rawFolder);
          updateGroupBtnLabel();
        });
        const titleSpan = ctx.dom.createElement("span", { class: "rnf-org-row-title" });
        titleSpan.style.cursor = entry.scripts.length > 0 ? "pointer" : "default";
        titleSpan.textContent = entry.scripts.length > 0 ? `${isScriptsExpanded ? "▾ " : "▸ "}${leafLabel}` : leafLabel;
        titleSpan.title = `Raw folder: ${entry.rawFolder}`;
        if (entry.scripts.length > 0) {
          titleSpan.addEventListener("click", () => {
            if (expandedOrgFolders.has(entry.rawFolder))
              expandedOrgFolders.delete(entry.rawFolder);
            else
              expandedOrgFolders.add(entry.rawFolder);
            renderTreeList();
          });
        }
        const countBadge = ctx.dom.createElement("span", { class: "rnf-virtual-badge" });
        countBadge.textContent = `${entry.scripts.length}`;
        const moveBtn = ctx.dom.createElement("button", { type: "button", class: "rnf-icon-btn" });
        moveBtn.textContent = "Move";
        moveBtn.addEventListener("click", async () => {
          const dest = await promptTextModal({
            title: `Move "${leafLabel}"`,
            message: "Enter target parent folder path (or leave empty to move to top level):",
            defaultValue: entry.segments.slice(0, -1).join(" / "),
            placeholder: "Parent / Subfolder",
            submitLabel: "Move",
            allowEmpty: true
          });
          if (dest === null)
            return;
          sendBackend({
            type: "move_folders",
            rawFolders: [entry.rawFolder],
            targetParentPath: dest
          });
        });
        row.appendChild(cb);
        row.appendChild(titleSpan);
        if (entry.isPureVirtual || settings.customParents[entry.rawFolder]) {
          const virtTag = ctx.dom.createElement("span", { class: "rnf-virtual-badge" });
          virtTag.textContent = "virtual";
          row.appendChild(virtTag);
        }
        row.appendChild(countBadge);
        if (depth > 0) {
          const topBtn = ctx.dom.createElement("button", { type: "button", class: "rnf-icon-btn" });
          topBtn.textContent = "Unnest";
          topBtn.addEventListener("click", () => {
            sendBackend({
              type: "move_folders",
              rawFolders: [entry.rawFolder],
              targetParentPath: ""
            });
          });
          row.appendChild(topBtn);
        }
        row.appendChild(moveBtn);
        if (entry.isPureVirtual) {
          const delBtn = ctx.dom.createElement("button", {
            type: "button",
            class: "rnf-icon-btn rnf-icon-btn-danger",
            title: "Remove empty virtual folder"
          });
          delBtn.textContent = "Remove";
          delBtn.addEventListener("click", () => {
            sendBackend({
              type: "delete_virtual_folder",
              folderPath: joinSegmentsForScript(entry.segments, settings)
            });
          });
          row.appendChild(delBtn);
        }
        treeListEl.appendChild(row);
        if (isScriptsExpanded && entry.scripts.length > 0) {
          renderScriptChildren(entry.scripts, depth + 1);
        }
      }
      if (uncategorizedScripts.length > 0) {
        const uncKey = "__uncategorized__";
        const isUncOpen = expandedOrgFolders.has(uncKey);
        const uncRow = ctx.dom.createElement("div", { class: "rnf-org-row" });
        uncRow.style.cursor = "pointer";
        uncRow.innerHTML = `
          <span class="rnf-org-row-title" style="color:var(--lumiverse-text-muted)">${isUncOpen ? "▾" : "▸"} Uncategorized Scripts</span>
          <span class="rnf-virtual-badge">${uncategorizedScripts.length}</span>
        `;
        uncRow.addEventListener("click", () => {
          if (expandedOrgFolders.has(uncKey))
            expandedOrgFolders.delete(uncKey);
          else
            expandedOrgFolders.add(uncKey);
          renderTreeList();
        });
        treeListEl.appendChild(uncRow);
        if (isUncOpen) {
          renderScriptChildren(uncategorizedScripts, 1);
        }
      }
    }
    syncHeaderChrome();
    renderTreeList();
    const unsubModalSync = ctx.onBackendMessage((payload) => {
      if (payload?.type === "state_snapshot" || payload?.type === "settings_updated") {
        syncHeaderChrome();
        renderTreeList();
      }
    });
    modal.onDismiss(() => {
      if (activePrimaryModal?.handle === modal) {
        activePrimaryModal = null;
      }
      unsubModalSync();
    });
  }
  function collectFallbackExpandableKeys() {
    const keys = new Set(currentTreeVirtualKeys);
    for (const key of virtualRowCache.keys())
      keys.add(key);
    for (const vf of settings.virtualFolders) {
      const segs = splitSlashOrActivePath(vf, settings);
      for (let i = 0;i < segs.length; i++)
        keys.add(toPathKey(segs, i));
    }
    for (const raw of knownFolders.keys()) {
      const segs = resolveFolderSegments(raw, settings);
      for (let i = 0;i < segs.length - 1; i++)
        keys.add(toPathKey(segs, i));
    }
    return Array.from(keys);
  }
  function ensureToolbar(panelRoot, listContainer) {
    let bar = toolbarEl;
    if (!bar) {
      bar = ctx.dom.createElement("div", {
        class: "rnf-toolbar",
        "data-rnf-own": "toolbar",
        role: "toolbar",
        "aria-label": "Regex Nested Folders controls"
      });
      toolbarEl = bar;
      bar.innerHTML = `
        <div class="rnf-toolbar-left">
          <button type="button" class="rnf-toggle-pill" data-action="toggle" aria-pressed="true">
            <span class="rnf-toggle-dot" aria-hidden="true"></span>
            <span aria-hidden="true">${ICON_TREE}</span>
            <span class="rnf-toggle-label">Nested</span>
          </button>
          <span class="rnf-virtual-badge rnf-tree-summary" style="display:none"></span>
        </div>
        <div class="rnf-toolbar-right">
          <button type="button" class="rnf-icon-btn" data-action="expand-all" title="Expand all parent folders" aria-label="Expand all parent folders">${ICON_EXPAND_ALL}</button>
          <button type="button" class="rnf-icon-btn" data-action="collapse-all" title="Collapse all parent folders" aria-label="Collapse all parent folders">${ICON_COLLAPSE_ALL}</button>
          <button type="button" class="rnf-icon-btn" data-action="new-folder" title="Create nested folder" aria-label="Create nested folder">${ICON_PLUS}</button>
          <button type="button" class="rnf-icon-btn" data-action="organize" title="Organize nested folder tree">Organize</button>
          <button type="button" class="rnf-icon-btn" data-action="settings" title="Nested folder options" aria-label="Nested folder options">${ICON_GEAR}</button>
        </div>
      `;
      bar.addEventListener("click", async (e) => {
        const btn = e.target.closest("[data-action]");
        if (!btn)
          return;
        const action = btn.getAttribute("data-action");
        if (action === "toggle") {
          persistSettingsPatch({ enabled: !settings.enabled });
          return;
        }
        if (action === "expand-all") {
          for (const key of collectFallbackExpandableKeys()) {
            seenVirtualKeys.add(key);
            sessionExpanded.add(key);
          }
          schedulePersistExpanded();
          scheduleApply();
          return;
        }
        if (action === "collapse-all") {
          for (const key of collectFallbackExpandableKeys()) {
            seenVirtualKeys.add(key);
          }
          sessionExpanded.clear();
          schedulePersistExpanded();
          scheduleApply();
          return;
        }
        if (action === "new-folder") {
          const path = await promptTextModal({
            title: "Create Nested Folder",
            message: 'Enter a folder path using "/" (e.g. Combat / HUD / Bars):',
            placeholder: "Parent / Subfolder",
            submitLabel: "Create"
          });
          if (path)
            sendBackend({ type: "create_subfolder", folderPath: path });
          return;
        }
        if (action === "organize") {
          openOrganizerModal();
          return;
        }
        if (action === "settings") {
          openSettingsModal();
        }
      });
    }
    const toggleBtn = bar.querySelector('[data-action="toggle"]');
    const toggleLabel = bar.querySelector(".rnf-toggle-label");
    if (toggleBtn) {
      toggleBtn.setAttribute("data-active", String(settings.enabled));
      toggleBtn.setAttribute("aria-pressed", String(settings.enabled));
      toggleBtn.setAttribute("title", settings.enabled ? "Nested folder view enabled (click for flat view)" : "Nested folder view disabled (click to enable)");
    }
    if (toggleLabel)
      toggleLabel.textContent = settings.enabled ? "Nested" : "Flat";
    for (const sel of ['[data-action="expand-all"]', '[data-action="collapse-all"]']) {
      const b = bar.querySelector(sel);
      if (b)
        b.setAttribute("data-hidden", String(!settings.enabled));
    }
    if (!listContainer) {
      bar.style.removeProperty("order");
      if (bar.parentElement && panelRoot.contains(bar)) {
        return;
      }
      const searchEl = panelRoot.querySelector('input[type="search"], input[placeholder*="search" i], input[placeholder*="filter" i]');
      let searchBlock = searchEl;
      while (searchBlock && searchBlock.parentElement && searchBlock.parentElement !== panelRoot) {
        searchBlock = searchBlock.parentElement;
      }
      const anchorBefore = searchBlock && searchBlock.parentElement === panelRoot ? searchBlock.nextElementSibling : panelRoot.children[1] ?? null;
      if (anchorBefore && anchorBefore.parentElement === panelRoot) {
        panelRoot.insertBefore(bar, anchorBefore);
      } else {
        panelRoot.appendChild(bar);
      }
      return;
    }
    if (listContainer === panelRoot) {
      if (bar.parentElement !== panelRoot) {
        panelRoot.prepend(bar);
      }
      return;
    }
    bar.style.removeProperty("order");
    const listParent = listContainer.parentElement;
    if (listParent && panelRoot.contains(listParent)) {
      if (bar.parentElement !== listParent || bar.nextElementSibling !== listContainer) {
        listParent.insertBefore(bar, listContainer);
      }
    } else if (bar.parentElement !== panelRoot) {
      panelRoot.prepend(bar);
    }
  }
  function bindSearchWatcher(panelRoot) {
    const input = panelRoot.querySelector('input[type="search"], input[placeholder*="search" i], input[placeholder*="filter" i]');
    if (input === activeSearchInput)
      return;
    if (activeSearchCleanup) {
      activeSearchCleanup();
      activeSearchCleanup = null;
    }
    activeSearchInput = input;
    if (input) {
      const onSearchChange = () => scheduleApply();
      input.addEventListener("input", onSearchChange);
      input.addEventListener("change", onSearchChange);
      input.addEventListener("search", onSearchChange);
      activeSearchCleanup = () => {
        input.removeEventListener("input", onSearchChange);
        input.removeEventListener("change", onSearchChange);
        input.removeEventListener("search", onSearchChange);
      };
    }
  }
  function buildFolderTree(units) {
    const roots = new Map;
    const uncategorizedUnits = [];
    const ensureNode = (segments, depth, orderHint) => {
      const key = toPathKey(segments, depth);
      const mapKey = segments[depth].toLowerCase();
      const parentMap = depth === 0 ? roots : ensureNode(segments, depth - 1, orderHint).children;
      let node = parentMap.get(mapKey);
      if (!node) {
        node = {
          pathKey: key,
          segments: segments.slice(0, depth + 1),
          name: segments[depth],
          depth,
          orderHint,
          children: new Map,
          directUnits: [],
          isPureVirtualPlaceholder: false,
          hasVirtualFolderDefinition: false,
          subtreeScriptCount: 0,
          subtreeFolderCount: 0,
          visibleRawFolders: new Set,
          subtreeRawFolders: new Set
        };
        parentMap.set(mapKey, node);
      } else if (orderHint < node.orderHint) {
        node.orderHint = orderHint;
      }
      return node;
    };
    for (const unit of units) {
      if (unit.isUncategorized) {
        uncategorizedUnits.push(unit);
        continue;
      }
      const segs = resolveFolderSegments(unit.rawName, settings);
      if (segs.length === 0) {
        uncategorizedUnits.push(unit);
        continue;
      }
      const leafNode = ensureNode(segs, segs.length - 1, unit.domIndex);
      leafNode.directUnits.push(unit);
    }
    for (const vf of settings.virtualFolders) {
      const segs = splitSlashOrActivePath(vf, settings);
      if (segs.length === 0)
        continue;
      const leaf = ensureNode(segs, segs.length - 1, 90000);
      leaf.hasVirtualFolderDefinition = true;
      if (leaf.directUnits.length === 0 && leaf.children.size === 0) {
        leaf.isPureVirtualPlaceholder = true;
      }
    }
    const computeAggregates = (node) => {
      let scriptsTotal = 0;
      let folderGroups = 0;
      const visibleRawSet = new Set;
      const allRawSet = new Set;
      for (const u of node.directUnits) {
        scriptsTotal += u.count;
        folderGroups += 1;
        visibleRawSet.add(u.rawName);
        allRawSet.add(u.rawName);
      }
      for (const child of node.children.values()) {
        computeAggregates(child);
        scriptsTotal += child.subtreeScriptCount;
        folderGroups += child.subtreeFolderCount;
        for (const rf of child.visibleRawFolders)
          visibleRawSet.add(rf);
        for (const rf of child.subtreeRawFolders)
          allRawSet.add(rf);
      }
      for (const rawFolder of knownFolders.keys()) {
        if (allRawSet.has(rawFolder))
          continue;
        const segs = resolveFolderSegments(rawFolder, settings);
        if (segmentsStartWith(segs, node.segments)) {
          allRawSet.add(rawFolder);
        }
      }
      node.subtreeScriptCount = scriptsTotal;
      node.subtreeFolderCount = folderGroups;
      node.visibleRawFolders = visibleRawSet;
      node.subtreeRawFolders = allRawSet;
    };
    for (const root of roots.values()) {
      computeAggregates(root);
    }
    return { roots, uncategorizedUnits };
  }
  function sortTreeMap(map) {
    const arr = Array.from(map.values());
    if (settings.sortTreeAlphabetically) {
      arr.sort((a, b) => naturalCollator.compare(a.name, b.name));
    } else {
      arr.sort((a, b) => a.orderHint - b.orderHint);
    }
    return arr;
  }
  function applyLeafLabel(unit, leafText, shouldTrim) {
    const titleEl = unit.titleEl;
    if (!titleEl || titleEl === unit.unitRootEl)
      return;
    if (!shouldTrim || leafText === unit.rawName) {
      titleEl.removeAttribute("data-rnf-leaf");
      titleEl.style.removeProperty("--rnf-label-size");
      delete titleEl.dataset.rnfOrigSize;
      return;
    }
    let origSize = titleEl.dataset.rnfOrigSize;
    if (!origSize) {
      titleEl.removeAttribute("data-rnf-leaf");
      const computed = window.getComputedStyle(titleEl).fontSize;
      origSize = computed && computed !== "0px" ? computed : "13px";
      titleEl.dataset.rnfOrigSize = origSize;
    }
    titleEl.style.setProperty("--rnf-label-size", origSize);
    titleEl.setAttribute("data-rnf-leaf", leafText);
  }
  function applyTreeNow() {
    if (isApplyingDom)
      return;
    isApplyingDom = true;
    try {
      const panelRoot = locateRegexPanel();
      if (!panelRoot) {
        currentPanelRoot = null;
        return;
      }
      currentPanelRoot = panelRoot;
      bindSearchWatcher(panelRoot);
      const { listContainer, units, abortedForRename } = findNativeFolderUnits(panelRoot);
      if (abortedForRename) {
        return;
      }
      if (currentListContainer && currentListContainer !== listContainer) {
        restoreFlatContainer(currentListContainer);
      }
      currentListContainer = listContainer;
      ensureToolbar(panelRoot, listContainer);
      const summaryBadge = toolbarEl?.querySelector(".rnf-tree-summary") ?? null;
      if (!listContainer || !settings.enabled || units.length === 0 && settings.virtualFolders.length === 0) {
        currentTreeVirtualKeys = new Set;
        restoreFlatContainer(listContainer);
        if (summaryBadge)
          summaryBadge.style.display = "none";
        return;
      }
      const firstUnitEl = units[0]?.unitRootEl;
      if (firstUnitEl && window.getComputedStyle(firstUnitEl).position === "absolute") {
        currentTreeVirtualKeys = new Set;
        restoreFlatContainer(listContainer);
        return;
      }
      listContainer.classList.add("rnf-tree-container");
      if (toolbarEl && toolbarEl.parentElement === listContainer) {
        toolbarEl.style.order = "50";
      }
      const searchActive = Boolean(activeSearchInput && activeSearchInput.value.trim().length > 0);
      const { roots, uncategorizedUnits } = buildFolderTree(units);
      const usedVirtualKeys = new Set;
      const managedNativeElements = new Set;
      let orderCursor = 100;
      let rootTreeCount = 0;
      const decorateUnit = (unit, depth, leafName, hiddenByAncestor) => {
        const baseOrder = orderCursor;
        orderCursor += 10 + unit.followingEls.length;
        const targets = [unit.unitRootEl, ...unit.followingEls];
        targets.forEach((el, idx) => {
          managedNativeElements.add(el);
          el.style.order = String(baseOrder + idx);
          el.style.setProperty("--rnf-indent-step", `${settings.indentPx}px`);
          if (depth > 0) {
            el.setAttribute("data-rnf-nested", "true");
            el.style.setProperty("--rnf-depth", String(depth));
            if (settings.showGuideLines)
              el.setAttribute("data-rnf-guided", "true");
            else
              el.removeAttribute("data-rnf-guided");
          } else {
            el.removeAttribute("data-rnf-nested");
            el.removeAttribute("data-rnf-guided");
            el.style.removeProperty("--rnf-depth");
          }
          if (hiddenByAncestor) {
            el.setAttribute("data-rnf-collapsed-ancestor", "true");
          } else {
            el.removeAttribute("data-rnf-collapsed-ancestor");
          }
        });
        applyLeafLabel(unit, leafName, depth > 0 && settings.trimLeafPrefix);
      };
      const walkNode = (node, ancestorCollapsed) => {
        const needsVirtualHeader = node.children.size > 0 || node.isPureVirtualPlaceholder;
        if (!needsVirtualHeader) {
          for (const unit of node.directUnits) {
            decorateUnit(unit, node.depth, node.name, ancestorCollapsed);
          }
          return;
        }
        if (node.depth === 0)
          rootTreeCount++;
        usedVirtualKeys.add(node.pathKey);
        const expanded = isNodeExpanded(node.pathKey, searchActive);
        const vRow = getOrCreateVirtualRow(node);
        vRow.style.order = String(orderCursor);
        orderCursor += 10;
        vRow.style.setProperty("--rnf-depth", String(node.depth));
        vRow.style.setProperty("--rnf-indent-step", `${settings.indentPx}px`);
        vRow.setAttribute("data-rnf-expanded", String(expanded));
        vRow.setAttribute("aria-expanded", String(expanded));
        if (node.depth > 0 && settings.showGuideLines) {
          vRow.setAttribute("data-rnf-guided", "true");
        } else {
          vRow.removeAttribute("data-rnf-guided");
        }
        if (ancestorCollapsed) {
          vRow.setAttribute("data-rnf-collapsed-ancestor", "true");
        } else {
          vRow.removeAttribute("data-rnf-collapsed-ancestor");
        }
        const titleSpan = vRow.querySelector(".rnf-virtual-title");
        if (titleSpan)
          titleSpan.textContent = node.name;
        const badgeSpan = vRow.querySelector(".rnf-sub-count");
        if (badgeSpan) {
          if (settings.showSubtreeCounts) {
            badgeSpan.style.display = "";
            const subFolders = node.children.size;
            badgeSpan.textContent = subFolders > 0 ? `${subFolders} sub · ${node.subtreeScriptCount}` : `${node.subtreeScriptCount}`;
          } else {
            badgeSpan.style.display = "none";
          }
        }
        if (vRow.parentElement !== listContainer) {
          listContainer.appendChild(vRow);
        }
        const childrenHidden = ancestorCollapsed || !expanded;
        for (const directUnit of node.directUnits) {
          decorateUnit(directUnit, node.depth + 1, `${node.name} (direct)`, childrenHidden);
        }
        for (const child of sortTreeMap(node.children)) {
          walkNode(child, childrenHidden);
        }
      };
      for (const rootNode of sortTreeMap(roots)) {
        walkNode(rootNode, false);
      }
      currentTreeVirtualKeys = new Set(usedVirtualKeys);
      for (const unc of uncategorizedUnits) {
        decorateUnit(unc, 0, unc.rawName, false);
      }
      const firstFolderDomIdx = units.length > 0 ? Math.min(...units.map((u) => u.domIndex)) : 40;
      const directChildren = Array.from(listContainer.children);
      directChildren.forEach((child, idx) => {
        if (child.getAttribute("data-rnf-own") === "virtual") {
          const key = child.getAttribute("data-rnf-virtual") || "";
          if (!usedVirtualKeys.has(key)) {
            child.remove();
            virtualRowCache.delete(key);
          }
          return;
        }
        if (child.hasAttribute("data-rnf-own"))
          return;
        if (managedNativeElements.has(child))
          return;
        restoreElementDecoration(child);
        child.style.order = idx < firstFolderDomIdx ? String(Math.min(49, idx + 1)) : String(900000 + idx);
      });
      if (summaryBadge) {
        if (rootTreeCount > 0) {
          summaryBadge.style.display = "";
          summaryBadge.textContent = String(rootTreeCount);
          summaryBadge.title = `${rootTreeCount} nested folder tree${rootTreeCount === 1 ? "" : "s"}`;
        } else {
          summaryBadge.style.display = "none";
        }
      }
    } finally {
      isApplyingDom = false;
    }
  }
  function scheduleApply() {
    if (rafHandle !== null)
      return;
    rafHandle = window.requestAnimationFrame(() => {
      rafHandle = null;
      applyTreeNow();
    });
  }
  const observer = new MutationObserver((mutations) => {
    if (isApplyingDom)
      return;
    let relevant = false;
    for (const m of mutations) {
      const targetEl = m.target instanceof HTMLElement ? m.target : m.target.parentElement;
      if (targetEl && targetEl.closest("[data-rnf-own]"))
        continue;
      if (m.type === "childList") {
        const nonOwnChanged = Array.from(m.addedNodes).some((n) => !(n instanceof HTMLElement && n.hasAttribute("data-rnf-own"))) || Array.from(m.removedNodes).some((n) => !(n instanceof HTMLElement && n.hasAttribute("data-rnf-own")));
        if (nonOwnChanged) {
          relevant = true;
          break;
        }
      } else if (m.type === "characterData" || m.type === "attributes") {
        relevant = true;
        break;
      }
    }
    if (!relevant)
      return;
    if (drawerState.open && (!drawerState.tabId || isRegexTabId(drawerState.tabId))) {
      scheduleApply();
      return;
    }
    if (currentPanelRoot && currentPanelRoot.isConnected) {
      scheduleApply();
    } else if (locateRegexPanel()) {
      scheduleApply();
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-expanded", "data-state", "data-expanded", "open", "hidden"]
  });
  const unsubDrawer = ctx.ui.events?.onDrawerChange?.((nextState) => {
    drawerState = nextState;
    if (nextState.open && (!nextState.tabId || isRegexTabId(nextState.tabId))) {
      scheduleApply();
    }
  }) ?? (() => {});
  const unsubBackend = ctx.onBackendMessage((payload) => {
    if (!payload || typeof payload !== "object")
      return;
    if (payload.type === "state_snapshot") {
      const isFirst = !initialSnapshotReceived;
      initialSnapshotReceived = true;
      settings = sanitizeSettings(payload.settings);
      saveCachedSettings(settings);
      permissions = payload.permissions;
      if (payload.regexTab)
        regexTabInfo = payload.regexTab;
      scripts = Array.isArray(payload.scripts) ? payload.scripts : [];
      rebuildKnownFolders();
      syncExpandedFromBackendSettings(isFirst);
      scheduleApply();
      return;
    }
    if (payload.type === "settings_updated") {
      settings = sanitizeSettings(payload.settings);
      saveCachedSettings(settings);
      syncExpandedFromBackendSettings(false);
      scheduleApply();
      return;
    }
    if (payload.type === "command_action") {
      if (payload.action === "toggle_nesting") {
        persistSettingsPatch({ enabled: !settings.enabled });
      } else if (payload.action === "open_organizer") {
        openOrganizerModal();
      } else if (payload.action === "open_settings") {
        openSettingsModal();
      }
    }
  });
  sendBackend({ type: "init" });
  scheduleApply();
  return () => {
    if (rafHandle !== null) {
      window.cancelAnimationFrame(rafHandle);
      rafHandle = null;
    }
    if (expandPersistTimer) {
      clearTimeout(expandPersistTimer);
      expandPersistTimer = null;
    }
    if (activeSearchCleanup) {
      activeSearchCleanup();
      activeSearchCleanup = null;
    }
    if (activePromptModal) {
      try {
        activePromptModal.dismiss();
      } catch {}
      activePromptModal = null;
    }
    if (activePrimaryModal) {
      try {
        activePrimaryModal.handle.dismiss();
      } catch {}
      activePrimaryModal = null;
    }
    observer.disconnect();
    unsubDrawer();
    unsubBackend();
    restoreFlatContainer(currentListContainer);
    if (toolbarEl) {
      toolbarEl.remove();
      toolbarEl = null;
    }
    removeStyle();
    ctx.dom.cleanup();
  };
}
export {
  setup
};
