/**
 * DSH session-log discovery and incremental reading.
 *
 * DSH appends complete zstd frames to session.v4.jsonl.zstd. Frames are split
 * by their exact RFC 8878 geometry and decompressed whole, keeping a trailing
 * partial frame for the next poll.
 */
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

import { frameLength, findMagic, isSkippable } from "./frames.mjs";

const SESSION_FILE_V4 = "session.v4.jsonl.zstd";
const SESSION_FILE_V0 = "session.jsonl.zstd";

async function readRange(file, start, length) {
  const fd = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await fd.read(buf, done, length - done, start + done);
      if (bytesRead === 0) break;
      done += bytesRead;
    }
    return buf.subarray(0, done);
  } finally {
    await fd.close();
  }
}

/** One tailed session log. */
export class ZstdTail {
  constructor(file, opts) {
    this.file = file;
    this.initialTailBytes = opts.initialTailBytes ?? 2 * 1024 * 1024;
    this.onEvent = opts.onEvent;
    this.onError = opts.onError || (() => {});
    this.logger = opts.logger || console;
    this.offset = 0;
    this.textBuffer = "";
    this.pending = Buffer.alloc(0);
    this.started = false;
    this.lineCount = 0;
    this.parseErrors = 0;
    this.frameErrors = 0;
  }

  /** Decompress and parse every complete frame in the buffer. */
  consume(chunk) {
    const buf = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
    let off = 0;
    while (off + 4 <= buf.length) {
      const at = findMagic(buf, off);
      if (at < 0) { off = buf.length; break; }
      if (at > off) off = at;
      const len = frameLength(buf, off);
      if (len < 0) break;
      if (len === 0) { off += 4; continue; }
      const frame = buf.subarray(off, off + len);
      off += len;
      if (isSkippable(frame.readUInt32LE(0))) continue;
      try {
        this.consumeText(zlib.zstdDecompressSync(frame).toString("utf8"));
      } catch (err) {
        this.frameErrors++;
        if (this.frameErrors <= 3 || this.frameErrors % 100 === 0) this.onError(err);
      }
    }
    this.pending = buf.subarray(off);
    if (this.pending.length > 8 * 1024 * 1024) this.pending = Buffer.alloc(0);
  }

  consumeText(text) {
    this.textBuffer += text;
    let cut;
    while ((cut = this.textBuffer.indexOf("\n")) >= 0) {
      const line = this.textBuffer.slice(0, cut);
      this.textBuffer = this.textBuffer.slice(cut + 1);
      if (!line.trim()) continue;
      this.lineCount++;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        this.parseErrors++;
        continue;
      }
      try {
        this.onEvent(ev);
      } catch (err) {
        this.onError(err);
      }
    }
    if (this.textBuffer.length > 4 * 1024 * 1024) this.textBuffer = "";
  }

  /** Read the existing tail. */
  async start() {
    if (this.started) return;
    this.started = true;
    const st = await fsp.stat(this.file);
    const size = st.size;
    const startAt = size > this.initialTailBytes ? size - this.initialTailBytes : 0;
    let chunk = size > 0 ? await readRange(this.file, startAt, size - startAt) : Buffer.alloc(0);
    if (startAt > 0) {
      const magic = findMagic(chunk, 0);
      chunk = magic >= 0 ? chunk.subarray(magic) : Buffer.alloc(0);
    }
    this.offset = size;
    if (chunk.length > 0) this.consume(chunk);
    return { size };
  }

  /** Feed bytes appended since the last call. */
  async poll() {
    if (!this.started) await this.start();
    const st = await fsp.stat(this.file);
    if (st.size < this.offset) {
      this.logger.warn?.("log truncated, restarting tail: " + this.file);
      this.textBuffer = "";
      this.pending = Buffer.alloc(0);
      this.offset = 0;
      this.started = false;
      this.lineCount = 0;
      await this.start();
      return true;
    }
    if (st.size === this.offset) return false;
    const length = st.size - this.offset;
    const chunk = await readRange(this.file, this.offset, length);
    this.offset += chunk.length;
    if (chunk.length > 0) this.consume(chunk);
    return chunk.length > 0;
  }

  close() {
    this.pending = Buffer.alloc(0);
  }
}

/** Discover and tail every recent DSH session log under the sessions root. */
export class SessionStore {
  constructor(opts) {
    this.root = opts.root;
    this.initialTailBytes = opts.initialTailBytes ?? 2 * 1024 * 1024;
    this.scanMs = opts.scanMs ?? 2000;
    this.activeWindowMs = opts.activeWindowMs ?? 30 * 60 * 1000;
    this.logger = opts.logger || console;
    this.trackerFactory = opts.trackerFactory;
    this.onEvent = opts.onEvent;
    this.files = new Map();
    this.lastScan = 0;
    this.stats = { scans: 0, filesSeen: 0, errors: 0 };
  }

  log(level, msg, extra) {
    const fn = this.logger[level] || this.logger.log;
    if (fn) fn.call(this.logger, msg, extra ?? "");
  }

  async discover(now) {
    this.lastScan = now;
    this.stats.scans++;
    let workspaces;
    try {
      workspaces = await fsp.readdir(this.root, { withFileTypes: true });
    } catch (err) {
      this.stats.errors++;
      this.log("warn", "sessions root unreadable: " + this.root, err.message);
      return;
    }

    const found = [];
    for (const ws of workspaces) {
      if (!ws.isDirectory()) continue;
      const wsPath = path.join(this.root, ws.name);
      let sessions;
      try {
        sessions = await fsp.readdir(wsPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const s of sessions) {
        if (!s.isDirectory() || !s.name.startsWith("session-")) continue;
        const dir = path.join(wsPath, s.name);
        for (const name of [SESSION_FILE_V4, SESSION_FILE_V0]) {
          const file = path.join(dir, name);
          try {
            const st = await fsp.stat(file);
            if (!st.isFile()) continue;
            found.push({ file, mtime: st.mtimeMs, size: st.size });
            break;
          } catch {}
        }
      }
    }
    this.stats.filesSeen = found.length;

    found.sort((a, b) => b.mtime - a.mtime);
    let initialised = 0;
    for (const f of found) {
      const existing = this.files.get(f.file);
      if (existing) {
        existing.mtime = f.mtime;
        existing.size = f.size;
        continue;
      }
      const recent = now - f.mtime <= this.activeWindowMs;
      if (!recent || initialised >= 8) continue;
      initialised++;
      await this.addFile(f, now);
    }
  }

  async addFile(f, now) {
    const id = path.basename(path.dirname(f.file));
    const tracker = this.trackerFactory({ id, path: f.file });
    const tail = new ZstdTail(f.file, {
      initialTailBytes: this.initialTailBytes,
      logger: this.logger,
      onEvent: (ev) => this.onEvent(tracker, ev, f.file),
      onError: (err) => {
        this.stats.errors++;
        this.log("warn", "log parse error: " + path.basename(f.file), err.message);
      },
    });
    this.files.set(f.file, { tail, tracker, mtime: f.mtime, size: f.size, lastPoll: 0, addedAt: now });
    try {
      await tail.start();
      this.inferState(tracker, f.mtime);
      this.log("info", "tracking " + id + " (" + Math.round(f.size / 1024) + " KiB)");
    } catch (err) {
      this.stats.errors++;
      this.log("warn", "cannot read " + f.file, err.message);
    }
  }

  /**
   * The initial 2 MiB tail can begin in the middle of a long turn. If the last
   * event is mid-turn work and no turn/end follows it, recover the open turn.
   */
  inferState(tracker, mtime) {
    if (tracker.openTurn !== null) return;
    const last = tracker.lastEvent;
    const busyish = new Set(["tool/call", "tool/result", "step/start", "step/end", "assistant/message", "agent/inbox/spliced", "compaction/start"]);
    const isHuman = last === "user/message" && tracker.lastHumanAt === tracker.lastEventAt;
    const recent = Date.now() - (tracker.lastEventAt || mtime) < 120_000;
    const endedAtTail = tracker.lastTurnEnd && tracker.lastTurnEnd.at >= tracker.lastEventAt;
    if (recent && !endedAtTail && (busyish.has(last) || isHuman)) {
      tracker.openTurn = -1;
      tracker.inferredTurn = true;
    }
  }

  /** Poll changed files; returns the live tracker list. */
  async poll(now = Date.now()) {
    if (now - this.lastScan >= this.scanMs) await this.discover(now);
    const due = [];
    for (const [file, rec] of this.files) {
      const busy = rec.tracker?.isBusy ? rec.tracker.isBusy(now) : false;
      const every = busy ? 250 : 1000;
      if (now - rec.lastPoll < every) continue;
      rec.lastPoll = now;
      due.push({ file, rec });
    }
    await Promise.all(due.map(async ({ file, rec }) => {
      try {
        await rec.tail.poll();
      } catch (err) {
        this.stats.errors++;
        this.log("warn", "tail poll failed: " + path.basename(file), err.message);
      }
    }));
    this.prune(now);
    return this.trackers();
  }

  trackers() {
    return [...this.files.values()].map((r) => r.tracker);
  }

  prune(now) {
    for (const [file, rec] of this.files) {
      const idleFor = now - (rec.tracker?.activityAt?.() || rec.addedAt);
      if (idleFor > this.activeWindowMs + 10 * 60 * 1000) {
        rec.tail.close();
        this.files.delete(file);
      }
    }
  }

  close() {
    for (const rec of this.files.values()) rec.tail.close();
    this.files.clear();
  }
}
