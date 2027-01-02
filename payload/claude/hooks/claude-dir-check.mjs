#!/usr/bin/env node
/**
 * SessionStart 훅 — 설치한 개발 환경의 파일이 설치한 뒤 바뀌었거나 없어졌으면 알린다.
 *
 * 설정 폴더의 수정을 막는 훅이 놓친 변경(스크립트가 쓴 것, 사람이 고친 것)도 PC 마다 다른 환경이 되므로, 세션을 열 때
 * 설치 기록(.devkit-setup/installed.json)의 해시와 견준다. 고치지 않고 알리기만 한다. 되돌릴지는 사람이 정한다.
 * 사람이 --keep 으로 그대로 두기로 한 파일은 설치 기록의 files 에 없으므로 알리지 않는다.
 *
 * 출력: 모델에게 additionalContext, 사용자에게 systemMessage. 바뀐 것이 없거나, 설치하지 않았거나, 설치가 끝나지 않았거나, 기록을
 * 읽지 못하면 아무것도 내지 않는다. 압축 직후(source 가 compact)에도 다시 알리지 않는다.
 * 알려진 한계: 설치기가 넣지 않은 개인 설정과 settings.json 은 견주지 않는다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const COMMAND = "npx --allow-git=all github:hiy2259/pstack-development-environment";
const SHOWN = 10; // 이름을 적을 파일 수. 나머지는 수만 적는다

/** 설치 기록과 다른 파일. 읽지 못한 파일은 없어진 것으로 본다. */
function differences() {
  const record = JSON.parse(fs.readFileSync(path.join(ROOT, ".devkit-setup", "installed.json"), "utf8"));
  const changed = [], missing = [];
  if (record.schema !== 1 || record.finished !== true) return { changed, missing };
  for (const [rel, entry] of Object.entries(record.files)) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(ROOT, rel)); } catch { missing.push(rel); continue; }
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== entry.sha256) changed.push(rel);
  }
  return { changed, missing };
}

const names = (list) => list.slice(0, SHOWN).join(", ") + (list.length > SHOWN ? ` 외 ${list.length - SHOWN}개` : "");

function main() {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { /* 입력이 없어도 견준다 */ }
  if (input.source === "compact") return;
  let found;
  try { found = differences(); } catch { return; }
  const { changed, missing } = found;
  if (!changed.length && !missing.length) return;
  const what = [changed.length && `설치한 뒤 바뀐 파일 ${changed.length}개(${names(changed)})`, missing.length && `없어진 파일 ${missing.length}개(${names(missing)})`].filter(Boolean).join(", ");
  const how = [
    changed.length && `바뀐 파일을 되돌리려면 터미널에서 ${COMMAND} --replace ${changed[0]} 처럼 파일마다 --replace 를 붙여 실행하고, 그대로 쓰려면 --replace 대신 --keep 을 붙입니다.`,
    missing.length && `없어진 파일은 ${COMMAND} 를 다시 실행하면 돌아옵니다.`,
    "새 버전이 나와 있으면 이 명령은 개발 환경 전체를 새 버전으로 업데이트합니다.",
  ].filter(Boolean).join(" ");
  process.stdout.write(JSON.stringify({
    systemMessage: `설정 폴더의 개발 환경이 설치한 것과 다릅니다. ${what}. ${how}`,
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: `[claude-dir-check] ${ROOT} 의 개발 환경이 설치한 것과 다릅니다. ${what}.\n${how}\n이 파일들을 고치거나 위 명령을 스스로 실행하지 않습니다. 사용자에게 알리고, 어떻게 할지는 사용자가 정합니다.`,
    },
  }));
}

main();
