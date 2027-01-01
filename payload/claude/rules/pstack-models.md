# pstack model configuration. One line per role. Delete a line to fall back to the skill default.
# `inherit-parent` or `auto` as a value: the role runs on the parent chat model (omit Task `model`). Alias entries in a panel list still count toward its fan-out.
# defaults: 3
# budget: large (xhigh)
# 이 파일은 ~/.claude/policy/agent-roles.json 에서 만든다(agent_policy.py render). 고치려면 정책 파일을 고친다. /pstack:setup-pstack 을 다시 돌렸으면 agent_policy.py check 로 어긋남을 본다.
feature, refactoring: opus xhigh
bug-fix: opus xhigh
perf-issue: opus xhigh
hillclimb: opus xhigh
judgment and prose: opus xhigh
arena runners: opus high, opus xhigh
arena cross-judge pool: opus high, opus xhigh
swarm workers: opus xhigh
interrogate reviewers: opus high, opus xhigh
