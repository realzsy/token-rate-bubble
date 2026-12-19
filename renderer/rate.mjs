/**
 * Token Rate Bubble — composer indicator.
 *
 * Registers one `composerControl` slot on the right side of the chat input and
 * pins its own host wrapper first in that flex row, so the readout lands
 * immediately to the left of the OpenCode quota bubble (another
 * `composerControl` chip) whenever that plugin is installed — and stays in the
 * same spot when it is not.
 *
 * Where the number comes from: PI-Desktop does not expose live token deltas to
 * plugins, so this module estimates the generation speed from what the chat
 * transcript already renders. While a turn is generating, the answer text is
 * written into `.message-bubble.assistant-turn-fragment.streaming` (and
 * streamed thinking, when expanded, into `.thinking-prose`). Every
 * `SAMPLE_MS` we measure how many estimated tokens appeared in those nodes and
 * keep a short sliding window of that growth. The estimate uses the same
 * heuristic as PI-Desktop's own "generation speed" readout — about one token
 * per CJK character and about four characters per token otherwise — over
 * `WINDOW_MS`, smoothed with an EMA.
 *
 * Behaviour:
 *  - The chip is always present once the plugin loads, so the readout is
 *    discoverable before any model output: it shows "— tok/s" in the dimmed
 *    idle style until the first rate is measured.
 *  - While text is arriving the chip is "live": accent dot with a soft pulse,
 *    primary text colour, number refreshed several times per second.
 *  - When growth pauses (thinking, tool calls) or the turn ends, the last
 *    measured speed stays on screen in a dimmed state instead of jumping to 0.
 *
 * Scope: PI-Desktop keeps background conversations mounted as `.session-pane`
 * elements inside the same document; only the active one carries
 * `data-visible="true"`. Sampling is restricted to that active pane and every
 * session owns its own tracker, so a hidden session that keeps streaming never
 * leaks into the visible readout, and switching conversations swaps to that
 * conversation's own last reading instead of carrying one shared number around.
 * Pure local: no permissions beyond `renderer.extension`, no network, no main
 * process calls, no file or transcript reads. React comes from the host
 * (`__PI_RENDERER_HOST__.react`, importmap as the fallback).
 */

/** Sampling cadence for the transcript observer. */
const SAMPLE_MS = 200;
/** Sliding window over which growth is averaged. */
const WINDOW_MS = 1500;
/** Minimum growing time covered by the window before a rate is published. */
const MIN_SPAN_MS = 600;
/** EMA weight for each new window measurement. */
const SMOOTHING = 0.4;

/** CJK ideographs, kana, hangul and full-width forms: ~1 token per character. */
const CJK_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/g;
/** Characters outside CJK that make up one token. */
const CHARS_PER_TOKEN = 4;

/** Assistant answer bubbles that are still streaming. */
const FRAGMENT_SELECTOR = ".message-bubble.assistant-turn-fragment.streaming";
/** Streamed thinking (only present in the DOM while its disclosure is open). */
const THINKING_SELECTOR = ".message-row.assistant-turn.streaming .thinking-prose";
/** The turn row that is generating right now. */
const ACTIVE_TURN_SELECTOR = ".message-row.assistant-turn.streaming";
/** One mounted conversation pane; several can live in the same document. */
const SESSION_PANE_SELECTOR = ".session-pane";
/** The pane of the conversation currently shown in the window. */
const ACTIVE_PANE_SELECTOR = '.session-pane[data-visible="true"]';

const STRINGS = {
  en: {
    unit: "tok/s",
    ariaPending: "Generation speed will be shown here once the model starts writing",
    ariaLive: "Generating at about {{rate}} tokens per second",
    ariaIdle: "Last generation speed was about {{rate}} tokens per second",
    tipPending:
      "Generation speed. It will update live while the model is writing (estimated from the answer text as it appears).",
    tipLive:
      "Live generation speed: about {{rate}} tokens per second. Estimated from the answer text as it appears (about 1 token per CJK character, about 4 characters per token otherwise), over a 1.5 s window.",
    tipIdle:
      "Last generation speed: about {{rate}} tokens per second. It updates live while the model is writing.",
  },
  "zh-CN": {
    unit: "tok/s",
    ariaPending: "模型开始输出后会在此显示生成速度",
    ariaLive: "正在生成，约每秒 {{rate}} 个 token",
    ariaIdle: "上次生成速度约每秒 {{rate}} 个 token",
    tipPending: "生成速度。模型输出时会按答案文字的出现速度实时估算并显示。",
    tipLive:
      "实时生成速度：约每秒 {{rate}} 个 token。按输出文本的出现速度估算（中文约 1 字 1 token，其他约 4 字符 1 token），取最近 1.5 秒窗口。",
    tipIdle: "上次生成速度：约每秒 {{rate}} 个 token。模型再次输出时会实时更新。",
  },
};

const STYLE = `
.pi-token-rate{
  align-items:center;
  color:var(--ds-text-secondary,#9da5b4);
  display:inline-flex;
  font-size:12px;
  font-variant-numeric:tabular-nums;
  gap:5px;
  line-height:1;
  padding:4px 6px;
  white-space:nowrap;
}
.pi-token-rate[data-live="true"]{color:var(--ds-text-primary,#fff)}
.pi-token-rate[data-pending="true"]{opacity:.8}
.pi-token-rate-dot{
  background:currentColor;
  border-radius:999px;
  flex:0 0 auto;
  height:7px;
  opacity:.45;
  width:7px;
}
.pi-token-rate[data-live="true"] .pi-token-rate-dot{
  animation:pi-token-rate-pulse 1.1s ease-in-out infinite;
  background:#7fd88f;
  opacity:1;
}
.pi-token-rate-value{font-weight:600}
.pi-token-rate[data-live="false"] .pi-token-rate-value{font-weight:500}
.pi-token-rate[data-pending="true"] .pi-token-rate-dot{opacity:.3}
.pi-token-rate-unit{opacity:.7}
@keyframes pi-token-rate-pulse{
  0%,100%{opacity:1;transform:scale(1)}
  50%{opacity:.35;transform:scale(.8)}
}
@media (prefers-reduced-motion: reduce){
  .pi-token-rate[data-live="true"] .pi-token-rate-dot{animation:none}
}
`;

/* -------------------------------------------------------------- pure helpers */

/**
 * Estimate the token count of rendered text, matching PI-Desktop's own
 * approach: one token per CJK character, one token per four other characters.
 *
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (!text) return 0;
  const cjk = text.match(CJK_RE)?.length ?? 0;
  const rest = Math.max(0, text.length - cjk);
  return cjk + Math.ceil(rest / CHARS_PER_TOKEN);
}

/**
 * Format a rate for display: whole numbers from 10 up, one decimal below.
 *
 * @param {number} rate
 * @returns {string}
 */
export function formatRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  const rounded = rate >= 10 ? Math.round(rate) : Math.round(rate * 10) / 10;
  return String(rounded);
}

/**
 * Turn a stream of per-sample token readings into a smoothed tokens/second
 * figure. Kept free of DOM access so it can be unit-tested in plain Node.
 *
 * @param {{ windowMs?: number, minSpanMs?: number, smoothing?: number, fallbackDt?: number }} [options]
 */
export function createSpeedTracker(options = {}) {
  const windowMs = options.windowMs ?? WINDOW_MS;
  const minSpanMs = options.minSpanMs ?? MIN_SPAN_MS;
  const smoothing = options.smoothing ?? SMOOTHING;
  const fallbackDt = options.fallbackDt ?? SAMPLE_MS;

  /** key → highest token count seen for that source during this turn. */
  let seen = new Map();
  /** { at, growth, dt } — growth produced during the interval ending at `at`. */
  let samples = [];
  let lastAt = 0;
  /** Has this stream produced its baseline sample yet? */
  let active = false;
  let rate = 0;
  let live = false;
  let hasReading = false;

  const resetStream = () => {
    seen = new Map();
    samples = [];
    lastAt = 0;
    active = false;
  };

  return {
    /**
     * Feed one sample.
     *
     * @param {{ key: any, tokens: number }[]} entries currently rendered token counts
     * @param {boolean} streaming is a turn generating right now?
     * @param {number} now monotonic timestamp (ms)
     */
    sample(entries, streaming, now) {
      if (!streaming) {
        if (active || samples.length > 0 || seen.size > 0) resetStream();
        live = false;
        return;
      }

      const baseline = !active;
      active = true;
      const next = new Map();
      let growth = 0;
      for (const entry of entries ?? []) {
        if (!entry || entry.key == null) continue;
        const tokens = Number.isFinite(entry.tokens) ? Math.max(0, entry.tokens) : 0;
        const before = seen.get(entry.key) ?? 0;
        if (tokens > before) growth += tokens - before;
        // Keep the high-water mark: a node that temporarily unmounts (virtualised
        // transcript, collapsed thinking) must not count its text again on return.
        next.set(entry.key, Math.max(before, tokens));
      }
      seen = next;

      const dt = baseline ? fallbackDt : Math.max(0, now - lastAt);
      lastAt = now;
      // The first sample of a stream only establishes a baseline: text that was
      // already on screen (plugin loaded mid-answer, turn restored) is not speed.
      samples.push({ at: now, growth: baseline ? 0 : growth, dt });
      while (samples.length > 0 && now - samples[0].at > windowMs) samples.shift();

      // Only intervals that actually produced text count towards the speed:
      // idle time (collapsed thinking, tool calls, a finished turn) must not
      // dilute the reading while it slides through the window.
      let gained = 0;
      let span = 0;
      for (const s of samples) {
        if (s.growth <= 0) continue;
        gained += s.growth;
        span += s.dt;
      }
      if (gained <= 0 || span <= 0) {
        // Nothing new anywhere in the window: pause, keep the last good number.
        live = false;
        return;
      }
      if (span < minSpanMs) {
        // Text is flowing, but not enough growing time is covered yet for a
        // trustworthy number: pulse now, let the rate settle within a beat.
        live = hasReading;
        return;
      }
      const instant = gained / (span / 1000);
      rate = hasReading ? rate + smoothing * (instant - rate) : instant;
      hasReading = true;
      live = true;
    },

    /** @returns {{ rate: number, live: boolean, hasReading: boolean }} */
    snapshot() {
      return { rate: hasReading ? rate : 0, live: live && hasReading, hasReading };
    },
  };
}

/* ------------------------------------------------------------- DOM observers */

function resolveStrings() {
  const raw = String(
    (typeof document !== "undefined" && document.documentElement?.lang) ||
      navigator?.language ||
      "en",
  )
    .replaceAll("_", "-")
    .toLowerCase();
  if (
    raw.startsWith("zh-tw") ||
    raw.startsWith("zh-hk") ||
    raw.startsWith("zh-hant") ||
    raw.startsWith("zh-mo")
  ) {
    return STRINGS.en;
  }
  return raw.startsWith("zh") ? STRINGS["zh-CN"] : STRINGS.en;
}

function fill(template, vars) {
  return String(template ?? "").replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars?.[name] ?? ""));
}

/**
 * Locate the conversation pane currently shown in this window.
 *
 * PI-Desktop mounts every open conversation as its own `.session-pane` and
 * marks only the active one with `data-visible="true"` (the others are
 * `aria-hidden` + `inert`). Older builds without panes fall back to the whole
 * document, which is what a single-transcript window looked like.
 *
 * @returns {{ node: any, key: string } | null}
 */
function findActiveSession(doc) {
  if (!doc?.querySelectorAll) return null;
  const panes = doc.querySelectorAll(SESSION_PANE_SELECTOR);
  if (panes.length === 0) return { node: doc, key: "" };
  let active = doc.querySelector(ACTIVE_PANE_SELECTOR);
  if (!active) {
    for (const pane of panes) {
      if (pane.getAttribute?.("aria-hidden") !== "true" && !pane.hasAttribute?.("inert")) {
        active = pane;
        break;
      }
    }
  }
  if (!active) return null;
  return { node: active, key: active.getAttribute("data-session-pane") ?? "" };
}

/** Is an assistant turn generating right now inside this scope? */
function isGenerating(scope) {
  if (!scope?.querySelector) return false;
  return scope.querySelector(ACTIVE_TURN_SELECTOR) !== null || scope.querySelector(FRAGMENT_SELECTOR) !== null;
}

/**
 * Token counts of everything the model is writing into the transcript of the
 * given scope (the active conversation pane).
 *
 * Streaming fragments are the normal source. As a safety net we also read
 * every assistant turn fragment inside an active (`.streaming`) turn row: if
 * a host build lags on putting `.streaming` on the bubble itself, the text
 * still grows there and the high-water map in the tracker keeps completed
 * fragments from being counted twice.
 */
function collectSources(scope) {
  const sources = [];
  const bubbles = scope.querySelectorAll(
    `${FRAGMENT_SELECTOR}, ${ACTIVE_TURN_SELECTOR} .message-bubble.assistant-turn-fragment`,
  );
  for (const bubble of bubbles) {
    const body = bubble.querySelector(".prose-chat") ?? bubble;
    sources.push({
      key: bubble.getAttribute("data-message-id") || bubble,
      tokens: estimateTokens(body.textContent ?? ""),
    });
  }
  // Thinking is only in the DOM while its disclosure is open; when it is
  // collapsed the model looks stalled, which is what the idle state shows.
  for (const prose of scope.querySelectorAll(THINKING_SELECTOR)) {
    sources.push({ key: prose, tokens: estimateTokens(prose.textContent ?? "") });
  }
  return sources;
}

/** Our own `composerControl` slot wrapper, created by the host. */
function findWrapper(pluginId) {
  if (!pluginId || typeof document === "undefined") return null;
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(pluginId)
      : pluginId.replace(/["\\]/g, "\\$&");
  return document.querySelector(
    `.pi-plugin-slot[data-pi-plugin="${escaped}"][data-pi-slot="composerControl"]`,
  );
}

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/* ---------------------------------------------------------------- entry point */

export async function onLoad(pi) {
  let react;
  try {
    react = globalThis.__PI_RENDERER_HOST__?.react ?? (await import("react"));
  } catch {
    return () => {};
  }
  const createElement = react?.createElement;
  if (typeof createElement !== "function" || typeof pi?.slots?.register !== "function") {
    return () => {};
  }
  const { useEffect, useState } = react;
  const pluginId = pi?.plugin?.id ?? "";

  if (typeof document !== "undefined") {
    try {
      pi.ui.injectStyle(STYLE);
    } catch {
      // Styling is cosmetic; the chip still renders with host defaults.
    }
  }

  function TokenRateChip() {
    const [view, setView] = useState(() => ({ rate: 0, live: false, hasReading: false }));

    // Layout: make our slot wrapper the first flex item of `.composer-right`,
    // so the chip sits directly left of the OpenCode quota bubble regardless of
    // which of the two plugins registered first.
    useEffect(() => {
      const wrapper = findWrapper(pluginId);
      if (!wrapper) return;
      wrapper.style.order = "-1";
      // The chip is always visible (placeholder included), so never leave a
      // stale hidden state behind from an earlier load.
      wrapper.style.display = "";
      return () => {
        wrapper.style.removeProperty("order");
      };
    }, []);

    useEffect(() => {
      /** Session key -> its own tracker, so conversations never share a number. */
      const trackers = new Map();
      let activeKey = null;
      let activeTracker = null;
      let published = "";
      const tick = () => {
        if (typeof document === "undefined") return;
        const now = nowMs();

        // A hidden window throttles timers: pause the current conversation's
        // stream, but keep its tracker so the last reading survives.
        if (document.hidden) {
          if (!activeTracker) return;
          activeTracker.sample([], false, now);
        } else {
          const active = findActiveSession(document);
          const sessionKey = active ? active.key : "";
          if (sessionKey !== activeKey) {
            // Switching conversations: stop the one we leave (it keeps its last
            // reading) and publish the new one's own snapshot instead.
            if (activeTracker) activeTracker.sample([], false, now);
            activeKey = sessionKey;
            activeTracker = trackers.get(sessionKey) ?? null;
            if (!activeTracker) {
              activeTracker = createSpeedTracker();
              trackers.set(sessionKey, activeTracker);
            }
            published = "";
          }
          // Only the visible pane of the active conversation is sampled: hidden
          // panes may still be streaming in the background.
          const streaming = !!active && isGenerating(active.node);
          activeTracker.sample(streaming ? collectSources(active.node) : [], streaming, now);
        }

        const snap = activeTracker.snapshot();
        const key = `${activeKey ?? ""}|${snap.hasReading ? 1 : 0}|${snap.live ? 1 : 0}|${formatRate(snap.rate)}`;
        if (key === published) return;
        published = key;
        setView({ rate: snap.rate, live: snap.live, hasReading: snap.hasReading });
      };
      tick();
      const timer = setInterval(tick, SAMPLE_MS);
      return () => clearInterval(timer);
    }, []);

    const strings = resolveStrings();
    const pending = !view.hasReading;
    const rate = formatRate(view.rate);
    const state = pending ? "pending" : view.live ? "live" : "idle";
    const ariaKey = pending ? "ariaPending" : view.live ? "ariaLive" : "ariaIdle";
    const tipKey = pending ? "tipPending" : view.live ? "tipLive" : "tipIdle";
    return createElement(
      "span",
      {
        className: "pi-token-rate",
        "data-live": view.live ? "true" : "false",
        "data-pending": pending ? "true" : "false",
        "data-state": state,
        role: "img",
        "aria-label": fill(strings[ariaKey], { rate }),
        title: fill(strings[tipKey], { rate }),
      },
      createElement("span", { className: "pi-token-rate-dot", "aria-hidden": "true" }),
      createElement("span", { className: "pi-token-rate-value" }, pending ? "—" : `≈ ${rate}`),
      createElement("span", { className: "pi-token-rate-unit" }, strings.unit),
    );
  }

  try {
    return pi.slots.register({
      slot: "composerControl",
      positions: ["right"],
      component: () => createElement(TokenRateChip),
    });
  } catch {
    return () => {};
  }
}
