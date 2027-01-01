#!/bin/sh
# 전체 시험을 실행한다. 저장소의 파일만 쓰고 인터넷을 쓰지 않는다. 하나라도 실패하면 끝까지 실행한 뒤 종료 코드 1 로 끝난다.
# 사용법: tests/run.sh
# 인터넷이 필요한 e2e.py 와 docker.sh 는 여기에 넣지 않는다.
cd "$(dirname "$0")/.." || exit 1
failed=""
node --test tests/hooks/*.test.mjs || failed="$failed tests/hooks"
for file in tests/helpers/test_*.py tests/test_*.py; do
  echo "== $file"
  python3 -B "$file" || failed="$failed $file"
done
if [ -n "$failed" ]; then echo "✘ 실패:$failed"; exit 1; fi
echo "전체 시험 통과"
