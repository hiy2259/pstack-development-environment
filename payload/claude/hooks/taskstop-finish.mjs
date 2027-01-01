#!/usr/bin/env node
/**
 * PostToolUse(TaskStop) — 멈춘 서브에이전트의 meta.json 에 finished: true 를 적는다.
 *
 * 이름을 붙여 띄운 에이전트를 TaskStop 으로 멈추면 Claude Code 가 finished 도, 기록 끝의 SubagentStop 도
 * 남기지 않는다. 그래서 상태 줄(helpers/statusline-progress.mjs)이 최대 24시간 「멈춤 의심」으로 보였다(2026-11-16).
 * 멈추기에 성공한 호출만 다루고, 맞는 meta 파일이 없으면(셸 작업 등) 아무것도 하지 않는다.
 */
import fs from "node:fs";
import path from "node:path";

let input;
try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { process.exit(0); }
if (input.tool_name !== "TaskStop") process.exit(0);

const id = String(input.tool_input?.task_id ?? input.tool_input?.shell_id ?? "").trim();
const response = typeof input.tool_response === "string" ? input.tool_response : JSON.stringify(input.tool_response ?? "");
if (!id || !/Successfully stopped/.test(response)) process.exit(0);

// 메인의 기록은 <프로젝트>/<세션>.jsonl, 서브에이전트의 기록은 <프로젝트>/<세션>/subagents/agent-*.jsonl 이다.
const sid = String(input.session_id ?? "");
const tp = String(input.transcript_path ?? "");
const marker = `${path.sep}${sid}${path.sep}subagents${path.sep}`;
const sessionDir = sid && tp.includes(marker) ? tp.slice(0, tp.indexOf(marker) + sid.length + 1) : path.join(path.dirname(tp), sid);
const dir = path.join(sessionDir, "subagents");

let files = [];
try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".meta.json")); } catch { process.exit(0); }

for (const f of files) {
  const file = path.join(dir, f);
  let meta;
  try { meta = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
  const match = f === `agent-${id}.meta.json` || meta.name === id || f.startsWith(`agent-a${id}-`);
  if (!match || meta.finished === true) continue;
  meta.finished = true;
  try { fs.writeFileSync(file, JSON.stringify(meta)); } catch { /* 기록하지 못해도 도구 흐름은 막지 않는다 */ }
}
process.exit(0);
