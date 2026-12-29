import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const {
  values: { mode, out, rounds, seed, scenario, help },
} = parseArgs({
  options: {
    mode: { type: 'string', default: 'fixture' },
    out: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    seed: { type: 'string', default: '31' },
    scenario: { type: 'string', default: 'R1' },
    help: { type: 'boolean' },
  },
});
if (help) {
  console.log(
    'node scripts/perf/computer-live.mjs --out NEW_DIR [--mode fixture|native|stream] [--scenario R1|redirect|R2|semantic|empty|duplicate|drag|T] [--rounds 3] [--seed 31]\nfixture: synthetic scorer only. native: release Swift helper, AX input to a new isolated fixture only. R2, semantic, drag and T await manual input.',
  );
  process.exit(0);
}
if (
  !out ||
  (mode === 'stream' && !['R1', 'redirect', 'empty', 'duplicate'].includes(scenario)) ||
  (scenario === 'redirect' && mode !== 'stream') ||
  !['fixture', 'native', 'stream'].includes(mode) ||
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
const bundle = 'si.wevir.fixture.live';
async function native() {
  const contents = join(home, 'Fixture.app', 'Contents');
  const exe = join(contents, 'MacOS', 'Fixture');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await writeFile(
    join(contents, 'Info.plist'),
    '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>' +
      bundle +
      '</string><key>CFBundleExecutable</key><string>Fixture</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  execFileSync('swiftc', ['-O', 'scripts/perf/computer-live.swift', '-o', exe]);
  const { createServer } = createRequire(resolve('apps/desktop/package.json'))('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
  });
  const load = (name) => vite.ssrLoadModule(`/apps/desktop/src/main/computer/${name}.ts`);
  const { ComputerHelper } = await load('helper');
  const { ComputerService } = await load('service');
  const helper = new ComputerHelper({
    binary: () => resolve('apps/desktop/native/computer-use/.build/release/wevir-computer-use'),
    log: () => {},
  });
  const service = new ComputerService({
    helper,
    overlay: { show() {}, hide() {}, windowIds: () => [] },
    onStopped() {},
  });
  const child = spawn(exe, [seed], { stdio: ['pipe', 'pipe', 'inherit'] });
  const scores = [];
  const { LiveExecutor, localStep } = await load('computer-live');
  let live;
  const lines = createInterface({ input: child.stdout });
  try {
    const { pid, windowId } = await new Promise((resolve, reject) => {
      lines.once('close', () => reject(Error('fixture exited')));
      lines.once('line', (line) => resolve(JSON.parse(line)));
    });
    lines.on('line', (line) => scores.push(JSON.parse(line)));
    if (!windowId || pid !== child.pid) throw Error('fixture identity');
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
    if (mode === 'stream') {
      live = new LiveExecutor(service, helper, () => live.cancel());
      await live.open();
      await sleep(300);
    }
    for (let n = 0; n < Number(rounds); n++) {
      scores.length = 0;
      child.stdin.write(`${scenario}\n`);
      const timeout = scenario === 'T' ? 120000 : 3000;
      const until = performance.now() + timeout;
      if (live) {
        const t = performance.now();
        let token = await live.begin(window, grant);
        add('stream start', performance.now() - t);
        const capture = performance.now();
        await helper.frame({ token });
        add('stream frame', performance.now() - capture);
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
        const state = await task;
        add(
          'receipt',
          performance.now() - t,
          state ===
            (scenario === 'redirect' ? 'marked' : scenario === 'R1' ? 'verified' : 'rejected')
            ? 'ok'
            : 'wrong',
        );
        live.cancel();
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
        ? !scores.length
        : scores.length === 1 && scores[0].correct && scores[0].elapsed <= timeout;
      const verdict = ok ? 'ok' : scores.length ? 'wrong' : 'timeout';
      add(scenario, ok && !abstain ? scores[0].elapsed : timeout, verdict);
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
    child.stdin.end();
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
    const ordered = entries.map((x) => x.value).sort((a, b) => a - b);
    const size = entries.length;
    const count = (v) => entries.filter((x) => x.verdict === v).length;
    const pct = (q) => +ordered[Math.ceil(size * q) - 1].toFixed(2);
    return {
      build: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
      hardware: `${cpus()[0].model} ${release()}`,
      model: 'none',
      taskGroup,
      samples: size,
      success: count('ok'),
      wrong: count('wrong'),
      timeout: count('timeout'),
      mean: +(ordered.reduce((a, b) => a + b, 0) / size).toFixed(2),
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
    JSON.stringify({ version: 1, date: new Date(), rows }, null, 2),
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
    rows.map(({ taskGroup, samples, success, wrong, timeout, p50, p95 }) => ({
      taskGroup,
      samples,
      success,
      wrong,
      timeout,
      p50,
      p95,
    })),
  );
  if (mode !== 'fixture' && rows.some((r) => r.success !== r.samples)) process.exitCode = 1;
} finally {
  await rm(home, { recursive: true, force: true });
}
