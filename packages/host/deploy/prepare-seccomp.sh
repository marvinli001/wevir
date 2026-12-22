#!/bin/sh
# Moby seccomp v0.2.3 (Apache-2.0). Keep the upstream allowlist, adding only
# bubblewrap's user/mount/IPC/PID/network namespace setup for this container.
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
curl -fsSL https://raw.githubusercontent.com/moby/profiles/seccomp/v0.2.3/seccomp/default.json -o "$tmp"
echo "536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74  $tmp" | sha256sum -c -
# bwrap's startup probe uses NEWNS | NEWUSER | NEWNET | SIGCHLD.
# Sandboxed commands add NEWIPC | NEWPID. Both use unshare(NEWUSER).
sed '/"syscalls": \[/a\
    {"names":["clone"],"action":"SCMP_ACT_ALLOW","args":[{"index":0,"value":1342308369,"op":"SCMP_CMP_EQ"}]},\
    {"names":["clone"],"action":"SCMP_ACT_ALLOW","args":[{"index":0,"value":2013397009,"op":"SCMP_CMP_EQ"}]},\
    {"names":["unshare"],"action":"SCMP_ACT_ALLOW","args":[{"index":0,"value":268435456,"op":"SCMP_CMP_EQ"}]},\
    {"names":["mount","umount2","pivot_root"],"action":"SCMP_ACT_ALLOW"},
' "$tmp" > codex-seccomp.json
