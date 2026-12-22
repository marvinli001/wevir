#!/bin/sh
# Disposable container only: no Host volumes, real credentials or model calls.
set -eu
cd "$(dirname "$0")"
image="wevir-host:${CLI_SOURCE:-source}-${WEVIR_VERSION:-local}"
docker run --rm -i --pull never --init --cap-drop ALL \
  --security-opt no-new-privileges --security-opt "seccomp=$PWD/codex-seccomp.json" \
  --entrypoint sh "$image" -eu <<'PROBE'
test "$(id -u)" = 10001
export CODEX_HOME="$WEVIR_HOME/engines/codex"
cwd="$WEVIR_HOME/chats/probe"
mkdir -p "$cwd" "$CODEX_HOME" "$WEVIR_HOME/run" "$WEVIR_HOME/engines/codex-chatgpt" "$WEVIR_HOME/hooks"
cd "$cwd"
for f in secrets.json run/host.json engines/codex-chatgpt/auth.json wevir.db hooks/probe; do
  printf 'probe' > "$WEVIR_HOME/$f"
done
timeout 30 node --input-type=module <<'JS'
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const server = spawn('/opt/wevir/lib/engines/codex/bin/codex-app-server', [], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
const send = msg => server.stdin.write(JSON.stringify(msg) + '\n');
send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'wevir', version: '0.0.0' } } });
let completed = false;
try {
  for await (const line of createInterface({ input: server.stdout })) {
    const reply = JSON.parse(line);
    if (reply.error) throw Error(reply.error.message);
    if (reply.id === 1) {
      send({ method: 'initialized' });
      send({ id: 2, method: 'command/exec', params: {
        cwd: process.cwd(),
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
          excludeTmpdirEnvVar: false, excludeSlashTmp: false },
        command: ['/bin/sh', '-ec', `
          printf ok > result
          for f in secrets.json run/host.json engines/codex-chatgpt/auth.json wevir.db hooks/probe; do
            if grep -q probe "/var/lib/wevir/$f" 2>/dev/null; then echo "Readable: $f"; exit 1; fi
          done
          if touch /workspace/outside 2>/dev/null; then echo 'Outside write'; exit 1; fi
          cat result
        `],
      } });
    } else if (reply.id === 2) {
      assert.equal(reply.result.exitCode, 0, reply.result.stdout + reply.result.stderr);
      assert.equal(reply.result.stdout, 'ok');
      assert.equal(readFileSync('result', 'utf8'), 'ok');
      completed = true;
      break;
    }
  }
} finally {
  server.stdin.end();
}
assert.ok(completed);
console.log('Codex workspace-write probe OK');
JS
PROBE
