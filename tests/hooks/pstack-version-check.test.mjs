// node --test tests/hooks/pstack-version-check.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/pstack-version-check.mjs", import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pstack-version-check-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const TEXT = "swarm";
const BASE = { plugin: "pstack@cursor-plugins", version: "0.15.36", commit: OLD,
  watched: [{ path: "skills/swarm/SKILL.md", sha256: crypto.createHash("sha256").update(TEXT).digest("hex") }] };
/** 설치 기록 한 줄. text 는 깔린 폴더에 든 지켜보는 글이고, 주지 않으면 파일이 없다. */
function record(version, gitCommitSha, text) {
  const installPath = fs.mkdtempSync(path.join(TMP, "pstack-"));
  if (text !== undefined) {
    fs.mkdirSync(path.join(installPath, "skills/swarm"), { recursive: true });
    fs.writeFileSync(path.join(installPath, "skills/swarm/SKILL.md"), text);
  }
  return { scope: "user", version, gitCommitSha, installPath };
}

let n = 0;
/** 파일 내용을 문자열로 주면 그대로 쓰고, undefined 면 만들지 않는다. */
function run({ base = BASE, installed = [record("0.15.36", OLD)], records, input = { source: "startup" } } = {}) {
  const conf = path.join(TMP, `c${n++}`);
  const write = (rel, data) => {
    if (data === undefined) return;
    fs.mkdirSync(path.dirname(path.join(conf, rel)), { recursive: true });
    fs.writeFileSync(path.join(conf, rel), typeof data === "string" ? data : JSON.stringify(data));
  };
  write("policy/pstack-baseline.json", base === null ? undefined : base);
  write("plugins/installed_plugins.json", records === null ? undefined : records ?? { version: 2, plugins: { "pstack@cursor-plugins": installed } });
  const r = spawnSync("node", [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: conf } });
  assert.equal(r.status, 0, r.stderr);
  return { conf, out: r.stdout ? JSON.parse(r.stdout) : null };
}

test("버전과 커밋이 같으면 아무것도 내지 않음", () => {
  assert.equal(run().out, null);
});

test("버전이 다르면 사용자와 모델에게 두 버전과 다시 설치하는 길을 알리고, 모델에게는 규칙을 고치지 말라고 알림", () => {
  const { out } = run({ installed: [record("0.15.51", NEW)] });
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  for (const text of [out.systemMessage, ctx]) {
    assert.match(text, /0\.15\.51 \(bbbbbbbbbbbb\)/);
    assert.match(text, /0\.15\.36 \(aaaaaaaaaaaa\)/);
    assert.match(text, /새 버전을 받아 다시 설치하거나/);
    assert.match(text, /관리자에게/);
  }
  assert.match(out.systemMessage, /npx --allow-git=all github:hiy2259\/pstack-development-environment/);
  assert.match(ctx, /규칙과 설정은 고치지 말고 사용자에게 알리기만 합니다/);
});

test("같은 버전을 다른 날 깔아 커밋만 다르거나 커밋 기록이 없으면 아무것도 내지 않음", () => {
  assert.equal(run({ installed: [record("0.15.36", NEW, TEXT)] }).out, null);
  assert.equal(run({ installed: [record("0.15.36", undefined, TEXT)] }).out, null);
});

test("버전은 같아도 커밋과 지켜보는 글이 다르거나 그 글이 없으면 알림", () => {
  assert.match(run({ installed: [record("0.15.36", NEW, "swarm 2")] }).out.systemMessage, /bbbbbbbbbbbb/);
  assert.match(run({ installed: [record("0.15.36", NEW)] }).out.systemMessage, /맞춰 둔 버전과 다릅니다/);
  assert.match(run({ installed: [record("0.15.36", undefined, "swarm 2")] }).out.systemMessage, /커밋 모름/);
});

test("버전이 다르면 지켜보는 글이 같아도 알림", () => {
  assert.match(run({ installed: [record("0.15.51", NEW, TEXT)] }).out.systemMessage, /0\.15\.51/);
});

test("여러 범위에 깔려 있으면 기준과 다른 것을 알림", () => {
  assert.match(run({ installed: [record("0.15.36", OLD), record("0.15.51", NEW)] }).out.systemMessage, /0\.15\.51/);
});

test("프로젝트 폴더가 없어진 설치 기록은 견주지 않음", () => {
  const other = { ...record("0.15.51", NEW), scope: "project" };
  const gone = { ...other, projectPath: path.join(TMP, "gone") };
  assert.equal(run({ installed: [record("0.15.36", OLD), gone] }).out, null);
  assert.equal(run({ installed: [gone] }).out, null);
  assert.match(run({ installed: [gone, { ...other, projectPath: TMP }] }).out.systemMessage, /0\.15\.51/);
});

test("압축 직후에는 다시 알리지 않고, 이어 연 세션과 입력이 없는 때는 알림", () => {
  const installed = [record("0.15.51", NEW)];
  assert.equal(run({ installed, input: { source: "compact" } }).out, null);
  assert.ok(run({ installed, input: { source: "resume" } }).out);
  assert.ok(run({ installed, input: "" }).out);
});

test("pstack 이 없거나 기준 파일이나 설치 기록이 없으면 아무것도 내지 않음", () => {
  assert.equal(run({ records: { version: 2, plugins: {} } }).out, null);
  assert.equal(run({ records: null }).out, null);
  assert.equal(run({ base: null, installed: [record("0.15.51", NEW)] }).out, null);
});

test("기준 파일이나 설치 기록이 깨졌으면 견주지 못했다고 알림", () => {
  assert.match(run({ base: "{" }).out.systemMessage, /견주지 못했습니다/);
  assert.match(run({ records: { version: 3 } }).out.systemMessage, /견주지 못했습니다/);
});
