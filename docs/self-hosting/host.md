# Run Wevir Host on Linux

[简体中文](host.zh-CN.md) · [Compose](../../packages/host/deploy/compose.yaml) · [Dockerfile](../../packages/host/Dockerfile) · [Support matrix](#support-matrix) · [Deployment prompt](#deployment-prompt)

The Host runs agents and stores sessions, credentials, and files on your server. A phone or computer browser runs Wevir Web. With the [official site](https://web.wevir.si) and relay, the server needs outbound connectivity only. No domain, inbound Web port, or Electron is required. [Self-hosting Web and the relay](web.md) alone does not run a Host.

**Use one instance for one trusted user.** Paired devices share Host data. Device permissions restrict RPC access, but do not isolate the agent process. The Host and engines use the same container user. Until sandbox and fake-credential isolation have been validated in your target environment, do not add real secrets or sensitive files.

## 1. Start

Prepare Linux, Docker Engine and Compose v2, Git, curl, GNU sed, and sha256sum. The administrator needs Docker access. The kernel and host security policy must allow unprivileged user namespaces inside the container. Over SSH, replace the revision below with a trusted full commit SHA containing the deployment files.

```sh
git clone https://github.com/marvinli001/wevir.git wevir-server
cd wevir-server
git checkout --detach <COMMIT_SHA>
cd packages/host/deploy
sh prepare-seccomp.sh
export WEVIR_VERSION="0.0.0-$(git rev-parse --short=12 HEAD)"
dc() { docker compose -p wevir-alice "$@"; }
w() { dc exec host wevir "$@"; }
dc build host
sh check-sandbox.sh
dc up --wait --no-build --pull never
dc ps
w host status
```

After reconnecting, return to the same `packages/host/deploy` directory and redefine `export` and both functions. `wevir-alice` is a fixed Compose project name. Give a second user a separate name such as `wevir-bob`, then configure and pair that instance independently. Images can be shared. The Git commit pins the source. `WEVIR_VERSION` labels the local image and CLI version, it does not select source code. Do not assume a public image exists. Use `CLI_SOURCE=release` with an exact release version only after its Linux CLI archive and checksum are available and it contains these commands.

Standard Docker seccomp may prevent Codex `bwrap` from creating namespaces, even when the Host is healthy. The script verifies the Moby baseline and adds narrowly scoped `clone` and `unshare` arguments plus `mount`, `umount2`, and `pivot_root` rules for this container. Review the [generator](../../packages/host/deploy/prepare-seccomp.sh) and [Codex denied-read paths](../../packages/host/deploy/requirements.toml). If `Operation not permitted` occurs, investigate kernel, AppArmor, and container policy. Stop if the requirements cannot be met. Do not use privileged mode, disable the sandbox, mount the Docker socket or host home directory, or publish a Host management port.

`check-sandbox.sh` runs real Codex `command/exec` with synthetic data in a disposable container without instance volumes. Require `Codex workspace-write probe OK`. This checks specific paths and write boundaries, not other engines, Host tools, or approved unsandboxed commands. Paired devices can respond to approvals. **Approving an unsandboxed command can expose this instance's credentials.**

## 2. Configure a model

Use a private interactive terminal and choose one method. First validate with a compatible mock service and fake credentials. Inside the container, `localhost` refers to the container. When adding a compatible service, follow the prompts for URL, protocol, and model ID. Real services may incur charges.

```sh
w provider add --kind openai-compatible
# For an image-capable model only, use this instead:
# w provider add --kind openai-compatible --images on
# or use the DeepSeek API
w provider add --kind deepseek-official
# or complete ChatGPT device-code sign-in on another device
w provider login chatgpt
w provider status chatgpt
```

Check the configuration with `w provider list`. Enter API keys only at the hidden prompt. Never put them in commands, Compose, images, or chat. Keep device codes private too. For other subscriptions, inspect `w account list`. Run `w account login <SOURCE> --device-code` only for a source that supports device-code sign-in. A flow requiring a browser callback on the server itself is unsuitable for direct use on a VPS.

## 3. Pair a browser

```sh
w host remote enable --relay official
# For a self-hosted site and relay, substitute their trusted addresses:
# w host remote enable --relay wss://wevir.example.com --web-url https://wevir.example.com
w host remote status
```

Check the Web address and that relay status is `connected`. Changing relay does not clear a previously configured Web URL. When switching back to the official site, explicitly set `--web-url https://web.wevir.si`. Enabling relay access preserves existing direct-interface settings. Do not publish a container port.

1. In an SSH terminal without recording or session logging, run `w host pair --web --qr`. Omit `--qr` to show only the link. Do not use `-T`, a pipe, or `wevir remote pair`, which is a client command.
2. Have the intended browser scan or privately open the one-time link. Keep the terminal connected. Confirm the requested device name, `web` platform, and time with the user. Enter `y` to approve or `n` to deny. `Ctrl-C` cancels. After expiry or disconnect, check the device list before retrying. Never save or forward the QR code, link, or terminal transcript.
3. Substitute the returned ID for `DEVICE_ID` below. Browser devices start with `session.read`, `session.write`, and `workspace.read`. Add `provider.read` to list models. Permission changes disconnect the device, so reconnect or refresh the page.

```sh
w host devices list
w host devices update DEVICE_ID --grant provider.read
```

Choose a model in Web and start an ordinary conversation without creating a Git project. Upload a test text file, ask the agent to read it and create another file, then download the delivered file and inspect it. Image input requires a capable model. Review each approval request. Deny anything you cannot verify. Work may wait for an approval or time out when nobody responds. Do not grant `terminal.write`, `policy.write`, or full access for routine chat.

After pairing, SSH can be closed. Reopen the site using the same browser profile and site address. Do not bookmark the pairing link. Clearing site data, changing domains, or device expiry after inactivity (30 days by default) may require pairing again. After a mobile browser is backgrounded, disconnected, or refreshed, inspect the existing session history and task status before resending.

```sh
# Run individually when needed
w host devices update DEVICE_ID --remove provider.read
w host devices revoke DEVICE_ID
w host remote disable
```

Revoke a lost device by ID. Disabling remote access preserves pairing records.

## 4. Back up, upgrade, and restore

| Volume | Container path | Contents |
| --- | --- | --- |
| `state` | `/var/lib/wevir` (`WEVIR_HOME`) | Identity, pairing, settings, credentials, database, sessions, memory, engine data, and ordinary conversation files in `chats/` |
| `home` | `/home/wevir` | User configuration, third-party tool sign-in state, and files |
| `workspace` | `/workspace` | Projects and files created there |

Wait for tasks to finish. Record the commit, image version, and project name. Keep backups in protected encrypted storage outside the repository. The following command creates an unencrypted tar stream containing secrets on the host. Protect the destination file. If archiving fails, restart the original service and do not upgrade from an incomplete archive.

```sh
umask 077
backup="$HOME/wevir-alice-$(date -u +%Y%m%dT%H%M%SZ).tar"
dc stop host
if dc run --rm --no-deps -T --entrypoint tar host -C / -cf - var/lib/wevir home/wevir workspace > "$backup"; then
  dc start host
  tar -tf "$backup" >/dev/null
else
  dc start host
  exit 1
fi
```

To upgrade, check out a new fixed commit at the repository root and repeat section 1 from the deployment-directory step, keeping the same project name. Check `dc ps`, the device list, browser reconnection, history, and files. Do not run `down -v`. `unless-stopped` restarts a process after an abnormal exit. Merely becoming `unhealthy` does not trigger a restart.

For restore or rollback, stop the original instance first so the same identity is not online twice. Use the old commit and image corresponding to the backup, and regenerate the seccomp file. Restore with an **unused project name and empty volumes**. Do not point old binaries at a database already upgraded by a newer version. Set `backup` to the absolute path of a trusted archive.

```sh
dc() { docker compose -p wevir-alice-restored "$@"; }
dc run --rm --no-deps -T --entrypoint tar host -C / -xf - < "$backup"
dc up -d --no-build --pull never
dc ps
w host devices list
```

Start only after extraction succeeds. Check for devices revoked and keys rotated after the backup, then revoke or rotate again if needed. Use the restored project name from then on.

## Support matrix

Tests used Linux amd64, Docker 29.8.2, a source image and Chromium. Downloading generated files requires a Web build with the updated renderer (`files.read`, 50 MiB per file). Installing the Host does not update the hosted website. For a self-hosted site, [build Web](web.md) against the matching main repository revision.

| Area | Configured | Verification status |
| --- | --- | --- |
| Linux amd64 / arm64 | Native-architecture build, non-root, foreground Host, init, health check | amd64 build, health, graceful SIGTERM and process cleanup verified; arm64 and release archive mode untested |
| Codex | CLI bundles pinned Node, Codex, ripgrep, and prompts; Compose uses dedicated seccomp | Real runtime read and wrote session files; writes to `/workspace`, synthetic credential reads and test service access were blocked |
| Mock model | Local OpenAI-compatible service, no real inference | Streaming and browser denial of an out-of-sandbox command verified |
| Real API / ChatGPT | API key or device-code sign-in | Real model and real subscription tests require separate authorization |
| OpenCode, Antigravity, Devin, GitHub Copilot, Kiro, Cursor | Follow platform hints in `w account list`; use `w account install <SOURCE>` where managed installation is supported. Cursor uses its SDK. | Linux installation, sign-in, and execution unverified |
| Claude, Grok, WorkBuddy | Install vendor-required `claude`, `grok`, or `codebuddy` in a derived image, then use `w account path <SOURCE> <PATH>` if needed | Not assumed preinstalled or headless-capable; unverified |
| Web / relay | Official or self-hosted; Noise end-to-end encryption | Chromium with a local Web build on both relays: approval, denial, revocation, uploads, image input, byte-checked download, refresh and reconnect. Recovered after tab switching, simulated offline mode and reload at mobile dimensions. No physical phone test. |
| Data | Three volumes per Compose project | Recreate, separate volumes and identities for two instances, backup and restore verified; cross-release upgrade untested |
| Desktop and extensions | No Electron embedded browser, desktop windows, or local GUI automation. Python, office libraries, and CJK fonts can be added to a derived image as needed, then switch back to `USER wevir`. | Outside base-image acceptance scope |

## Deployment prompt

```text
Deploy a single-user Wevir Host on the Linux server I specify, following the main repository's docs/self-hosting/host.md.
First confirm the target server, trusted commit SHA, unique Compose project name, and official or self-hosted Web and relay addresses.
Check architecture, Docker Compose, namespace policy, and existing instances. Stop on conflicts and never overwrite existing volumes.
Build and start locally as documented, retaining non-root execution, dedicated seccomp, three separate volumes, and outbound relay connectivity. Do not publish ports or images.
Use a credential-free mock service and fake data to check health, restricted commands, file reads and writes, and isolation. Report anything that cannot be verified without weakening security.
Leave private-terminal commands for me to execute. I will enter credentials, sign in, generate pairing links, and decide whether to approve or deny pairing.
Never collect or record keys, device codes, pairing links, or QR codes. Without authorization, do not call a real model or subscription, or grant extra permissions.
Help me check the device ID and provider.read, then test browser chat, file transfer, reconnection, and persistence after rebuild.
Report actual versions, project name, volumes, health, backup and rollback steps. Separately list mock, real-runtime, real-model, and subscription results and anything untested.
```
