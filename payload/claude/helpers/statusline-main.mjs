#!/usr/bin/env node
/**
 * 상태줄 본문.
 *
 * statusline-combo.mjs 가 이 스크립트를 graft 줄, 에이전트 줄과 함께 돌려 이어 붙인다.
 * 너비에 맞춰 접는 일은 combo 가 하므로 여기서는 칸을 논리적인 줄로만 나눈다.
 *
 *  1줄 git 정보      repo:[이름] | branch:[가지] | +스테이지 !고친 파일 ?새 파일 ⇡앞선 커밋 ⇣뒤진 커밋
 *  2줄 모델과 한도   model:[이름] | thinking:[켜짐·effort] | 5h:[막대]%(남은 시간) wk:[막대]%(남은 시간) | ctx:[막대]%
 *  3줄 세션          session:[길이] | 🔧도구 🤖에이전트 | 메인 세션 토큰:[합 · 출력] | 작업:[다음 N · 남은 K] | 야간:[끝 시각까지]
 *
 * 값을 어디서 읽는가(Claude Code 상태줄 입력, https://code.claude.com/docs/en/statusline).
 *  - 모델은 model.display_name, 생각 모드는 thinking.enabled 와 effort.level 이다. 둘 다 입력에 없을 때만
 *    settings.json 의 effortLevel 로 대신 보이고 「설정」을 붙인다.
 *  - 사용 한도는 rate_limits 만 쓴다. 사용량 API 를 따로 부르지 않는다.
 *  - 컨텍스트는 context_window.used_percentage 다.
 *  - 세션 길이는 cost.total_duration_ms 다(세션이 돌던 시간, 쉬던 시간은 빠짐).
 *  - 호출 수와 토큰은 transcript_path 의 대화 기록에서 센다. 입력의 context_window.total_*_tokens 는
 *    세션 누계가 아니라 지금 컨텍스트에 든 양이라서 쓰지 않는다. 서브에이전트 기록은 다른 파일에
 *    있으므로 이 값은 메인 세션 것이다.
 *
 * 느려지지 않게 하는 장치. 저장 파일은 os.tmpdir()/claude-statusline-main/ 에 둔다.
 *  - git 결과는 폴더마다 GIT_TTL_MS 동안 다시 쓰고, git 명령마다 시간 제한을 둔다.
 *  - 대화 기록은 파일마다 읽은 바이트 위치와 센 값을 저장해 두고 새로 붙은 부분만 읽는다.
 *  - 작업목록은 파일 수정 시각과 크기가 같으면 저장한 값을 다시 쓴다.
 *
 * 어떤 오류가 나도 그 칸만 빼고 exit 0 으로 끝낸다.
 * 시험할 때는 STATUSLINE_MAIN_CACHE_DIR(저장 폴더), STATUSLINE_MAIN_NOW_MS(지금 시각),
 * STATUSLINE_MAIN_TX_BUDGET(한 번에 읽는 대화 기록 바이트)으로 바꿀 수 있다. 시험은 이 설치기 저장소의
 * tests/helpers/test_statusline_main.py 다.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const CACHE_DIR = process.env.STATUSLINE_MAIN_CACHE_DIR || join(tmpdir(), "claude-statusline-main");
const NOW = Number(process.env.STATUSLINE_MAIN_NOW_MS) || Date.now();
const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

const GIT_TTL_MS = 5000;          // git 결과를 다시 쓰는 시간
const GIT_TIMEOUT_MS = 1500;      // git 명령 하나의 시간 제한
// 한 번 그릴 때 대화 기록에서 새로 읽는 최대 바이트. 남으면 다음에 이어 읽는다. 시험할 때만 바꾼다.
const TX_BUDGET_BYTES = Number(process.env.STATUSLINE_MAIN_TX_BUDGET) || 16 << 20;
const TX_HEAD_BYTES = 256;        // 파일이 새로 쓰였는지 가르려고 앞부분을 기억하는 길이
const MAX_SEEN_TOOLS = 100_000;   // 같은 tool_use id 를 거르려고 기억하는 최대 개수
const MSG_WINDOW = 400;           // 같은 응답이 여러 줄로 나뉘어 적히므로 최근 응답 id 를 기억하는 개수
const TX_STATE_VERSION = 1;
const AGENT_TOOLS = new Set(["Task", "Agent", "proxy_Task", "proxy_Agent"]);
const ACTIVE = new Set(["대기", "진행"]);

const C = {
  reset: "\x1b[0m", dim: "\x1b[2m",
  red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m", cyan: "\x1b[36m",
};
const paint = (color, text) => `${color}${text}${C.reset}`;
const SEP = paint(C.dim, " | ");

// ── 저장 파일 ─────────────────────────────────────────────────────────

const digest = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);

function loadJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function saveJson(path, value) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, path);
  } catch { /* 저장하지 못하면 다음에 다시 센다 */ }
}

// ── 공통 모양 ─────────────────────────────────────────────────────────

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function levelColor(percent, warn, crit) {
  if (percent >= crit) return C.red;
  if (percent >= warn) return C.yellow;
  return C.green;
}

function bar(percent, width, color) {
  const filled = Math.round((percent / 100) * width);
  return `${color}${"#".repeat(filled)}${C.dim}${"-".repeat(width - filled)}${C.reset}`;
}

/** 밀리초를 사람이 읽는 길이로. 하루가 넘으면 일과 시간, 그 아래는 시간과 분이다. */
function span(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d${hours % 24}h`;
  if (hours > 0) return `${hours}h${minutes % 60}m`;
  return `${minutes}m`;
}

function tokens(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

// ── 1줄 git 정보 ──────────────────────────────────────────────────────

function git(dir, args) {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 64 << 20,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
}

/** git 에 물어 본 값. 저장소가 아니면 { repo: null }, 시간 초과 같은 실패면 undefined. */
function queryGit(dir) {
  let top, gitDir, commonDir;
  try {
    [top, gitDir, commonDir] = git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir",
      "--git-common-dir"]).split("\n");
  } catch (err) {
    return err?.code === "ETIMEDOUT" || err?.signal ? undefined : { repo: null };
  }
  let status;
  try { status = git(dir, ["--no-optional-locks", "status", "--porcelain=v1", "-b"]); } catch { return undefined; }

  let repo = basename(top);
  try {
    const url = git(dir, ["remote", "get-url", "origin"]).trim().replace(/\/+$/, "");
    const m = url.match(/[/:]([^/:]+?)(?:\.git)?$/);
    if (m) repo = m[1];
  } catch { /* origin 이 없으면 폴더 이름 */ }

  const value = { repo, branch: null, worktree: null, staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0 };
  if (gitDir && commonDir && gitDir !== commonDir) value.worktree = basename(gitDir);

  const lines = status.split("\n");
  const head = lines[0]?.startsWith("## ") ? lines[0].slice(3) : "";
  if (head.startsWith("No commits yet on ")) value.branch = head.slice("No commits yet on ".length).trim();
  else if (head.startsWith("HEAD (no branch)")) value.branch = "HEAD(분리)";
  else if (head) value.branch = head.split(/\.\.\.|\s/)[0];
  value.ahead = Number(head.match(/\bahead (\d+)/)?.[1] ?? 0);
  value.behind = Number(head.match(/\bbehind (\d+)/)?.[1] ?? 0);
  for (const line of lines.slice(1)) {
    if (line.length < 2) continue;
    const [index, work] = line;
    if (index === "?") { value.untracked++; continue; }
    if (index !== " ") value.staged++;
    if (work === "M" || work === "D") value.modified++;
  }
  return value;
}

function gitInfo(dir) {
  const file = join(CACHE_DIR, `git-${digest(dir)}.json`);
  const saved = loadJson(file);
  if (saved?.dir === dir && NOW - saved.at >= 0 && NOW - saved.at < GIT_TTL_MS) return saved.value;
  let value = queryGit(dir);
  // 실패하면 지난 값을 보이고, 실패한 때도 저장해 다음 TTL 까지 다시 묻지 않는다.
  if (value === undefined) value = saved?.dir === dir ? saved.value : null;
  saveJson(file, { dir, at: NOW, value });
  return value;
}

function renderGit(dir) {
  if (!dir) return null;
  const g = gitInfo(dir);
  if (!g?.repo) return null;
  const parts = [`${paint(C.dim, "repo:[")}${paint(C.cyan, g.repo)}${paint(C.dim, "]")}`];
  if (g.branch) {
    let branch = `${paint(C.dim, "branch:[")}${paint(C.cyan, g.branch)}${paint(C.dim, "]")}`;
    if (g.worktree) branch += ` ${paint(C.dim, "wt:[")}${paint(C.cyan, g.worktree)}${paint(C.dim, "]")}`;
    parts.push(branch);
  }
  const counts = [
    [g.staged, C.green, "+"], [g.modified, C.red, "!"], [g.untracked, C.cyan, "?"],
    [g.ahead, C.green, "⇡"], [g.behind, C.red, "⇣"],
  ].filter(([n]) => n > 0).map(([n, color, mark]) => `${paint(color, mark)}${n}`);
  if (counts.length) parts.push(counts.join(" "));
  return parts.join(SEP);
}

// ── 2줄 모델, 생각 모드, 사용 한도, 컨텍스트 ─────────────────────────────

function renderModel(input) {
  const name = input.model?.display_name || input.model?.id;
  return name ? paint(C.cyan, `model:[${name}]`) : null;
}

/** 프로젝트 설정, 사용자 설정 차례로 effortLevel 을 찾는다. 입력에 생각 모드가 없을 때만 쓴다. */
function effortFromSettings(input) {
  const project = input.workspace?.project_dir || input.cwd;
  const files = [
    project && join(project, ".claude", "settings.local.json"),
    project && join(project, ".claude", "settings.json"),
    join(CONFIG_DIR, "settings.json"),
  ].filter(Boolean);
  for (const file of files) {
    const s = loadJson(file);
    const level = s?.modelSettings?.[input.model?.id]?.effortLevel || s?.effortLevel;
    if (typeof level === "string" && level) return level;
  }
  return null;
}

function renderThinking(input) {
  const enabled = input.thinking?.enabled;
  const level = input.effort?.level;
  if (typeof enabled === "boolean" || level) {
    const parts = [];
    if (typeof enabled === "boolean") parts.push(enabled ? "on" : "off");
    if (level) parts.push(level);
    return `${paint(C.dim, "thinking:[")}${paint(C.cyan, parts.join("·"))}${paint(C.dim, "]")}`;
  }
  const fallback = effortFromSettings(input);
  return fallback ? `${paint(C.dim, "thinking:[설정 ")}${paint(C.cyan, fallback)}${paint(C.dim, "]")}` : null;
}

function resetIn(resetsAt) {
  let ms = null;
  if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) ms = resetsAt < 1e12 ? resetsAt * 1000 : resetsAt;
  else if (typeof resetsAt === "string" && resetsAt) ms = Date.parse(resetsAt);
  if (!Number.isFinite(ms) || ms <= NOW) return null;
  return span(ms - NOW);
}

function limitPart(label, window) {
  const used = num(window?.used_percentage);
  if (used === null) return null;
  const percent = Math.min(100, Math.max(0, Math.round(used)));
  const color = levelColor(percent, 70, 90);
  const reset = resetIn(window.resets_at);
  return `${paint(C.dim, `${label}:`)}[${bar(percent, 8, color)}]${paint(color, `${percent}%`)}` +
    (reset ? paint(C.dim, `(${reset})`) : "");
}

function renderLimits(input) {
  const limits = input.rate_limits;
  if (!limits || typeof limits !== "object") return null;
  const parts = [limitPart("5h", limits.five_hour), limitPart("wk", limits.seven_day)];
  // 모델별 주간 한도처럼 문서에 없는 창이 입력에 오면 그 이름으로 그린다. 게이트웨이 비용 한도는 뺀다.
  for (const [key, window] of Object.entries(limits)) {
    if (["five_hour", "seven_day", "spend_limit"].includes(key)) continue;
    parts.push(limitPart(key.replace(/^seven_day_/, ""), window));
  }
  const shown = parts.filter(Boolean);
  return shown.length ? shown.join(" ") : null;
}

function renderContext(input) {
  const cw = input.context_window;
  let used = num(cw?.used_percentage);
  if (used === null && num(cw?.context_window_size) > 0 && num(cw?.total_input_tokens) !== null) {
    used = (cw.total_input_tokens / cw.context_window_size) * 100;
  }
  if (used === null) return null;
  const percent = Math.min(100, Math.max(0, Math.round(used)));
  const color = levelColor(percent, 70, 85);
  return `ctx:[${bar(percent, 10, color)}]${paint(color, `${percent}%`)}`;
}

// ── 3줄 세션 길이, 호출 수, 토큰 ──────────────────────────────────────

function headDigest(fd, length) {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, 0);
  return digest(buf.subarray(0, n));
}

/** 지난번 상태가 이 파일의 것이고 그 뒤로 뒤에만 덧붙었으면 그 상태를, 아니면 처음 상태를 준다. */
function txState(saved, path, fd, size) {
  const valid = saved?.v === TX_STATE_VERSION && saved.path === path && Number.isSafeInteger(saved.offset) &&
    saved.offset <= size && Number.isSafeInteger(saved.headLen) && saved.headLen <= size &&
    Array.isArray(saved.seen) && Array.isArray(saved.msgs) && headDigest(fd, saved.headLen) === saved.head;
  if (valid) return saved;
  const headLen = Math.min(TX_HEAD_BYTES, size);
  return {
    v: TX_STATE_VERSION, path, headLen, head: headDigest(fd, headLen), offset: 0, skip: false,
    tools: 0, agents: 0, tin: 0, tout: 0, seen: [], msgs: [],
  };
}

function countLine(line, state, seen, msgs) {
  // 대부분의 줄은 호출도 토큰도 없다. 파싱이 비싸므로 먼저 글자로 거른다.
  if (!line.includes('"assistant"')) return;
  let entry;
  try { entry = JSON.parse(line); } catch { return; }
  if (entry?.type !== "assistant" || entry.isSidechain === true) return;
  const message = entry.message;
  if (Array.isArray(message?.content)) {
    for (const block of message.content) {
      if (block?.type !== "tool_use" || !block.id || seen.has(block.id)) continue;
      if (seen.size < MAX_SEEN_TOOLS) seen.add(block.id);
      state.tools++;
      if (AGENT_TOOLS.has(block.name)) state.agents++;
    }
  }
  const usage = message?.usage;
  if (usage && typeof usage === "object") {
    // 응답 하나가 내용 조각마다 한 줄씩 같은 usage 로 적힌다. 응답마다 한 번만 더한다.
    const key = `${message.id ?? ""}|${entry.requestId ?? ""}`;
    if (msgs.includes(key)) return;
    msgs.push(key);
    if (msgs.length > MSG_WINDOW) msgs.shift();
    state.tin += (num(usage.input_tokens) ?? 0) + (num(usage.cache_creation_input_tokens) ?? 0) +
      (num(usage.cache_read_input_tokens) ?? 0);
    state.tout += num(usage.output_tokens) ?? 0;
  }
}

/** 대화 기록에서 센 값. 지난번에 읽은 곳부터 새로 붙은 부분만 읽는다. */
function transcriptCounts(path) {
  const file = join(CACHE_DIR, `tx-${digest(path)}.json`);
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    // 파일이 줄었거나 앞부분이 바뀌었으면 새로 쓰인 것이다. 처음부터 다시 센다.
    const state = txState(loadJson(file), path, fd, size);
    let changed = false;
    // 한도에 걸려 끝까지 읽지 못했으면 따라잡는 중이다. 끝까지 읽었는데 남은 것은 아직 덜 적힌 끝 줄이다.
    let catching = false;
    if (size > state.offset) {
      const length = Math.min(size - state.offset, TX_BUDGET_BYTES);
      catching = size - state.offset > TX_BUDGET_BYTES;
      const buf = Buffer.alloc(length);
      const n = readSync(fd, buf, 0, length, state.offset);
      const lastNewline = buf.lastIndexOf(0x0a, n - 1);
      if (lastNewline >= 0) {
        const seen = new Set(state.seen);
        const lines = buf.toString("utf8", 0, lastNewline).split("\n");
        // 지난번에 한도보다 긴 줄의 앞부분만 읽고 넘겼으면 그 줄의 나머지를 버린다.
        if (state.skip) { lines.shift(); state.skip = false; }
        for (const line of lines) countLine(line, state, seen, state.msgs);
        state.seen = [...seen];
        state.offset += lastNewline + 1;
        changed = true;
      } else if (n === TX_BUDGET_BYTES) {
        // 한 줄이 읽기 한도보다 길다. 그 줄은 세지 않고 건너뛴다.
        state.offset += n;
        state.skip = true;
        changed = true;
      }
    }
    if (changed) saveJson(file, state);
    return { ...state, catching };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* 닫기 실패는 무시 */ }
  }
}

function renderSession(input) {
  const ms = num(input.cost?.total_duration_ms);
  return ms === null ? null : `${paint(C.dim, "session:[")}${span(ms)}${paint(C.dim, "]")}`;
}

function renderCalls(tx) {
  if (!tx) return null;
  const more = tx.catching ? "…" : "";
  const parts = [];
  if (tx.tools > 0) parts.push(`🔧${tx.tools}${more}`);
  if (tx.agents > 0) parts.push(`🤖${tx.agents}${more}`);
  return parts.length ? parts.join(" ") : null;
}

function renderTokens(tx) {
  if (!tx || tx.tin + tx.tout <= 0) return null;
  const more = tx.catching ? "…" : "";
  return `${paint(C.dim, "메인 세션 토큰:[")}${tokens(tx.tin + tx.tout)}${more}${paint(C.dim, ` · 출력 ${tokens(tx.tout)}]`)}`;
}

// ── 3줄 작업목록 진행 ────────────────────────────────────────────────

const NEXT_LINE = /^[-*]\s*\**다음 작업\**\s*[:：](.*)/;
const ITEM_NO = /^[\s*`「"']*([A-Za-z]*\d+[A-Za-z\d]*(?:[-.][A-Za-z\d]+)*)/;
const SKIP_DIRS = new Set(["보관", "자료"]);

function cellsOf(row) {
  return row.trim().replace(/\\\|/g, "/").replace(/^\||\|$/g, "").split("|").map((c) => c.trim().replace(/^[*`~ ]+|[*`~ ]+$/g, ""));
}

const isSeparator = (line) => line.includes("|") && cellsOf(line).every((c) => /^:?-+:?$/.test(c));

/** 작업목록 하나에서 다음 작업 번호와 대기·진행 행 수를 읽는다(handoff_tidy.py 와 같은 표 읽기). */
function parseTaskList(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^#{2,6}\s/.test(l) || l.trimStart().startsWith("|"));
  let next = null;
  for (const line of lines.slice(0, start < 0 ? lines.length : start)) {
    const m = line.trim().match(NEXT_LINE);
    if (m) next = m[1].match(ITEM_NO)?.[1] ?? null;
  }
  let active = 0;
  let statusCol = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) { statusCol = null; continue; }
    if (isSeparator(line)) continue;
    const cells = cellsOf(line);
    if (i + 1 < lines.length && isSeparator(lines[i + 1].trim())) {
      statusCol = cells.includes("번호") && cells.includes("상태") ? cells.indexOf("상태") : null;
    } else if (statusCol !== null && ACTIVE.has(cells[statusCol])) {
      active++;
    }
  }
  return { next, active };
}

function taskListFiles(handoff) {
  const found = [];
  const scan = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const name = e.name.normalize("NFC");
      if (e.isDirectory()) {
        if (depth === 0 && !SKIP_DIRS.has(name) && !name.startsWith(".")) scan(join(dir, e.name), 1);
      } else if (name.startsWith("작업목록_") && name.endsWith(".md")) {
        found.push(join(dir, e.name));
      }
    }
  };
  scan(handoff, 0);
  return found;
}

function renderTasks(input) {
  const project = input.workspace?.project_dir || input.cwd || input.workspace?.current_dir;
  if (!project) return null;
  const cacheFile = join(CACHE_DIR, `tasks-${digest(project)}.json`);
  const saved = loadJson(cacheFile);
  const before = saved?.project === project && saved.files && typeof saved.files === "object" ? saved.files : {};
  const files = {};
  let changed = false;
  for (const path of taskListFiles(join(project, ".handoff"))) {
    let st;
    try { st = statSync(path); } catch { continue; }
    const old = before[path];
    if (old && old.m === st.mtimeMs && old.s === st.size) { files[path] = old; continue; }
    try {
      files[path] = { m: st.mtimeMs, s: st.size, ...parseTaskList(readFileSync(path, "utf8")) };
      changed = true;
    } catch { /* 읽지 못한 목록은 뺀다 */ }
  }
  if (changed || Object.keys(before).length !== Object.keys(files).length) saveJson(cacheFile, { project, files });

  const pick = Object.values(files).filter((f) => f.active > 0).sort((a, b) => b.m - a.m)[0];
  if (!pick) return null;
  const body = [pick.next ? `다음 ${pick.next}` : null, `남은 ${pick.active}`].filter(Boolean).join(" · ");
  return `${paint(C.dim, "작업:[")}${paint(C.yellow, body)}${paint(C.dim, "]")}`;
}

// ── 3줄 야간 모드 ────────────────────────────────────────────────────

/** 이 세션에 야간 모드가 켜져 있는지는 night-mode.mjs 가 정한다. 그 파일이 없으면 이 칸만 빠진다. */
async function renderNight(input) {
  try {
    const { readState, phaseOf, untilClock } = await import("./night-mode.mjs");
    const state = readState(input.session_id);
    return phaseOf(state, NOW).on ? `${paint(C.dim, "야간:[")}${paint(C.yellow, `${untilClock(state)}까지`)}${paint(C.dim, "]")}` : null;
  } catch { return null; }
}

// ── 그리기 ────────────────────────────────────────────────────────────

function readStdin() {
  return new Promise((resolveInput) => {
    if (process.stdin.isTTY) return resolveInput("");
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { buf += chunk; });
    process.stdin.on("end", () => resolveInput(buf));
    process.stdin.on("error", () => resolveInput(buf));
  });
}

/** 칸 하나를 그린다. 오류가 나면 그 칸만 뺀다. */
function cell(draw) {
  try { return draw() || null; } catch { return null; }
}

try {
  let input = {};
  try {
    const parsed = JSON.parse(await readStdin());
    if (parsed && typeof parsed === "object") input = parsed;
  } catch { /* 입력이 없거나 JSON 이 아니면 그릴 수 있는 칸만 그린다 */ }

  const dir = input.workspace?.current_dir || input.cwd || "";
  const tx = typeof input.transcript_path === "string" && input.transcript_path
    ? cell(() => transcriptCounts(input.transcript_path))
    : null;

  const rows = [
    [cell(() => renderGit(dir))],
    [cell(() => renderModel(input)), cell(() => renderThinking(input)), cell(() => renderLimits(input)),
      cell(() => renderContext(input))],
    [cell(() => renderSession(input)), cell(() => renderCalls(tx)), cell(() => renderTokens(tx)),
      cell(() => renderTasks(input)), await renderNight(input)],
  ];
  const lines = rows.map((row) => row.filter(Boolean).join(SEP)).filter(Boolean);
  process.stdout.write(lines.join("\n"));
} catch { /* 상태줄이 오류로 멈추면 안 된다 */ }
process.exitCode = 0;
