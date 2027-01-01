#!/usr/bin/env python3
"""설치기를 돌리다가 디스크를 바꾸는 N번째 순간의 바로 앞에서 프로세스를 죽인다.

사용법: python3 crash.py <설치기 install.py> <N> <설치기 인자...>
죽이면 종료 코드 9, N 이 바꾸는 횟수보다 크면 설치기의 종료 코드로 끝난다. 정리 코드(finally)도 돌지 않게 os._exit 를 쓴다.
"""
import importlib.util
import os
import subprocess
import sys

sys.dont_write_bytecode = True
script, stop_at, args = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
count = 0


def watched(call, counts=lambda *a, **k: True):
    def run(*a, **k):
        global count
        if counts(*a, **k):
            count += 1
            if count == stop_at:
                os._exit(9)
        return call(*a, **k)
    return run


for name in ("replace", "unlink", "rmdir", "symlink", "rename"):
    setattr(os, name, watched(getattr(os, name)))
subprocess.run = watched(subprocess.run, lambda cmd, *a, **k: cmd[1] == "plugin")

spec = importlib.util.spec_from_file_location("devkit_install", script)
module = importlib.util.module_from_spec(spec)
sys.modules["devkit_install"] = module
spec.loader.exec_module(module)
sys.exit(module.main(args))
