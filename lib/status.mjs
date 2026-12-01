/**
 * Pure status tracking for DeepSeek Harness sessions and mapping to the
 * Tiny Engineer animation vocabulary.
 *
 * No I/O here: feed events from a session log into a SessionTracker, then call
 * evaluateSessions() to get the one status the robot should display.
 */

/** Tiny Engineer animation names (docs/api.md). */
export const ANIMS = Object.freeze([
  "none", "typing", "reading", "thinking", "talking", "waiting",
  "ring", "welcome", "attention", "error", "abort", "dead", "wakeup", "sleep",
]);

/** Continuous animations: re-POSTing the same name refreshes the 5 min timeout. */
export const CONTINUOUS_ANIMS = new Set([
  "typing", "reading", "thinking", "talking", "waiting",
]);

const READING_TOOLS = new Set([
  "read", "grep", "glob", "web_search", "web_fetch", "skill",
  "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource",
]);

const TYPING_TOOLS = new Set([
  "write", "edit", "pwsh", "run_code", "bash",
  "job_list", "job_output", "job_kill",
]);

const TOOL_HOLD_MS = 600;
const PROMPT_ACK_MS = 1200;

export const DEFAULT_CONFIG = Object.freeze({
  /** A session older than this stops influencing the robot. */
  sessionActiveMs: 5 * 60_000,
  /** A turn with no events for this long is treated as stale (DSH crash). */
  staleTurnMs: 30 * 60_000,
  /** How long a failed tool result keeps the error face. */
  errorHoldMs: 3500,
  /** How long the completion bell pose is kept after a turn ends. */
  ringHoldMs: 5000,
  /** Idle this long -> sleep (OLED off, servos limp). */
  sleepAfterMs: 10 * 60_000,
  /** A pending approval/question older than this is ignored. */
  stalePendingMs: 30 * 60_000,
});

/**
 * Map a tool name to a Tiny Engineer pose.
 * @param {string} tool
 * @returns {'reading'|'typing'|'thinking'|'attention'}
 */
export function animForTool(tool) {
  const name = String(tool || "").toLowerCase();
  if (!name) return "thinking";
  if (name === "ask_user_question") return "attention";
  if (READING_TOOLS.has(name)) return "reading";
  if (TYPING_TOOLS.has(name)) return "typing";
  // Maker / MCP tools are usually quick inspections or actions.
  if (name.startsWith("mcp__taptap-maker__get_") || name.startsWith("mcp__taptap-maker__list_")) return "reading";
  if (name.startsWith("mcp__")) return "typing";
  return "thinking";
}

/** True when a user message is a real human prompt, not injected context. */
function isHumanPrompt(data) {
  const kind = data?.source?.kind;
  if (kind === undefined) return data?.role === "user";
  return kind === "user";
}

/** Extract a short human-readable text from a user message. */
function promptText(data) {
  const content = data?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/**
 * Per-session fold of the DSH event log.
 */
export class SessionTracker {
  /**
   * @param {{id: string, path?: string, title?: string, cwd?: string}} meta
   */
  constructor(meta) {
    this.id = meta.id;
    this.path = meta.path || "";
    this.title = meta.title || "";
    this.cwd = meta.cwd || "";
    this.createdAt = 0;

    this.lastSeq = -1;
    this.firstEventAt = 0;
    this.lastEventAt = 0;
    this.lastEvent = "";

    /** @type {number|null} */
    this.openTurn = null;
    this.turnStartedAt = 0;
    /** @type {{turn:number, reason:string, at:number}|null} */
    this.lastTurnEnd = null;

    /** @type {Map<string, {name:string, anim:string, at:number}>} */
    this.pendingCalls = new Map();
    /** @type {Map<string, number>} */
    this.pendingApprovals = new Map();
    /** @type {{callId:string, at:number}|null} */
    this.pendingQuestion = null;

    this.lastTool = "";
    this.lastToolAnim = "";
    this.lastToolAt = 0;
    this.lastToolEndAt = 0;
    this.lastErrorAt = 0;

    this.lastHumanAt = 0;
    this.lastPrompt = "";
    this.promptAckUntil = 0;
    this.phaseHint = "";
    this.events = 0;
  }

  /** True once at least one event (or a header) has been seen. */
  hasData() {
    return this.events > 0 || this.createdAt > 0;
  }

  /** Timestamp used for idle decisions. */
  activityAt() {
    return Math.max(this.lastEventAt, this.lastTurnEnd?.at || 0);
  }

  /** Whether this session currently has an open, non-stale turn. */
  isBusy(now, cfg = DEFAULT_CONFIG) {
    if (this.openTurn === null) return false;
    return now - this.lastEventAt <= cfg.staleTurnMs;
  }

  /** Whether a human decision is pending. */
  hasPending(now, cfg = DEFAULT_CONFIG) {
    for (const at of this.pendingApprovals.values()) {
      if (now - at <= cfg.stalePendingMs) return true;
    }
    if (this.pendingQuestion && now - this.pendingQuestion.at <= cfg.stalePendingMs) return true;
    return false;
  }

  /** Animation for the current busy moment. */
  busyAnim(now) {
    if (this.pendingQuestion) return "attention";
    if (this.pendingCalls.size > 0) {
      let latest = null;
      for (const call of this.pendingCalls.values()) {
        if (!latest || call.at >= latest.at) latest = call;
      }
      if (latest) return latest.anim;
    }
    if (this.lastToolEndAt && now - this.lastToolEndAt < TOOL_HOLD_MS) {
      // A just-answered question must not leave the robot in "attention".
      return this.lastToolAnim && this.lastToolAnim !== "attention" ? this.lastToolAnim : "thinking";
    }
    if (this.promptAckUntil && now < this.promptAckUntil) return "reading";
    return "thinking";
  }

  /**
   * Apply one session event (the durable JSONL envelope).
   * @param {{type:string, seq?:number, time?:number, data?:any}} ev
   */
  apply(ev) {
    if (!ev || typeof ev.type !== "string") return;
    const at = Number.isFinite(ev.time) ? ev.time : Date.now();
    this.events++;
    this.lastEvent = ev.type;
    this.lastEventAt = Math.max(this.lastEventAt, at);
    if (this.firstEventAt === 0) this.firstEventAt = at;
    if (Number.isFinite(ev.seq)) this.lastSeq = Math.max(this.lastSeq, ev.seq);

    const data = ev.data || {};
    switch (ev.type) {
      case "session":
        this.createdAt = Number(data.createdAt) || at;
        this.cwd = data.cwd || this.cwd;
        break;
      case "session/title":
        if (typeof data.title === "string" && data.title) this.title = data.title;
        break;
      case "turn/start":
        this.openTurn = Number(data.turn) || 0;
        this.turnStartedAt = at;
        this.pendingCalls.clear();
        this.lastTool = "";
        this.lastToolAnim = "";
        this.phaseHint = "thinking";
        break;
      case "turn/end": {
        const reason = data?.reason?.kind || "unknown";
        this.openTurn = null;
        this.lastTurnEnd = { turn: Number(data.turn) || 0, reason, at };
        this.pendingCalls.clear();
        this.pendingQuestion = null;
        this.pendingApprovals.clear();
        this.lastTool = "";
        this.lastToolAnim = "";
        this.phaseHint = "";
        if (reason === "error") this.lastErrorAt = at;
        break;
      }
      case "user/message":
        if (isHumanPrompt(data)) {
          this.lastHumanAt = at;
          this.lastPrompt = promptText(data);
          this.promptAckUntil = at + PROMPT_ACK_MS;
          this.phaseHint = "reading";
        }
        break;
      case "step/start":
        if (this.openTurn !== null) this.phaseHint = "thinking";
        break;
      case "compaction/start":
        this.phaseHint = "thinking";
        break;
      case "tool/call": {
        const callId = String(data.callId || "");
        const name = String(data.name || "");
        const anim = animForTool(name);
        if (callId) this.pendingCalls.set(callId, { name, anim, at });
        this.lastTool = name;
        this.lastToolAnim = anim;
        this.lastToolAt = at;
        if (name === "ask_user_question" && callId) {
          this.pendingQuestion = { callId, at };
        }
        break;
      }
      case "tool/result": {
        const callId = String(data?.message?.toolCallId || data?.toolCallId || "");
        if (callId) this.pendingCalls.delete(callId);
        if (this.pendingQuestion && this.pendingQuestion.callId === callId) {
          this.pendingQuestion = null;
        }
        this.lastToolEndAt = at;
        if (data?.message?.isError) this.lastErrorAt = at;
        break;
      }
      case "approval/asked": {
        const id = String(data.id || "");
        if (id) this.pendingApprovals.set(id, at);
        break;
      }
      case "approval/decided": {
        const id = String(data.id || "");
        if (id) this.pendingApprovals.delete(id);
        break;
      }
      default:
        break;
    }
  }

  /** Snapshot for /status and logging. */
  summary(now, cfg = DEFAULT_CONFIG) {
    let state = "idle";
    let anim = "waiting";
    let detail = "";

    if (this.hasPending(now, cfg)) {
      state = "attention";
      anim = "attention";
      detail = this.pendingQuestion ? "question" : "approval";
    } else if (this.lastErrorAt && now - this.lastErrorAt < cfg.errorHoldMs) {
      state = "error";
      anim = "error";
      detail = this.lastTool || "error";
    } else if (this.isBusy(now, cfg)) {
      state = "busy";
      anim = this.busyAnim(now);
      detail = this.lastTool;
    } else if (this.lastTurnEnd && now - this.lastTurnEnd.at < cfg.ringHoldMs) {
      state = "done";
      anim = this.lastTurnEnd.reason === "error" ? "error" : "ring";
      detail = this.lastTurnEnd.reason;
    } else {
      const idleFor = now - this.activityAt();
      anim = idleFor > cfg.sleepAfterMs ? "sleep" : "waiting";
      detail = "";
    }

    return {
      id: this.id,
      title: this.title,
      cwd: this.cwd,
      state,
      anim,
      detail,
      turn: this.openTurn,
      lastEvent: this.lastEvent,
      lastEventAt: this.lastEventAt,
      lastHumanAt: this.lastHumanAt,
      prompt: this.lastPrompt,
      pendingCalls: this.pendingCalls.size,
      pendingApprovals: this.pendingApprovals.size,
      idleForMs: Math.max(0, now - this.activityAt()),
    };
  }
}

const PRIORITY = { attention: 4, error: 3, busy: 2, done: 1, idle: 0 };

/**
 * Collapse every tracked session into the single status the robot shows.
 * @param {SessionTracker[]} trackers
 * @param {number} now
 * @param {Partial<typeof DEFAULT_CONFIG>} [config]
 */
export function evaluateSessions(trackers, now = Date.now(), config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const all = trackers.filter((t) => t.hasData());
  if (all.length === 0) {
    return {
      state: "offline",
      anim: "sleep",
      detail: "no DSH session logs yet",
      session: null,
      sessions: [],
    };
  }

  // Prefer sessions touched recently; fall back to everything so a long idle
  // still shows "waiting/sleep" instead of "offline".
  const active = all.filter((t) => now - t.lastEventAt <= cfg.sessionActiveMs);
  const pool = active.length > 0 ? active : all;
  const summaries = pool
    .map((t) => t.summary(now, cfg))
    .sort((a, b) => PRIORITY[b.state] - PRIORITY[a.state] || b.lastEventAt - a.lastEventAt);

  const top = summaries[0];
  return {
    state: top.state,
    anim: top.anim,
    detail: top.detail,
    session: {
      id: top.id,
      title: top.title,
      cwd: top.cwd,
      turn: top.turn,
      lastEvent: top.lastEvent,
    },
    sessions: summaries.map((s) => ({
      id: s.id,
      title: s.title,
      state: s.state,
      anim: s.anim,
      detail: s.detail,
      turn: s.turn,
      idleForMs: s.idleForMs,
      lastEventAt: s.lastEventAt,
    })),
    updatedAt: now,
  };
}
