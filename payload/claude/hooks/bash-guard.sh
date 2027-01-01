#!/bin/sh
# bash-guard.mjs 의 1차 필터 — 관심 패턴이 없으면 node 를 띄우지 않는다.
# stdin(JSON)을 한 번 읽어 보관했다가, 매칭 시에만 node 로 그대로 넘긴다.
# JSON 에서 줄바꿈과 탭은 \n, \t 라는 두 글자다. 판정은 bash-guard.mjs 가 하므로 여기서는 넓게 거른다.
IN=$(cat)
RM='(^|[^[:alpha:]]|\\[nrt])r['"'"'"\\]*m([^[:alnum:]_]|$)'
GIT='git.*[^[:alnum:]](reset|restore|checkout|switch|clean|branch|tag)([^[:alnum:]]|$)'
printf '%s' "$IN" | grep -qE "$RM|$GIT" || exit 0
printf '%s' "$IN" | exec node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/hooks/bash-guard.mjs"
