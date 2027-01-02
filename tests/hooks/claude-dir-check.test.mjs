// node --test tests/hooks/claude-dir-check.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/claude-dir-check.mjs", import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "claude-dir-check-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// 규칙 파일 n 개를 설치한 설정 폴더
let count = 0;
function installed(n = 3, over = {}) {
  const root = path.join(TMP, `c${count++}`), files = {};
  fs.mkdirSync(path.join(root, "rules"), { recursive: true });
  fs.mkdirSync(path.join(root, ".devkit-setup"));
  for (let i = 0; i < n; i++) {
    fs.writeFileSync(path.join(root, `rules/${i}.md`), `규칙 ${i}\n`);
    files[`rules/${i}.md`] = { origin: "created", sha256: crypto.createHash("sha256").update(`규칙 ${i}\n`).digest("hex") };
  }
  fs.writeFileSync(path.join(root, ".devkit-setup/installed.json"), typeof over === "string" ? over : JSON.stringify({ schema: 1, finished: true, files, kept: {}, ...over }));
  return root;
}
function run(root, source = "startup") {
  const r = spawnSync("node", [HOOK], { input: JSON.stringify({ hook_event_name: "SessionStart", source }), encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: root }, timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test("바뀐 파일과 없어진 파일의 이름, 되돌리는 명령을 사용자와 모델에게 알림", () => {
  const root = installed();
  fs.appendFileSync(path.join(root, "rules/0.md"), "더한 줄\n");
  fs.rmSync(path.join(root, "rules/2.md"));
  const out = run(root);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  for (const text of [out.systemMessage, out.hookSpecificOutput.additionalContext]) {
    assert.match(text, /바뀐 파일 1개\(rules\/0\.md\), 없어진 파일 1개\(rules\/2\.md\)/);
    assert.match(text, /npx --allow-git=all \S+ --replace rules\/0\.md/);
    assert.doesNotMatch(text, /rules\/1\.md/);
  }
  assert.match(out.hookSpecificOutput.additionalContext, /스스로 실행하지 않습니다/);
});

test("되돌리는 명령이 새 버전이 있으면 전체를 업데이트한다고 알림", () => {
  for (const harm of [(root) => fs.appendFileSync(path.join(root, "rules/0.md"), "x"), (root) => fs.rmSync(path.join(root, "rules/0.md"))]) {
    const root = installed();
    harm(root);
    const out = run(root);
    for (const text of [out.systemMessage, out.hookSpecificOutput.additionalContext]) assert.match(text, /새 버전이 나와 있으면 이 명령은 개발 환경 전체를 새 버전으로 업데이트합니다/);
  }
});

test("많이 바뀌었으면 이름은 10개만 적고 나머지는 수를 적음", () => {
  const root = installed(13);
  for (let i = 0; i < 13; i++) fs.appendFileSync(path.join(root, `rules/${i}.md`), "x");
  assert.match(run(root).systemMessage, /바뀐 파일 13개\(.* 외 3개\)/);
});

test("압축 직후에는 다시 알리지 않고, 이어서 연 세션에는 알림", () => {
  const root = installed();
  fs.appendFileSync(path.join(root, "rules/0.md"), "x");
  assert.equal(run(root, "compact"), null);
  assert.notEqual(run(root, "resume"), null);
});

test("설치기가 읽는 대로, 형식 번호가 같으면 다른 칸이 없거나 모르는 칸이 있어도 견줌", () => {
  const files = { "rules/9.md": { origin: "created", sha256: "x" } };
  for (const over of [{ kept: undefined, files }, { files, "나중에 생긴 칸": {} }]) assert.match(run(installed(3, over)).systemMessage, /없어진 파일 1개\(rules\/9\.md\)/);
});

for (const [name, root] of Object.entries({
  "files 칸이 없음(빈 값으로 읽음)": () => installed(3, { files: undefined }),
  "finished 칸이 없음(끝나지 않은 것으로 읽음)": () => installed(3, { finished: undefined, files: { "rules/9.md": { sha256: "x" } } }),
  "바뀐 것이 없음": () => installed(),
  "설치하지 않음": () => path.join(TMP, "없는-폴더"),
  "기록이 깨짐": () => installed(3, "{"),
  "기록의 칸이 없음": () => installed(3, "{}"),
  "모르는 형식": () => installed(3, { schema: 2, files: { "rules/9.md": { sha256: "x" } } }),
  "설치가 끝나지 않음": () => installed(3, { finished: false, files: { "rules/9.md": { sha256: "x" } } }),
})) test(`조용함: ${name}`, () => assert.equal(run(root()), null));
