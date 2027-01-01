// node --test tests/hooks/rule-copy-check.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/rule-copy-check.mjs", import.meta.url));
const { findCopiesDown } = await import(HOOK);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "rule-copy-check-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// 가짜 전역 폴더(CLAUDE_CONFIG_DIR)
const CONF = path.join(TMP, "conf");
fs.mkdirSync(path.join(CONF, "rules"), { recursive: true });
for (const f of ["interview.md", "handoff.md", "korean-document.md", "git-commit.md"]) fs.writeFileSync(path.join(CONF, "rules", f), "전역");

let n = 0;
function project(files) {
  const dir = path.join(TMP, `p${n++}`);
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, ".claude", "rules", f)), { recursive: true });
    fs.writeFileSync(path.join(dir, ".claude", "rules", f), "사본");
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function run(dir, { viaEnv = true } = {}) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: CONF };
  if (viaEnv) env.CLAUDE_PROJECT_DIR = dir; else delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync("node", [HOOK], { input: JSON.stringify({ cwd: dir }), encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test("같은 이름 둘과 옛 이름 하나를 모두 찾고 프로젝트 고유 파일은 건너뜀", () => {
  const dir = project(["deep-interview.md", "handoff.md", "git-commit.md", "document-style.md", "api-test-inputs.md"]);
  const out = run(dir);
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  for (const f of ["deep-interview.md", "handoff.md", "git-commit.md"]) assert.match(ctx, new RegExp(f.replace(".", "\\.")));
  assert.doesNotMatch(ctx, /document-style\.md|api-test-inputs\.md/);
  assert.match(ctx, /deep-interview\.md → 전역 .*interview\.md \(옛 이름\)/);
  assert.match(out.systemMessage, /사본 3개/);
});

test(".claude/rules 안의 하위 폴더에 둔 사본도 찾음", () => {
  const out = run(project(["sub/handoff.md"]));
  assert.match(out.hookSpecificOutput.additionalContext, /sub\/handoff\.md/);
});

test("사본이 없으면 아무것도 내지 않음", () => {
  assert.equal(run(project(["document-style.md"])), null);
});

test("rules 폴더가 없어도 아무것도 내지 않음", () => {
  const dir = path.join(TMP, "empty");
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(run(dir), null);
});

test("CLAUDE_PROJECT_DIR 이 없으면 입력의 cwd 로 검사", () => {
  const out = run(project(["interview.md"]), { viaEnv: false });
  assert.match(out.hookSpecificOutput.additionalContext, /interview\.md/);
});

test("하위 폴더에서 연 세션도 상위 폴더의 사본을 찾음(Claude Code 가 상위 폴더의 rules 도 실음)", () => {
  const dir = project(["interview.md", "handoff.md"]);
  const deep = path.join(dir, "web", "src");
  fs.mkdirSync(deep, { recursive: true });
  for (const viaEnv of [true, false]) {
    const out = run(deep, { viaEnv });
    assert.match(out.systemMessage, /사본 2개/);
    assert.match(out.hookSpecificOutput.additionalContext, new RegExp(`${dir}/\\.claude/rules/interview\\.md`));
  }
});

test("홈 폴더의 .claude/rules 는 전역 규칙이므로 사본으로 보지 않음", () => {
  const home = path.join(TMP, "home");
  fs.mkdirSync(path.join(home, ".claude", "rules"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "rules", "interview.md"), "전역");
  const proj = path.join(home, "workspace", "p");
  fs.mkdirSync(proj, { recursive: true });
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: CONF, CLAUDE_PROJECT_DIR: proj };
  const r = spawnSync("node", [HOOK], { input: "{}", encoding: "utf8", env });
  assert.equal(r.stdout.trim(), "");
});

test("전역 폴더 자신은 사본으로 보지 않음", () => {
  // 프로젝트 rules 가 전역 rules 와 같은 경로인 경우(설정 폴더 안에 .claude/rules 를 둔 구성)
  const conf2 = path.join(TMP, "conf2");
  fs.mkdirSync(path.join(conf2, ".claude", "rules"), { recursive: true });
  fs.writeFileSync(path.join(conf2, ".claude", "rules", "interview.md"), "전역");
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(conf2, ".claude"), CLAUDE_PROJECT_DIR: conf2 };
  const r = spawnSync("node", [HOOK], { input: "{}", encoding: "utf8", env });
  assert.equal(r.stdout.trim(), "");
});

function nested(rel, file = "handoff.md") {
  const dir = project([]);
  const rules = path.join(dir, rel, ".claude", "rules");
  fs.mkdirSync(rules, { recursive: true });
  fs.writeFileSync(path.join(rules, file), "사본");
  return { dir, file: path.join(rules, file) };
}

test("하위 폴더의 .claude/rules 사본도 찾음(깊이 3)", () => {
  const { dir, file } = nested("library/books-0101/list-wt", "deep-interview.md");
  for (const viaEnv of [true, false]) {
    const out = run(dir, { viaEnv });
    assert.match(out.systemMessage, /사본 1개/);
    assert.ok(out.hookSpecificOutput.additionalContext.includes(`${file} → 전역 ${path.join(CONF, "rules", "interview.md")} (옛 이름) (하위 폴더`));
  }
});

test("숨은 폴더와 node_modules 아래 사본은 보지 않음", () => {
  const dir = project([]);
  for (const rel of [".claude/worktrees/agent-x", "node_modules/pkg", "web/.cache/x"]) {
    fs.mkdirSync(path.join(dir, rel, ".claude", "rules"), { recursive: true });
    fs.writeFileSync(path.join(dir, rel, ".claude", "rules", "handoff.md"), "사본");
  }
  assert.equal(run(dir), null);
});

test("하위 폴더는 깊이 6까지 보고 7부터는 보지 않음", () => {
  assert.match(run(nested("d1/d2/d3/d4/d5/d6").dir).systemMessage, /사본 1개/);
  assert.equal(run(nested("d1/d2/d3/d4/d5/d6/d7").dir), null);
});

test("시간 상한에 닿으면 훑기를 멈추고 다 보지 못했다고 알림", () => {
  const { dir, file } = nested("a/b");
  const full = findCopiesDown(dir, path.join(CONF, "rules"));
  assert.deepEqual([full.cut, full.hits.map((h) => h.file)], [false, [file]]);
  const cut = findCopiesDown(dir, path.join(CONF, "rules"), { budgetMs: -1 });
  assert.deepEqual([cut.cut, cut.hits.length], [true, 0]);
});

test("홈 폴더에서 연 세션은 하위 폴더를 훑지 않음", () => {
  const home = path.join(TMP, "home2");
  const rules = path.join(home, "workspace", "p", ".claude", "rules");
  fs.mkdirSync(rules, { recursive: true });
  fs.writeFileSync(path.join(rules, "handoff.md"), "사본");
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: CONF, CLAUDE_PROJECT_DIR: home };
  const r = spawnSync("node", [HOOK], { input: "{}", encoding: "utf8", env });
  assert.equal(r.stdout.trim(), "");
  env.CLAUDE_PROJECT_DIR = path.join(home, "workspace");
  assert.match(spawnSync("node", [HOOK], { input: "{}", encoding: "utf8", env }).stdout, /사본 1개/);
});
