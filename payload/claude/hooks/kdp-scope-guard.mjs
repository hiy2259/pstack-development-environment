#!/usr/bin/env node
/**
 * PreToolUse(Agent) — 한국어 점검 담당(korean-draft-polish 점검 2단계)은 사람에게 내는 문서에만 띄우게 한다.
 *
 * 사용자가 2026-12-21 에 정했다. 11-30~12-21 점검 담당 480번 가운데
 * 약 80% 가 담당 보고·검증 기록처럼 모델이 먼저 읽는 작업 기록이었고, 한 번에 출력 토큰 중앙값 58k 와 9.7분이 들었다.
 * 점검 지시문에 `글 종류: <종류>` 줄을 두게 하고, 그 값이 사람에게 내는 문서 목록에 있을 때만 통과시킨다.
 * 작업 기록은 kdp_check.py(토큰 0)와 쓰는 규칙만 적용한다(~/.claude/rules/korean-document.md 「점검 담당을 띄우는 글」).
 * 메인과 담당(서브에이전트) 호출에 똑같이 적용한다. 훅 입력의 agent_id 는 담당 안에서 부를 때만 붙고, 거절 글에만 쓴다.
 * 입력을 읽지 못하는 등 어떤 오류가 나도 도구 흐름을 막지 않도록 아무것도 출력하지 않고 exit 0 으로 끝낸다.
 */
import fs from "node:fs";
import path from "node:path";

export const PEOPLE = [
  "보고서", "가이드", "README", "프로젝트 문서", "회의록", "발표 원고", "메일", "공지", "번역 문서", "핸드오프 문서",
  "사용자가 점검을 요청한 글",
];
const OTHER_PEOPLE = /^그 밖에 사람에게 내는 문서\s*\(\s*[^)\s][^)]*\)$/;
export const WORK = [
  "담당 보고", "회신", "검증 기록", "관문 기록", "결정 기록", "설계 기록", "계획 문서", "작업목록", "임시 파일", "대조표", "확인 기록",
];

const KIND_LINE = /^[ \t]*(?:[-*][ \t]*)?글 종류[ \t]*:[ \t]*(.+?)[ \t]*$/m;
const TARGET_LINE = /점검할 글[ \t]*:[ \t]*`?([^\s`]+)/;
const TEMP_DIR = /(^|\/)(tmp|scratchpad)\/|^\/private\/var\/folders\/|^\/var\/folders\//;

export function isCheckSpawn(prompt) {
  return typeof prompt === "string" && prompt.includes("점검-기준.md") &&
    (prompt.includes("korean-draft-polish") || prompt.includes("점검 기준 파일"));
}

/** 작업 기록임이 이름이나 자리로 분명한 글. 사람에게 내는 문서와 헷갈릴 이름(「보고」 등)은 넣지 않는다. */
export function workByPath(target) {
  if (!target) return "";
  const base = path.basename(target);
  if (base.startsWith("작업목록_")) return "작업목록";
  if (base.startsWith("회신-") || base.startsWith("회신_")) return "회신";
  if (/interrogate/i.test(base)) return "검증 기록";
  if (TEMP_DIR.test(target)) return "임시 파일";
  return "";
}

const RULE = "~/.claude/rules/korean-document.md 「점검 담당을 띄우는 글」";
const SKIP = "작업 기록이면 점검 담당을 띄우지 말고 kdp_check.py 만 돌려 걸린 곳을 고친다(쓰는 규칙은 그대로 지킨다).";
const LIST = `사람에게 내는 문서: ${PEOPLE.join(", ")}, 그 밖에 사람에게 내는 문서(<무엇인지>). 작업 기록: ${WORK.join(", ")}.`;

export function decide(input) {
  if (!input || input.tool_name !== "Agent") return null;
  const prompt = input.tool_input && input.tool_input.prompt;
  if (!isCheckSpawn(prompt)) return null;
  const who = input.agent_id ? "담당(서브에이전트) 안에서 부른 " : "";
  const m = prompt.match(KIND_LINE);
  const kind = m ? m[1].replace(/^[`「"']+|[`」"'.。]+$/g, "").trim() : "";
  const t = prompt.match(TARGET_LINE);
  const byPath = workByPath(t ? t[1] : "");
  if (!kind) {
    return `${who}한국어 점검 담당 호출에 「글 종류:」 줄이 없다. 점검 담당은 사람에게 내는 문서에만 띄운다(${RULE}). ` +
      `사람에게 내는 문서면 지시문 앞쪽에 「글 종류: <종류>」 한 줄을 더해 다시 부른다(스킬이 정한 첫 줄이 있으면 그다음 줄에). ${SKIP} ${LIST}`;
  }
  if (WORK.includes(kind)) {
    return `${who}「${kind}」는 모델이 먼저 읽는 작업 기록이라 점검 담당을 띄우지 않는다(${RULE}). ${SKIP} ` +
      "사용자가 이 글의 점검을 직접 요청했으면 「글 종류: 사용자가 점검을 요청한 글」로 다시 부른다.";
  }
  if (!PEOPLE.includes(kind) && !OTHER_PEOPLE.test(kind)) {
    return `${who}「글 종류: ${kind}」는 정해 둔 종류가 아니다(${RULE}). 아래 목록의 이름 하나를 그대로 적어 다시 부른다. ${SKIP} ${LIST}`;
  }
  if (byPath && kind !== "사용자가 점검을 요청한 글") {
    return `${who}점검할 글(${t[1]})은 이름이나 자리로 보아 「${byPath}」라서 「${kind}」로 볼 수 없다(${RULE}). ${SKIP} ` +
      "사람에게 내는 문서라면 작업 폴더나 사용자가 정한 곳에 알맞은 이름으로 저장한 뒤 그 경로로 다시 부른다.";
  }
  return null;
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { return; }
  let reason = null;
  try { reason = decide(input); } catch { return; }
  if (!reason) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("kdp-scope-guard.mjs")) main();
