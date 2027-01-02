// node --test tests/hooks/new-version-check.test.mjs
// 원격 대신 이 PC 안의 임시 서버를 읽는다. 인터넷은 쓰지 않는다.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/new-version-check.mjs", import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "new-version-check-"));
const servers = [];
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } fs.rmSync(TMP, { recursive: true, force: true }); });

const HOUR = 3600_000;
const release = (content, date, changes, required = false) => ({ content, date, changes, required });
const FIRST = release("aaa", "2027-01-01", ["첫 버전"]);
const SECOND = release("bbb", "2027-01-05", ["질문 규칙을 짧게 줄임", "상태줄의 오류를 고침"]);
const URGENT = release("ccc", "2027-01-09", ["삭제를 막는 훅의 결함을 고침"], true);
const THIRD = release("ddd", "2027-01-12", ["새 가이드를 더함"]);

/** 요청마다 answer 를 부르는 서버. 받은 요청은 asked 에 쌓인다. answer 가 글이나 목록이면 그대로 답한다. */
async function serve(answer) {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      asked.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (typeof answer === "function") answer(res);
      else res.end(typeof answer === "string" ? answer : JSON.stringify(answer));
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/releases.json`, asked };
}

let n = 0;
/** 이 버전을 설치한 PC. null 이면 설치한 기록이 없다. */
function pc(installed = FIRST) {
  const conf = path.join(TMP, `c${n++}`);
  const state = path.join(conf, "devkit/update-check.json");
  fs.mkdirSync(path.join(conf, ".devkit-setup"), { recursive: true });
  const install = (r) => fs.writeFileSync(path.join(conf, ".devkit-setup/installed.json"), JSON.stringify({ version: `날짜: ${r.date}\n내용: ${r.content}\npstack: 1\n` }));
  if (installed) install(installed);
  return {
    conf, install, state,
    /** 마지막으로 확인한 때를 이만큼 앞으로 옮긴다. */
    wait(ms) { const now = JSON.parse(fs.readFileSync(state, "utf8")); fs.writeFileSync(state, JSON.stringify({ ...now, checked: now.checked - ms })); },
    async open(source, input = { source: "startup" }) {
      const child = spawn("node", [HOOK], { env: { ...process.env, CLAUDE_CONFIG_DIR: conf, DEVKIT_RELEASES: source } });
      const out = { stdout: "", stderr: "" };
      for (const k of ["stdout", "stderr"]) child[k].setEncoding("utf8").on("data", (d) => { out[k] += d; });
      child.stdin.end(JSON.stringify(input));
      const code = await new Promise((resolve) => child.on("close", resolve));
      assert.deepEqual([code, out.stderr], [0, ""]);
      return out.stdout ? JSON.parse(out.stdout) : null;
    },
  };
}

test("새 버전이 있으면 바뀐 내용과 받는 명령을 사용자와 모델에게 알리고, 모델에게는 스스로 실행하지 말라고 한다", async () => {
  const out = await pc().open((await serve([SECOND, FIRST])).url);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  for (const text of [out.systemMessage, out.hookSpecificOutput.additionalContext]) {
    assert.match(text, /새 버전이 있습니다\(2027-01-05\)\. 바뀐 내용: 질문 규칙을 짧게 줄임 \/ 상태줄의 오류를 고침/);
    assert.match(text, /npx --allow-git=all github:hiy2259\/pstack-development-environment update/);
  }
  assert.match(out.systemMessage, /세션을 닫고/);
  assert.match(out.hookSpecificOutput.additionalContext, /스스로 실행하지 않는다/);
});

test("새 버전이 없으면 아무것도 알리지 않는다", async () => {
  assert.equal(await pc(SECOND).open((await serve([SECOND, FIRST])).url), null);
});

test("같은 날 두 번째 세션에서는 확인하지도 알리지도 않고, 다음 날에는 다시 알린다", async () => {
  const remote = await serve([SECOND, FIRST]), me = pc();
  assert.ok(await me.open(remote.url));
  assert.equal(await me.open(remote.url), null);
  assert.equal(remote.asked.length, 1);
  me.wait(24 * HOUR);
  assert.ok(await me.open(remote.url));
  assert.equal(remote.asked.length, 2);
});

test("꼭 받아야 하는 업데이트는 받을 때까지 세션을 열 때마다 알리고, 확인은 하루에 한 번만 한다", async () => {
  const remote = await serve([URGENT, SECOND, FIRST]), me = pc();
  for (let i = 0; i < 3; i++) {
    assert.match((await me.open(remote.url)).systemMessage, /꼭 받아야 하는 업데이트가 있습니다\(2027-01-09\)\. 바뀐 내용: 삭제를 막는 훅의 결함을 고침 \/ 질문 규칙을 짧게 줄임 \/ 그 밖에 1가지/);
  }
  assert.equal(remote.asked.length, 1);
  me.install(URGENT);
  assert.equal(await me.open(remote.url), null);
});

test("꼭 받아야 하는 업데이트 뒤에 다른 버전이 더 나왔어도 놓치지 않고, 이미 받았으면 꼭 받으라고 하지 않는다", async () => {
  const remote = await serve([THIRD, URGENT, SECOND, FIRST]);
  assert.match((await pc(SECOND).open(remote.url)).systemMessage, /꼭 받아야 하는 업데이트가 있습니다\(2027-01-12\)\. 바뀐 내용: 삭제를 막는 훅의 결함을 고침 \/ 새 가이드를 더함\n/);
  assert.match((await pc(URGENT).open(remote.url)).systemMessage, /새 버전이 있습니다\(2027-01-12\)\. 바뀐 내용: 새 가이드를 더함\n/);
});

test("연결되지 않으면 알리지 않고, 한 시간이 지난 뒤에 다시 확인한다", async () => {
  const remote = await serve([SECOND, FIRST]), me = pc();
  assert.equal(await me.open("http://127.0.0.1:1/releases.json"), null);
  assert.equal(await me.open(remote.url), null);
  assert.equal(remote.asked.length, 0);
  me.wait(HOUR);
  assert.ok(await me.open(remote.url));
});

test("연결되지 않아도 앞서 받아 둔 꼭 받아야 하는 업데이트는 알리고, 그렇지 않은 새 버전은 알리지 않는다", async () => {
  for (const [latest, tells] of [[URGENT, true], [SECOND, false]]) {
    const me = pc();
    await me.open((await serve([latest, FIRST])).url);
    me.wait(24 * HOUR);
    assert.equal(Boolean(await me.open("http://127.0.0.1:1/releases.json")), tells);
  }
});

test("응답이 없거나 끝나지 않는 주소에서도 몇 초 안에 끝난다", async () => {
  for (const answer of [() => {}, (res) => { res.write("[{"); setInterval(() => res.write(" "), 200).unref(); }]) {
    const remote = await serve(answer), start = Date.now();
    assert.equal(await pc().open(remote.url), null);
    const took = Date.now() - start;
    assert.ok(took >= 2900 && took < 6000, `${took}ms`);
    assert.equal(remote.asked.length, 1);
  }
});

test("원격의 파일이 깨졌거나 모양이 다르거나 없으면 알리지 않는다", async () => {
  const missing = (res) => { res.statusCode = 404; res.end(JSON.stringify([SECOND, FIRST])); };
  for (const answer of ["", "[{", "{}", "[]", "null", "<html>", [{ ...SECOND, changes: "글" }], [{ ...SECOND, required: "yes" }], [{ ...SECOND, changes: [1] }], [SECOND, null], missing]) {
    assert.equal(await pc().open((await serve(answer)).url), null, JSON.stringify(answer));
  }
});

test("앞서 적어 둔 파일이 깨졌으면 처음처럼 확인한다", async () => {
  const remote = await serve([SECOND, FIRST]);
  for (const text of ["", "{}", "[]", JSON.stringify({ checked: Date.now(), ok: true, releases: [1] })]) {
    const me = pc();
    fs.mkdirSync(path.dirname(me.state));
    fs.writeFileSync(me.state, text);
    assert.ok(await me.open(remote.url), text);
  }
});

test("압축 직후에는 확인하지도 알리지도 않고, 이어 연 세션에서는 알린다", async () => {
  const remote = await serve([URGENT, FIRST]), me = pc();
  assert.equal(await me.open(remote.url, { source: "compact" }), null);
  assert.equal(remote.asked.length, 0);
  assert.ok(await me.open(remote.url, { source: "resume" }));
  assert.equal(await me.open(remote.url, { source: "compact" }), null);
});

test("설치한 기록이 없으면 확인하지 않는다", async () => {
  const remote = await serve([SECOND, FIRST]);
  assert.equal(await pc(null).open(remote.url), null);
  assert.equal(remote.asked.length, 0);
});

test("목록에 없는 버전이면 그 날짜부터 나온 것만 새 버전으로 본다", async () => {
  const remote = await serve([SECOND, FIRST]);
  assert.ok(await pc(release("zzz", "2027-01-03", [])).open(remote.url));
  assert.equal(await pc(release("zzz", "2027-01-06", [])).open(remote.url), null);
});

test("원격으로 보내는 것은 파일을 읽는 요청 하나이고 PC 나 사용자를 알 수 있는 값이 없다", async () => {
  const remote = await serve([SECOND, FIRST]), me = pc();
  await me.open(remote.url);
  assert.equal(remote.asked.length, 1);
  const [{ method, url, headers, body }] = remote.asked;
  assert.deepEqual([method, url, body], ["GET", "/releases.json", ""]);
  assert.deepEqual(Object.keys(headers).filter((h) => !["host", "connection", "accept", "accept-language", "accept-encoding", "sec-fetch-mode"].includes(h)), ["user-agent"]);
  assert.equal(headers["user-agent"], "node");
  const sent = JSON.stringify(remote.asked);
  for (const mine of [os.hostname(), os.userInfo().username, os.homedir(), me.conf, FIRST.content]) assert.ok(!sent.includes(mine), mine);
});

test("바뀐 내용은 한 줄로 만들고 길면 자른다", async () => {
  const out = await pc().open((await serve([release("bbb", "2027-01-05", [`앞\n\u001b[31m뒤 ${"가".repeat(1000)}`]), FIRST])).url);
  const said = out.systemMessage.split("\n");
  assert.equal(said.length, 2);
  assert.match(said[0], /바뀐 내용: 앞 \[31m뒤 가+$/);
  assert.ok(said[0].length < 300);
});
