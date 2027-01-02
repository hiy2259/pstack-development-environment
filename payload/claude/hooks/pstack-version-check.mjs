#!/usr/bin/env node
/**
 * SessionStart 훅 — 설치된 pstack 이 맞춰 둔 기준(~/.claude/policy/pstack-baseline.json)과 다르면 알린다.
 *
 * 우리 규칙과 역할 정책은 pstack 의 특정 버전에 맞춰 썼다. pstack 만 올라가면 역할 이름이나 플레이북이 달라져도 아무 표시가
 * 나지 않는다. 이 훅은 달라졌다는 사실만 알린다. 규칙을 새 버전에 맞추는 일은 패키지를 만드는 쪽이 한다.
 * 「같음」의 뜻은 이렇다. 버전이 같고, 커밋이 같거나 기준 파일의 watched 글이 모두 같으면 같다.
 * 프로젝트 폴더가 없어진 설치 기록은 어느 세션도 불러오지 않으므로 견주지 않고, 그런 기록만 있으면 pstack 이 없는 것으로 본다.
 * 다른 프로그램을 띄우지 않고 기준 파일과 plugins/installed_plugins.json 만 읽는다. 버전이 같고 커밋만 다를 때만 깔린 글도 읽는다.
 *
 * 출력: 모델에게 additionalContext, 사용자에게 systemMessage. 기준과 같거나, pstack 이 없거나, 기준 파일이 없으면 아무것도
 * 내지 않는다. 압축 직후(source 가 compact)에도 다시 알리지 않는다. 파일이 있는데 읽지 못하면 견주지 못했다고 알린다.
 * 시험: 이 설치기의 저장소에서 node --test tests/hooks/pstack-version-check.test.mjs (설치되지 않는다)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");

const readJson = (...rel) => JSON.parse(fs.readFileSync(path.join(HOME, ...rel), "utf8"));
const show = (version, commit) => `${version} (${commit ? commit.slice(0, 12) : "커밋 모름"})`;

const sha256 = (file) => (fs.existsSync(file) ? crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null);
const isMatched = (base, r) => r.version === base.version
  && (r.gitCommitSha === base.commit || base.watched.every((w) => sha256(path.join(r.installPath, w.path)) === w.sha256));
const isGone = (r) => r.projectPath && !fs.statSync(r.projectPath, { throwIfNoEntry: false })?.isDirectory();

function difference() {
  const base = readJson("policy", "pstack-baseline.json");
  const records = readJson("plugins", "installed_plugins.json").plugins[base.plugin] || [];
  // 여러 범위에 깔려 있으면 기준과 다른 것을 고른다
  const other = records.find((r) => !isGone(r) && !isMatched(base, r));
  return other && `설치된 pstack 이 맞춰 둔 버전과 다릅니다. 설치된 버전 ${show(other.version, other.gitCommitSha)}, 맞춰 둔 버전 ${show(base.version, base.commit)}.`;
}

function main() {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { /* 입력이 없어도 견준다 */ }
  if (input.source === "compact") return;
  let found;
  try {
    found = difference();
  } catch (e) {
    if (e.code === "ENOENT") return;
    found = `설치된 pstack 이 맞춰 둔 버전과 같은지 견주지 못했습니다(${e.message}).`;
  }
  if (!found) return;
  process.stdout.write(JSON.stringify({
    systemMessage: `${found} 새 버전을 받아 다시 설치하거나(npx --allow-git=all github:hiy2259/pstack-development-environment) 패키지 관리자에게 알립니다.`,
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: [
        `[pstack-version-check] ${found}`,
        "우리 규칙과 역할 정책이 새 버전과 어긋날 수 있습니다. 패키지 저장소에서 새 버전을 받아 다시 설치하거나 패키지 관리자에게 알리라고 사용자에게 전합니다.",
        "규칙과 설정은 고치지 말고 사용자에게 알리기만 합니다.",
      ].join("\n"),
    },
  }));
}

main();
