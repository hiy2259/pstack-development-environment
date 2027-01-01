// 시험에서 다른 운영체제인 것처럼 보이게 한다. NODE_OPTIONS=--import=<이 파일> 로 입구보다 먼저 실행한다.
// FAKE_PC 는 {"platform", "release", "osRelease", "uid"} 의 JSON 이다.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

const pc = JSON.parse(process.env.FAKE_PC ?? '{}');
Object.defineProperty(process, 'platform', { value: pc.platform });
process.getuid = () => pc.uid ?? 501;
os.release = () => pc.release ?? '';
const { readFileSync: read, accessSync: access, statSync: stat } = fs;
fs.readFileSync = (path, ...rest) => (path === '/etc/os-release' ? pc.osRelease ?? '' : read(path, ...rest));
// /mnt/ 아래에는 무엇이든 실행할 수 있는 파일이 있는 것처럼 보이게 한다. WSL 에서 보이는 Windows 쪽 프로그램이다
fs.accessSync = (path, ...rest) => (String(path).startsWith('/mnt/') ? undefined : access(path, ...rest));
fs.statSync = (path, ...rest) => (String(path).startsWith('/mnt/') ? { isFile: () => true } : stat(path, ...rest));
syncBuiltinESMExports();
