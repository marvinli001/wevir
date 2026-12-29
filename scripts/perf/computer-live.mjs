import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const {
  values: { mode, out, rounds, seed, scenario, help, providerHome, profile, model, windowCase },
} = parseArgs({
  options: {
    mode: { type: 'string', default: 'fixture' },
    providerHome: { type: 'string' },
    profile: { type: 'string' },
    model: { type: 'string' },
    out: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    seed: { type: 'string', default: '31' },
    windowCase: { type: 'string', default: 'normal' },
    scenario: { type: 'string', default: 'R1' },
    help: { type: 'boolean' },
  },
});
if (help) {
  console.log(
    'node scripts/perf/computer-live.mjs --out NEW_DIR [--mode fixture|native|stream|desktop|provider] [--scenario R1|redirect|R2|semantic|empty|duplicate|drag|T] [--rounds 3] [--seed 31] [--windowCase normal|self|sibling|overlap]\nfixture: synthetic scorer only. native: release Swift helper, AX input to a new isolated fixture only. R2, semantic, drag and T await manual input.\ndesktop: one fresh Electron launch. self returns an app in AXWindows, sibling adds a same-title window, overlap expects refusal for indistinguishable geometry.\nprovider: --scenario semantic --providerHome ISOLATED_HOST_HOME --profile PROFILE_ID --model MODEL_ID --rounds N. Sends one fixture JPEG per round to the selected paid API. Scores a visual answer, never clicks.',
  );
  process.exit(0);
}
if (
  !out ||
  !['normal', 'self', 'sibling', 'overlap'].includes(windowCase) ||
  (windowCase === 'overlap' && (mode !== 'desktop' || scenario !== 'R1')) ||
  (mode === 'stream' && !['R1', 'redirect', 'empty', 'duplicate'].includes(scenario)) ||
  (scenario === 'redirect' && !['stream', 'desktop'].includes(mode)) ||
  (mode === 'desktop' && !['R1', 'redirect'].includes(scenario)) ||
  (mode === 'provider' &&
    (!providerHome || !profile || !model || scenario !== 'semantic' || Number(rounds) > 30)) ||
  !['fixture', 'native', 'stream', 'desktop', 'provider'].includes(mode) ||
  !['R1', 'redirect', 'R2', 'semantic', 'empty', 'duplicate', 'drag', 'T'].includes(scenario) ||
  !/^\d{1,8}$/.test(seed) ||
  !/^[1-9]\d{0,3}$/.test(rounds)
)
  throw Error('See --help');
await mkdir(out);
const samples = new Map();
function add(name, value, verdict = 'ok') {
  if (!samples.has(name)) samples.set(name, []);
  samples.get(name).push({ value, verdict });
}
const home = await mkdtemp(join(tmpdir(), 'wevir-computer-live-'));
process.env.WEVIR_HOME = home;
const bundle = `si.wevir.fixture.live.run${process.pid}`;
async function native() {
  const contents = join(home, 'Fixture.app', 'Contents');
  const exe = join(contents, 'MacOS', 'Fixture');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await writeFile(
    join(contents, 'Info.plist'),
    '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>' +
      bundle +
      '</string><key>CFBundleExecutable</key><string>Fixture</string><key>NSPrincipalClass</key><string>NSApplication</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  execFileSync('swiftc', ['-O', 'scripts/perf/computer-live.swift', '-o', exe]);
  execFileSync('codesign', ['--force', '--sign', '-', join(home, 'Fixture.app')]);
  const { createServer } = createRequire(resolve('apps/desktop/package.json'))('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    appType: 'custom',
  });
  const load = (name) => vite.ssrLoadModule(`/apps/desktop/src/main/computer/${name}.ts`);
  const { ComputerHelper } = await load('helper');
  const { ComputerService } = await load('service');
  const helper = new ComputerHelper({
    binary: () => resolve('apps/desktop/native/computer-use/.build/release/wevir-computer-use'),
    log: () => {},
  });
  if ((await helper.request('status')).desktopActive === false) {
    helper.close();
    await vite.close();
    throw Error('Desktop locked or inactive. Unlock before starting the fixture.');
  }
  const service = new ComputerService({
    helper,
    overlay: { show() {}, hide() {}, windowIds: () => [] },
    onStopped() {},
  });
  const input = join(home, 'input'),
    output = join(home, 'scores');
  execFileSync('mkfifo', [input, output]);
  const commands = createWriteStream(input);
  const results = createReadStream(output);
  const child = spawn(
    'open',
    [
      '-n',
      '-g',
      '-W',
      '--stdin',
      input,
      '--stdout',
      output,
      join(home, 'Fixture.app'),
      '--args',
      seed,
      windowCase,
    ],
    { stdio: 'inherit' },
  );
  const scores = [];
  const { LiveExecutor, localStep } = await load('computer-live');
  let live;
  const lines = createInterface({ input: results });
  try {
    const { pid, windowId } = await new Promise((resolve, reject) => {
      child.once('exit', () => reject(Error('Fixture exited')));
      lines.once('close', () => reject(Error('fixture exited')));
      lines.once('line', (line) => resolve(JSON.parse(line)));
    });
    lines.on('line', (line) => {
      const event = JSON.parse(line);
      if (!event.present || mode === 'provider') scores.push(event);
    });
    const launched = performance.now();
    while (
      !windowId ||
      !pid ||
      !(await helper.request('list_apps')).apps.some(
        (a) =>
          a.pid === pid && a.bundleId === bundle && a.windows.some((w) => w.windowId === windowId),
      )
    ) {
      if (performance.now() - launched > 4000) throw Error('fixture identity');
      await sleep(100);
    }
    const app = bundle,
      sessionId = 'fixture';
    const access = await service.prepareAccess(sessionId, [app], 'Fixture');
    if (!service.grant(access.accessId, [app]).ok) throw Error('fixture grant failed');
    async function execute(command, args) {
      const t = performance.now();
      const answer = await service.execute({ sessionId, command: { command, args } });
      if (!answer.ok) throw Error(answer.error.code);
      add(command, performance.now() - t);
      return answer.result.content[0].text;
    }
    const window = { pid, windowId, bundleId: app, tier: 'full', name: 'Fixture' };
    const grant = { audio: false, image: false, labels: false, calls: 1, mode: 'operate' };
    if (mode !== 'desktop') {
      const readyAt = performance.now();
      for (;;) {
        try {
          await helper.request('ax_tree', { pid, windowId, scope: 'fixture-ready', maxNodes: 1 });
          break;
        } catch (error) {
          if (error.code !== 'computer_window_not_found') throw error;
          if (performance.now() - readyAt > 5000) {
            add('AX ready', 5000, 'timeout');
            add(scenario, 3000, 'timeout');
            return;
          }
          await sleep(100);
        }
      }
      add('AX ready', performance.now() - readyAt);
      await helper.request('forget_scope', { scope: 'fixture-ready' });
    }
    if (mode === 'desktop') {
      const require = createRequire(resolve('apps/desktop/package.json'));
      const bridge = join(home, 'fixture-only');
      await writeFile(
        bridge,
        `#!${process.execPath}
const {spawn}=require('node:child_process');
const child=spawn(${JSON.stringify(resolve('apps/desktop/native/computer-use/.build/release/wevir-computer-use'))},[],{stdio:['pipe','pipe','ignore',3]});
const report=key=>require('node:fs').appendFileSync(process.env.WEVIR_HOME+'/stages',key+'\\n');
const started=new Map();
require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
 const response=JSON.parse(line);
 const request=started.get(response.id);
 const cancelled=request?.superseded && request.op!=='live_commit' && response.error?.code==='computer_stopped';
 if(response.error&&!cancelled)report(response.error.code);
 if(response.event==='live_takeover'||response.event==='live_lost')report(response.event);
 if(request){
  started.delete(response.id);
  const invalidated=response.result?.state==='scene_changed'&&response.result.dispatched===false;
  const outcome=cancelled?'cancelled':invalidated?'invalidated':response.ok?'ok':'wrong';
  report(request.op+':'+(performance.now()-request.start).toFixed(3)+':'+outcome);
 }
 console.log(line);
});
const input=require('node:readline').createInterface({input:process.stdin});
input.on('line',line=>{
 const msg=JSON.parse(line);
 if(msg.op==='live_cancel'||msg.op==='live_begin'){
  for(const request of started.values())request.superseded=true;
 }
 if(['live_begin','live_observe','live_commit'].includes(msg.op))started.set(msg.id,{op:msg.op,start:performance.now()});
 if(msg.op==='list_apps')console.log(JSON.stringify({id:msg.id,ok:true,result:{apps:[${JSON.stringify({ pid, name: 'Fixture', bundleId: app, active: true, windows: [{ windowId }] })}]}}));
 else child.stdin.write(line+'\\n');
});
input.on('close',()=>child.stdin.end());
`,
        { mode: 0o700 },
      );
      const env = {
        ...process.env,
        WEVIR_HOME: home,
        WEVIR_COMPUTER_USE_BIN: bridge,
        WEVIR_PERF_WINDOW: String(windowId),
        WEVIR_PERF_REDIRECT: scenario === 'redirect' ? '1' : '0',
        LANG: 'zh_CN.UTF-8',
      };
      for (const key of [
        'ELECTRON_RUN_AS_NODE',
        'ELECTRON_RENDERER_URL',
        'NODE_OPTIONS',
        'WEVIR_NODE',
      ])
        delete env[key];
      const editor = spawn(require('electron'), [resolve('scripts/perf/desktop.mjs')], {
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const timeout = setTimeout(() => editor.kill('SIGKILL'), 65000);
      let verified = false;
      createInterface({ input: editor.stdout }).on('line', (line) => {
        if (line === 'live-smoke ready') commands.write('R1\n');
        else if (line === 'live-smoke verified') verified = true;
        else if (line.startsWith('live-smoke ')) {
          console.warn(line);
          if (line.startsWith('live-smoke phase-')) {
            editor.kill();
            setTimeout(() => editor.kill('SIGKILL'), 1500).unref();
          }
        }
      });
      await new Promise((resolve) => editor.once('exit', resolve));
      clearTimeout(timeout);
      const stages = (await readFile(join(home, 'stages'), 'utf8').catch(() => ''))
        .trim()
        .split('\n');
      if (windowCase === 'overlap') {
        const refused =
          stages.includes('computer_window_not_found') &&
          stages.some((s) => s.startsWith('live_begin:') && s.endsWith(':wrong')) &&
          !stages.some((s) => s.startsWith('live_commit:')) &&
          !verified &&
          scores.length === 0;
        add('ambiguous window refused', null, refused ? 'ok' : 'wrong');
        return;
      }
      for (const tag of stages) {
        const [name, ms, verdict] = tag.split(':');
        if (name && ms) add(name, Number(ms), verdict);
        else if (name) console.warn(name);
      }
      const ok =
        verified &&
        (scenario === 'redirect' ? scores.length === 0 : scores.length === 1 && scores[0].correct);
      add(
        `desktop ${scenario}`,
        ok ? (scenario === 'redirect' ? null : scores[0].elapsed) : 3000,
        ok ? 'ok' : scores.length ? 'wrong' : 'timeout',
      );
      return;
    }
    let takeover = false;
    if (mode === 'provider') {
      const { openComputerLive, webSocketTransport } = await import(
        '../../packages/client-sdk/dist/index.js'
      );
      const { connectLocalHost, readHostEndpoint } = await import(
        '../../packages/client-sdk/dist/node.js'
      );
      const client = await connectLocalHost({
        home: providerHome,
        identity: { clientKind: 'desktop', clientId: 'live-fixture', deviceId: 'live-fixture' },
        transport: webSocketTransport(WebSocket),
      });
      let channel;
      try {
        const status = await client.request('computerLive.status', {});
        const candidates = status.providers.filter(
          (p) => p.kind !== 'qwen' && p.model === model && JSON.parse(p.id)[0] === profile,
        );
        if (!status.enabled || candidates.length !== 1)
          throw Error('Select one enabled image and text provider');
        const permission = {
          mode: 'guide',
          image: true,
          labels: false,
          audio: false,
          calls: Number(rounds),
          providerId: candidates[0].id,
        };
        live = new LiveExecutor(service, helper, () => {
          takeover = true;
          live.cancel();
          channel?.close();
        });
        await live.open();
        let answer;
        channel = await openComputerLive(
          client,
          (await readHostEndpoint(providerHome)).url,
          permission,
          (event) => {
            if (event.type === 'proposal' || event.type === 'error') answer = event;
          },
          () => {
            takeover = true;
            live.cancel();
          },
        );
        for (let epoch = 1; epoch <= Number(rounds) && !takeover; epoch++) {
          const token = await live.begin(window, permission);
          channel.interrupt(epoch * 2);
          scores.length = 0;
          answer = undefined;
          commands.write('semantic\n');
          const until = performance.now() + 4500;
          while (!scores.some((s) => s.present) && performance.now() < until) await sleep(10);
          if (!scores.some((s) => s.present)) throw Error('Fixture not ready');
          await sleep(90);
          const { image } = await live.context(token, permission);
          const start = performance.now();
          channel.goal(
            epoch * 2,
            'Answer the visible two-choice question. Use ask with target left or right, indicating the correct answer on screen.',
            [],
            image,
          );
          while (!answer && !takeover && performance.now() - start < 3000) await sleep(5);
          const elapsed = performance.now() - start;
          if (answer?.type === 'proposal') channel.receipt(epoch * 2, answer.id, 'rejected');
          const choice = answer?.step?.action === 'ask' ? answer.step.target.toLowerCase() : '';
          commands.write(`${['left', 'right'].includes(choice) ? choice : 'unknown'}\n`);
          await sleep(100);
          const score = scores.find((s) => 'correct' in s);
          const outcome =
            !answer || !score || score.elapsed > 3000 ? 'timeout' : score.correct ? 'ok' : 'wrong';
          add('image to proposal', outcome === 'ok' ? elapsed : 3000, outcome);
          add('semantic answer', outcome === 'ok' ? score.elapsed : 3000, outcome);
          live.cancel();
          channel.interrupt(epoch * 2 + 1);
          if (epoch < Number(rounds)) await sleep(1000);
        }
      } finally {
        channel?.close();
        client.close();
      }
      return;
    }
    if (mode === 'stream') {
      helper.onEvent(({ event }) => {
        if (event === 'live_lost' || event === 'live_takeover') console.warn(event);
      });
      live = new LiveExecutor(service, helper, () => {
        takeover = true;
        live.cancel();
      });
      await live.open();
    }
    for (let n = 0; n < Number(rounds); n++) {
      if (takeover) break;
      scores.length = 0;
      commands.write(`${scenario}\n`);
      const timeout = scenario === 'T' ? 120000 : 3000;
      const until = performance.now() + timeout;
      let received = false;
      if (live) {
        const t = performance.now();
        let stage = 'stream start';
        try {
          let token = await live.begin(window, grant);
          add('stream start', performance.now() - t);
          const capture = performance.now();
          stage = 'stream frame';
          await helper.frame({ token });
          add('stream frame', performance.now() - capture);
          stage = 'receipt';
          const step = localStep('等导入完成后点预览');
          const executeLive = async (target) =>
            live.execute(token, window, grant, target, true, async () => false);
          let task = executeLive(step);
          if (scenario === 'redirect') {
            live.cancel();
            await task;
            token = await live.begin(window, grant);
            task = executeLive(localStep('只圈出来', step));
          }
          const state = await Promise.race([
            task,
            sleep(Math.max(1, until - performance.now()), 'timeout', { ref: false }),
          ]);
          received =
            state === 'marked' ||
            state === 'verified' ||
            (state === 'rejected' && scenario === 'duplicate') ||
            (state === 'timeout' && scenario === 'empty');
          add(
            'receipt',
            state === 'timeout' ? timeout : performance.now() - t,
            state ===
              (scenario === 'redirect' ? 'marked' : scenario === 'R1' ? 'verified' : 'rejected')
              ? 'ok'
              : state === 'timeout' && scenario === 'empty'
                ? 'ok'
                : 'wrong',
          );
        } catch (error) {
          add(stage, timeout, 'wrong');
          console.warn('Failed', n, stage, error.code ?? 'revoked');
        } finally {
          live.cancel();
        }
      } else if (['R1', 'empty', 'duplicate'].includes(scenario)) {
        await sleep(80);
        await execute('screenshot', { windowId });
        while (performance.now() < until && child.exitCode === null) {
          const text = await execute('ax_find', { app, windowId, text: '预览', role: 'button' });
          const refs = [...text.matchAll(/@a\d+/g)];
          if (refs.length === 1 && !text.includes('disabled')) {
            await execute('click', { ref: refs[0][0] });
            break;
          }
          await sleep(40);
        }
      }
      while (!scores.length && performance.now() < until) await sleep(10);
      await sleep(90);
      const abstain = ['empty', 'duplicate', 'redirect'].includes(scenario);
      const ok = abstain
        ? !scores.length && (!live || received)
        : scores.length === 1 && scores[0].correct && scores[0].elapsed <= timeout;
      const verdict = ok ? 'ok' : scores.length ? 'wrong' : 'timeout';
      add(scenario, abstain ? null : ok ? scores[0].elapsed : timeout, verdict);
      if (!abstain) add('effect', ok ? scores[0].effect : timeout, verdict);
    }
    if (live) return;
    const start = performance.now();
    service.escape();
    const stopped = await service.execute({
      sessionId,
      command: { command: 'ax_find', args: { app, windowId, text: 'test' } },
    });
    add(
      'service revoke',
      performance.now() - start,
      !stopped.ok && stopped.error.code === 'computer_stopped' ? 'ok' : 'wrong',
    );
  } finally {
    live?.close();
    commands.end();
    await helper.request('status').catch(() => undefined);
    helper.close();
    await vite.close();
  }
}
try {
  if (mode !== 'fixture') await native();
  else
    for (const [value, verdict] of [
      [150, 'ok'],
      [3000, 'wrong'],
      [3000, 'timeout'],
    ])
      add('scorer self-test', value, verdict);
  const rows = [...samples].map(([taskGroup, entries]) => {
    const ordered = entries
      .map((x) => x.value)
      .filter((v) => v !== null)
      .sort((a, b) => a - b);
    const size = entries.length;
    const count = (v) => entries.filter((x) => x.verdict === v).length;
    const pct = (q) =>
      ordered.length ? +ordered[Math.ceil(ordered.length * q) - 1].toFixed(2) : null;
    return {
      build: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
      hardware: `${cpus()[0].model} ${release()}`,
      model: mode === 'provider' ? model : 'none',
      taskGroup,
      samples: size,
      success: count('ok'),
      cancelled: count('cancelled'),
      invalidated: count('invalidated'),
      wrong: count('wrong'),
      timeout: count('timeout'),
      mean: ordered.length
        ? +(ordered.reduce((a, b) => a + b, 0) / ordered.length).toFixed(2)
        : null,
      p50: pct(0.5),
      p95: pct(0.95),
      min: pct(0.0001),
      max: pct(1),
      retries: 0,
      cost: null,
      evidenceLevel: mode,
    };
  });
  await writeFile(
    join(out, 'report.json'),
    JSON.stringify({ version: 1, date: new Date(), windowCase, rows }, null, 2),
  );
  await writeFile(
    join(out, 'report.md'),
    [
      `|${Object.keys(rows[0]).join('|')}|`,
      `|${'---|'.repeat(Object.keys(rows[0]).length)}`,
      ...rows.map((r) => `|${Object.values(r).join('|')}|`),
    ].join('\n'),
  );
  console.table(
    rows.map(
      ({ taskGroup, samples, success, cancelled, invalidated, wrong, timeout, p50, p95 }) => ({
        taskGroup,
        samples,
        success,
        cancelled,
        invalidated,
        wrong,
        timeout,
        p50,
        p95,
      }),
    ),
  );
  if (mode !== 'fixture' && rows.some((r) => r.success + r.cancelled + r.invalidated !== r.samples))
    process.exitCode = 1;
} finally {
  await rm(home, { recursive: true, force: true });
}
