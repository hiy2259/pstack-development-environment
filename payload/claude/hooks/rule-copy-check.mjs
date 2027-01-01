#!/usr/bin/env node
/**
 * SessionStart 훅 — 프로젝트 .claude/rules/ 에 전역 규칙(~/.claude/rules/)과 이름이 같은 파일이 있으면 알린다.
 *
 * 전역 instruction-scope.md 는 「프로젝트 지침이 다르면 프로젝트 지침을 따른다」고 정한다.
 * 그래서 전역 규칙을 프로젝트에 복사해 두면, 전역 규칙이 바뀐 뒤에도 옛 사본이 최신 규칙을 가린다
 * (2026-11-26 한 프로젝트의 10-14 사본 넷). 같은 이름의 파일은 사본으로 보고 전역을 따르게 한다.
 *
 * Claude Code 는 세션을 연 폴더부터 루트 바로 아래까지 상위 폴더마다 .claude/rules/ 를 프로젝트 규칙으로 싣는다(2.1.332 에서
 * 확인). 그래서 상위 폴더를 모두 본다. 홈 폴더의 .claude/rules/ 는 프로젝트 규칙이 아니라 전역 규칙이므로 건너뛴다.
 * 하위 폴더의 .claude/rules/ 는 그 폴더의 파일을 읽을 때 뒤늦게 싣는다(nested_memory, 2026-11-14 한 세션이
 * 하위 폴더의 사본 넷을 실음). 그래서 하위 폴더도 깊이 6, 1.5초까지 훑는다.
 *
 * 알려진 한계:
 * - 숨은 폴더(.claude/worktrees 등)와 node_modules 아래는 훑지 않는다. 2026-11-27 세션 기록 970개에서
 *   숨은 폴더의 rules 가 뒤늦게 실린 일은 없었고, 그 폴더에서 연 세션은 상위 폴더 검사로 알림을 받는다.
 * - 깊이 6보다 깊은 폴더와 1.5초 안에 다 훑지 못한 폴더는 보지 못한다. 시간 상한에 닿으면 알림에 그렇다고 적는다.
 * - 홈 폴더나 루트에서 연 세션은 하위 폴더를 훑지 않는다. 하위 폴더가 모든 프로젝트라 상한 안에 다 볼 수 없다.
 *
 * 출력: 모델에게 additionalContext, 사용자에게 systemMessage. 찾은 것이 없으면 아무것도 내지 않는다.
 * 시험: 이 설치기의 저장소에서 node --test tests/hooks/rule-copy-check.test.mjs (설치되지 않는다)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// 이름을 바꾼 전역 규칙의 옛 이름 → 지금 이름
const OLD_NAMES = { "deep-interview.md": "interview.md" };

function listMd(dir) {
  try {
    return fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
}

function globalNamesOf(globalRulesDir) {
  return new Set(listMd(globalRulesDir).map((f) => path.basename(f)));
}

export function findCopies(projectDir, globalRulesDir, globalNames = globalNamesOf(globalRulesDir)) {
  const projRules = path.join(projectDir, ".claude", "rules");
  if (path.resolve(projRules) === path.resolve(globalRulesDir)) return [];
  const hits = [];
  for (const rel of listMd(projRules)) {
    const name = path.basename(rel);
    if (globalNames.has(name)) hits.push({ file: path.join(projRules, rel), global: name, old: false });
    else if (OLD_NAMES[name] && globalNames.has(OLD_NAMES[name])) hits.push({ file: path.join(projRules, rel), global: OLD_NAMES[name], old: true });
  }
  return hits;
}

export function findCopiesUp(startDir, globalRulesDir, home = os.homedir()) {
  const hits = [];
  for (let dir = path.resolve(startDir); dir !== path.parse(dir).root; dir = path.dirname(dir)) {
    if (dir !== path.resolve(home)) hits.push(...findCopies(dir, globalRulesDir));
  }
  return hits;
}

export function findCopiesDown(startDir, globalRulesDir, { maxDepth = 6, budgetMs = 1500, home = os.homedir() } = {}) {
  const start = path.resolve(startDir);
  if (start === path.resolve(home) || start === path.parse(start).root) return { hits: [], cut: false };
  const names = globalNamesOf(globalRulesDir);
  const deadline = Date.now() + budgetMs;
  const hits = [];
  let level = [start];
  for (let depth = 0; depth <= maxDepth && level.length; depth++) {
    const next = [];
    for (const dir of level) {
      if (Date.now() > deadline) return { hits, cut: true };
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      if (depth > 0 && entries.some((e) => e.name === ".claude" && e.isDirectory())) {
        hits.push(...findCopies(dir, globalRulesDir, names).map((h) => ({ ...h, below: true })));
      }
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") next.push(path.join(dir, e.name));
      }
    }
    level = next;
  }
  return { hits, cut: false };
}

export function message(hits, globalRulesDir, cut = false) {
  const lines = hits.map((h) => `- ${h.file} → 전역 ${path.join(globalRulesDir, h.global)}${h.old ? " (옛 이름)" : ""}${h.below ? " (하위 폴더: 그 폴더의 파일을 읽을 때 실림)" : ""}`);
  return [
    "[rule-copy-check] 이 세션이 싣는 프로젝트 .claude/rules/(세션을 연 폴더와 그 상위 폴더, 그리고 파일을 읽을 때 싣는 하위 폴더)에 전역 규칙과 이름이 같은 파일이 있다.",
    ...lines,
    ...(cut ? ["하위 폴더는 시간 상한(1.5초)에 닿아 일부만 보았다."] : []),
    "전역 instruction-scope.md 에 따라 이 파일들은 전역 규칙의 사본으로 보고 프로젝트 지침으로 따르지 않는다. 같은 주제는 전역 규칙을 따른다.",
    "작업을 시작하기 전에 사용자에게 이 파일들을 알리고, 정리(삭제하거나 다른 이름으로 바꿔 다르게 정한 점만 남기기)할지 묻는다.",
  ].join("\n");
}

function main() {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { /* 입력이 없어도 cwd 로 검사한다 */ }
  const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const globalRulesDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "rules");
  const down = findCopiesDown(projectDir, globalRulesDir);
  const hits = [...findCopiesUp(projectDir, globalRulesDir), ...down.hits];
  if (!hits.length) process.exit(0);
  const text = message(hits, globalRulesDir, down.cut);
  process.stdout.write(JSON.stringify({
    systemMessage: `전역 규칙의 사본 ${hits.length}개가 이 세션이 싣는 프로젝트 .claude/rules/(세션을 연 폴더, 상위 폴더, 하위 폴더)에 있습니다: ${hits.map((h) => path.basename(h.file)).join(", ")}`,
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text },
  }));
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch { process.exit(0); }
}
