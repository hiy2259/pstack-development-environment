#!/usr/bin/env node
/**
 * 상태줄 에이전트 블록. 이 프로젝트에서 띄운 백그라운드 에이전트가 도는지 멈췄는지만 보여 준다.
 * 에이전트가 아닌 것(진행 파일의 글 같은 것)은 상태줄에 넣지 않는다(사용자 지시 2026-11-11).
 *
 * 에이전트가 살아 있는지는 Claude Code 가 남기는 기록으로 가른다.
 *  - <프로젝트 기록 폴더>/<세션>/subagents/agent-*.meta.json 의 finished 가 true 가 아니면 동작 중
 *  - 같은 이름 .jsonl 의 수정 시각이 마지막 기록 시각
 * Workflow 안의 에이전트는 이 폴더에 남지 않아 보이지 않는다.
 *
 * 시험할 때는 STATUSLINE_PROGRESS_PROJECTS_DIR(기록 폴더)로 볼 곳을 바꿀 수 있다.
 */
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SESSION_WINDOW_MS = 72 * 3600e3; // subagents 폴더를 이보다 오래 안 건드린 세션은 보지 않음
const STALL_MS = 10 * 60e3;            // 동작 중인데 기록이 이만큼 없으면 멈춤 의심
const DEAD_MS = 24 * 3600e3;           // 이보다 오래 기록이 없으면 세션이 끝난 것으로 보고 숨김
const DONE_SHOW_MS = 5 * 60e3;         // 이 세션의 에이전트가 모두 끝난 뒤 「모두 끝남」을 보여 주는 시간
const MAX_LISTED = 3;

const C = { green: "\x1b[32m", yellow: "\x1b[33m", dim: "\x1b[2m", reset: "\x1b[0m" };

function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

function mtime(path) {
  try { return statSync(path).mtimeMs; } catch { return 0; }
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { buf += chunk; });
    process.stdin.on("end", () => resolve(buf));
    process.stdin.on("error", () => resolve(buf));
  });
}

function projectsDir(input, cwd) {
  if (process.env.STATUSLINE_PROGRESS_PROJECTS_DIR) return process.env.STATUSLINE_PROGRESS_PROJECTS_DIR;
  if (input?.transcript_path) return dirname(input.transcript_path);
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  return join(configDir, "projects", cwd.replace(/[/.]/g, "-"));
}

// 이름을 붙여 띄운 에이전트(teammate)는 끝나도 메시지를 기다리며 남아 meta.json 에 finished 가 적히지 않는다.
// 그래서 대화 기록의 끝부분만 읽어, 마지막 대화 줄이 답을 마친 줄(stop_reason 이 end_turn)이면 끝난 것으로 본다.
// 마지막 줄들에 SubagentStop 알림이 있어도 끝난 것으로 본다. 이 알림은 그 훅이 글을 낼 때만 남는다.
// 끝난 뒤 다시 깨우면 새 기록이 뒤에 붙으므로 다시 「동작 중」으로 잡힌다.
const TAIL_BYTES = 16 * 1024;
function stoppedByTail(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim());
    const tail = lines.slice(-6);
    const isStop = (l) => /"hookEvent"\s*:\s*"SubagentStop"/.test(l);
    const said = lines.filter((l) => /"type"\s*:\s*"(user|assistant)"/.test(l)).at(-1);
    if (said && /"stop_reason"\s*:\s*"end_turn"/.test(said)) return true;
    if (!tail.some(isStop)) return false;
    // SubagentStop 뒤에 사람 · 도구 메시지가 붙었으면 다시 도는 중이다
    const i = tail.map(isStop).lastIndexOf(true);
    return !tail.slice(i + 1).some((l) => /"type"\s*:\s*"(user|assistant)"/.test(l));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* 닫기 실패는 무시 */ }
  }
}

function collectAgents(dir, now) {
  const agents = [];
  let sessions;
  try { sessions = readdirSync(dir, { withFileTypes: true }); } catch { return agents; }
  for (const s of sessions) {
    if (!s.isDirectory()) continue;
    const sub = join(dir, s.name, "subagents");
    if (now - mtime(sub) > SESSION_WINDOW_MS) continue;
    let files;
    try { files = readdirSync(sub); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".meta.json")) continue;
      let meta;
      try { meta = JSON.parse(readFileSync(join(sub, f), "utf8")); } catch { continue; }
      const log = join(sub, f.replace(/\.meta\.json$/, ".jsonl"));
      const last = mtime(log) || mtime(join(sub, f));
      const closed = meta.finished === true;
      const finished = closed || stoppedByTail(log);
      const parent = meta.parentAgentId ? `agent-${meta.parentAgentId}.meta.json` : null;
      agents.push({ id: f, desc: meta.description || meta.agentType || f, finished, closed, last, session: s.name, parent });
    }
  }
  // /clear 로 세션 번호가 바뀌면 같은 에이전트 기록이 옛 · 새 세션 폴더에 둘 남는다. 옛 사본은 도중에 멈춘 꼴이라
  // 에이전트마다 가장 늦은 기록 하나만 쓰고, 어느 사본이든 끝났으면 끝난 것으로 본다.
  const byId = new Map();
  for (const a of agents) {
    const b = byId.get(a.id);
    if (!b) { byId.set(a.id, a); continue; }
    const keep = a.last >= b.last ? a : b;
    byId.set(a.id, { ...keep, finished: a.finished || b.finished, closed: a.closed || b.closed });
  }
  // 부모를 멈추면 손자 에이전트도 함께 끝나지만, Claude Code는 손자의 meta 파일에 finished 를 적지 않는다.
  // 그래서 조상 가운데 하나라도 finished 가 적혔으면 끝난 것으로 본다. 답을 마치고 쉬는 조상은 하위 에이전트를
  // 기다리는 중일 수 있어 세지 않는다.
  const ended = (a, seen = new Set()) => {
    if (seen.size ? a.closed : a.finished) return true;
    const up = a.parent && byId.get(a.parent);
    if (!up || seen.has(up.id)) return false;
    seen.add(up.id);
    return ended(up, seen);
  };
  return [...byId.values()].map((a) => ({ ...a, finished: ended(a) }));
}

const payload = await readStdin();
let input = {};
try { input = JSON.parse(payload); } catch { /* 입력이 없으면 환경변수와 현재 폴더만 씀 */ }
const cwd = input?.cwd || input?.workspace?.current_dir || process.cwd();
const now = Date.now();

const agents = collectAgents(projectsDir(input, cwd), now);
const running = agents.filter((a) => !a.finished && now - a.last <= DEAD_MS).sort((a, b) => b.last - a.last);
const active = running.filter((a) => now - a.last <= STALL_MS);
const stalled = running.filter((a) => now - a.last > STALL_MS);
const done = agents.filter((a) => a.finished && a.session === input?.session_id);

const lines = [];
if (running.length) {
  const parts = active.slice(0, MAX_LISTED).map((a) => `「${a.desc}」 ${ago(now - a.last)} 전 기록`);
  if (active.length > MAX_LISTED) parts.push(`외 ${active.length - MAX_LISTED}개`);
  lines.push(`${C.green}에이전트 동작 ${active.length}개${C.reset}` + (parts.length ? ` · ${parts.join(" · ")}` : ""));
  for (const a of stalled.slice(0, MAX_LISTED)) {
    lines.push(`${C.yellow}멈춤 의심 「${a.desc}」 기록 없음 ${ago(now - a.last)}째${C.reset}`);
  }
} else if (done.length) {
  const lastDone = Math.max(...done.map((a) => a.last));
  if (now - lastDone <= DONE_SHOW_MS) {
    lines.push(`${C.dim}에이전트 모두 끝남(${ago(now - lastDone)} 전)${C.reset}`);
  }
}

process.stdout.write(lines.join("\n"));
