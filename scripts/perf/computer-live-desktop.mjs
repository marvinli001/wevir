// Isolated Electron smoke entry. Only the fixture window ID crosses this boundary.
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { webSocketTransport } from '../../packages/client-sdk/dist/index.js';
import { connectLocalHost } from '../../packages/client-sdk/dist/node.js';

const { app, BrowserWindow } = createRequire(
  new URL('../../apps/desktop/package.json', import.meta.url),
)('electron');
const home = process.env.WEVIR_HOME;
const id = Number(process.env.WEVIR_PERF_WINDOW);
if (!home?.includes('wevir-computer-live-') || !id) throw Error('Isolated fixture required');
await app.whenReady();
async function until(test, label) {
  const limit = performance.now() + 25000;
  while (performance.now() < limit) {
    const value = await test();
    if (value) return value;
    await sleep(100);
  }
  throw Error(label);
}
const announce = (event) => console.log(`live-smoke ${event}`);
let phase = 'workbench';
try {
  const main = await until(
    () =>
      BrowserWindow.getAllWindows().find(
        (w) =>
          w.webContents.getURL().startsWith('wevir://app') && !w.webContents.isLoadingMainFrame(),
      ),
    'workbench',
  );
  phase = 'host';
  const client = await until(
    () =>
      connectLocalHost({
        home,
        identity: { clientKind: 'desktop', clientId: 'live-perf', deviceId: 'live-perf' },
        transport: webSocketTransport(WebSocket),
      }).catch(() => undefined),
    'host',
  );
  phase = 'settings';
  await client.request('settings.update', { settings: { computerUse: true } });
  if (!client.supports('computer_live')) throw Error('capability');
  if (!(await client.request('computerLive.status', {})).enabled) throw Error('disabled');
  phase = 'opening';
  await main.webContents.executeJavaScript('void window.wevir.computer.liveOpen()');
  phase = 'panel';
  const bar = await until(
    () =>
      BrowserWindow.getAllWindows().find(
        (w) => w.webContents.getURL().endsWith('#computer-live') && !w.webContents.isLoading(),
      ),
    'panel',
  );
  const view = bar.webContents;
  const evaluate = (s) => view.executeJavaScript(s);
  await until(async () => {
    const status = await evaluate(
      `document.querySelector('select[multiple]')?'ready':document.querySelector('[role=alert]')?'blocked':document.querySelector('main')?'loading':'blank'`,
    );
    phase = status;
    if (status === 'blocked') throw Error('access');
    return status === 'ready';
  }, 'access');
  await evaluate(`(()=>{
 const windows=document.querySelector('select[multiple]');
 const option=[...windows.options].find(o=>o.text.endsWith(' #${id}')&&o.text.includes("Fixture"));
 if(!option)throw Error("fixture");
 option.selected=true;
 windows.dispatchEvent(new Event('change',{bubbles:true}));
 const mode=document.querySelector('option[value="operate"]').parentElement;
 mode.value='operate';mode.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
  await sleep(100);
  phase = 'button';
  bar.focus();
  await evaluate(
    `(()=>{const button=[...document.querySelectorAll('button')].at(-1);if(button.disabled)throw Error('disabled');button.focus()})()`,
  );
  await sleep(100);
  view.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  view.sendInputEvent({ type: 'char', keyCode: '\r' });
  view.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await until(async () => {
    const state = await evaluate(
      `document.querySelector('input[maxlength]')?'active':document.querySelector('[role=alert]')?'denied':'pending'`,
    );
    phase = `button-${state}`;
    if (state === 'denied') throw Error('authorization');
    return state === 'active';
  }, 'authorization');
  await evaluate('document.querySelector("input[maxlength]").focus()');
  phase = 'text';
  await view.insertText('等导入完成后点预览');
  await sleep(100);
  announce('ready');
  for (const type of ['keyDown', 'keyUp']) view.sendInputEvent({ type, keyCode: 'Enter' });
  const redirect = process.env.WEVIR_PERF_REDIRECT === '1';
  if (redirect) {
    await sleep(75);
    await view.insertText('只圈出来');
    for (const type of ['keyDown', 'keyUp']) view.sendInputEvent({ type, keyCode: 'Enter' });
  }
  await until(async () => {
    const state = await evaluate(
      `document.querySelector('[role=alert]')?'error':document.querySelector('[aria-live]')?.innerText.match(${redirect ? '/已标记|Marked/' : '/已核实|Verified/'})?'done':'waiting'`,
    );
    if (state === 'error') throw Error('receipt');
    return state === 'done';
  }, 'receipt');
  await sleep(300);
  announce('verified');
  await evaluate('void window.wevir.computer.live({type:"stop"})');
  client.close();
  app.quit();
} catch (e) {
  announce(`phase-${phase}-${e.name}`);
  const stage =
    [
      'capability',
      'workbench',
      'panel',
      'access',
      'authorization',
      'receipt',
      'fixture',
      'disabled',
    ].find((label) => e.message === label) ?? 'launch';
  announce(stage);
  app.exit(1);
}
