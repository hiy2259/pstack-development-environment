# agent-roles.md 참고 문서
이 파일은 `~/.claude/rules/agent-roles.md` 에서 옮긴 내용이다. 규칙 파일과 함께 `~/.claude/policy/agent-roles.json` 에서 만든다(`python3 ~/.claude/helpers/agent_policy.py render`). 사용자가 2026. 12. 21.에 정했다. 규칙 파일과 이 파일이 다르면 규칙 파일을 따른다.

## 예외
- pstack 담당(`pstack:` 으로 시작하는 종류)은 역할 줄이 없으면 `pstack-models.md`(이 정책에서 만든 사본)의 값으로 띄운다. 다만 호출에 model 이 없거나 정책에 없는 모델과 effort 조합이면 막힌다. model 이 없으면 담당 정의의 model 줄이 쓰이는데, 그 줄은 Claude Code 가 모르는 Cursor 이름일 수 있기 때문이다. web-fetch, claude-code-guide, statusline-setup, fork 담당은 각자 정의된 모델로 돈다. `claude -p` 세션에서는 훅이 아무것도 하지 않는다.
- 검증 역할(관문 검증, interrogate)은 지난 관문에서 찾은 결함을 다시 심어, 바꾸기 전과 같은 수 이상을 잡는다고 증명한 뒤에만 낮춘다. 후보 표시가 있는 역할은 표본 대조로 증명한 뒤에 낮춘다. 대조와 사실 확인, 탐색과 조사, 한국어 점검은 2026. 12. 21. 견주기에서 Opus 와 같은 수를 찾아 Sonnet 으로 낮췄다.

## 프로젝트 설정
- 프로젝트마다 다르게 둘 값은 `<프로젝트>/.claude/agent-roles.json` 에 적는다. 적은 역할만 전역 값을 덮고, 전역에 없는 이름이면 그 프로젝트의 새 역할이 된다. 이 파일은 프로젝트 지침이므로 프로젝트 세션에서 고쳐도 된다.
- 모델은 haiku, sonnet, opus 가운데 하나를 적고, effort 는 low, medium, high, xhigh 가운데에서 목록으로 적는다. max 는 적을 수 없다. 관문 검증, interrogate 는 프로젝트에서 낮출 수 없고 올리는 것만 된다.
- pstack 담당은 역할 줄을 적었을 때만 프로젝트 값을 따른다. 역할 줄이 없으면 전역 `pstack-models.md` 대로 돈다.
- 지금 적용되는 값과 출처는 `python3 ~/.claude/helpers/agent_policy.py show --project <프로젝트 폴더>` 로 보고, 고친 뒤에는 `check --project <프로젝트 폴더>` 로 검사한다.

```json
{"roles": [
  {"name": "탐색과 조사", "model": "sonnet", "effort": ["high"], "why": "이 프로젝트는 문서만 찾아 읽는다"},
  {"name": "화면 캡처 정리", "does": "캡처를 정해진 표로 옮긴다", "model": "haiku"}
]}
```
