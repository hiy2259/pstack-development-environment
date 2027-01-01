# 서브에이전트 역할 정책

이 파일은 `~/.claude/policy/agent-roles.json` 에서 만든다(`python3 ~/.claude/helpers/agent_policy.py render`). 값을 바꾸려면 정책 파일을 고치고 다시 만든다. 예외, 검증 역할을 낮추는 조건, 프로젝트마다 값을 바꾸는 법은 `~/.claude/guides/agent-roles.md` 에 있다.

- Agent 도구로 담당을 띄울 때는 지시문의 처음 15줄 안에 `역할: <이름>` 줄을 둔다. 스킬이 첫 줄을 정해 두었으면(pstack 의 `worker.md` 줄 등) 그 줄을 첫 줄로 두고 역할 줄은 그다음에 둔다. 이름은 아래 표나 프로젝트 설정에 있는 것을 그대로 쓴다.
- 전역 훅 `~/.claude/hooks/agent-role-policy.mjs` 가 그 역할의 모델과 effort 를 정책 값으로 바꿔 넣는다. 호출에 model 과 effort 를 적지 않아도 된다. 적은 effort 는 표의 그 역할 칸에 있는 값일 때만 그대로 돌고, 아니면 칸의 첫 값으로 바뀐다. 역할 줄이 없거나 정책에 없는 이름이면 호출이 막힌다.
- 「개발」의 기본은 xhigh 다. 한두 곳을 정해진 대로 고치는 단순한 일은 effort 에 medium 을, 그 밖에 판단이 적은 일은 high 를 적어 띄운다.
- 원칙: 판단의 무게로 나눈다. 판단이 핵심인 역할은 Opus, 기계적인 역할은 Sonnet·Haiku. 중간 역할과 검증 역할은 표본 대조나 결함 목록 재심기로 같은 품질을 증명한 뒤에만 낮춘다.

| 역할 | 하는 일 | 모델 | effort |
|---|---|---|---|
| 개발 | 코드 작성과 고침, 시험 작성 | Opus | xhigh, high, medium |
| 판단 글쓰기 | 설계 판단, 원인 종합, 설명, 계획 | Opus | xhigh |
| 설계 겨루기 | arena 주자와 심판 | Opus | high, xhigh |
| 관문 검증 | 관문 검증자(pstack-verification.md 2절) | Opus | xhigh |
| interrogate | interrogate 공격자 | Opus | high, xhigh |
| 대조와 사실 확인 | 문서를 코드나 정본과 대조, AI 결정 대조의 판단 부분, 옮기면서 무엇을 넣고 뺄지 판단하는 일 | Sonnet | xhigh |
| 탐색과 조사 | 파일과 기록을 찾아 읽고 사실을 정리 | Sonnet | high |
| 한국어 점검 | 사람에게 내는 문서의 점검 담당(korean-document.md) | Sonnet | xhigh |
| 기계적 정리 | 판단 없이 표나 목록 옮기기, 집계, 형식 맞추기, 정해진 틀 채우기 | Sonnet | medium |
| 시험용 담당 | 훅이나 도구를 확인하려고 일부러 띄우는 담당 | Haiku | 기본값 |
| 정해지지 않은 일 | 위 어디에도 맞지 않는 일. 띄운 뒤 정책에 역할을 더하자고 사용자에게 제안 | Opus | xhigh |

- 경계: 옮기는 중에 무엇을 넣고 뺄지 판단해야 하면 기계적 정리가 아니라 대조와 사실 확인이다.
- 올림: 낮춘 역할이 일을 해내지 못하면 한 단계 올린 모델로 다시 띄우고(역할 줄은 그대로, 「올림:」 줄에 까닭) 그 까닭을 작업 기록에 남긴다. 같은 역할에서 두 번 되풀이되면 정책 값을 올리자고 사용자에게 제안한다. 훅은 지시문에 `올림: <까닭>` 줄이 있으면 역할의 모델보다 한 단계 위(Haiku → Sonnet → Opus)로 띄운다.
- effort max 는 사용자가 지시했을 때만 쓴다. 지시문에 `max 지시: <사용자 원문>` 줄을 두어야 훅이 통과시킨다.
- pstack 담당(`pstack:` 으로 시작하는 종류)은 역할 줄이 없으면 `pstack-models.md`(이 정책에서 만든 사본)의 값을 호출의 model 과 effort 에 적어 띄운다.
