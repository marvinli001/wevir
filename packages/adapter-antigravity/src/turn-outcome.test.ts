import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '@wevir/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { antigravitySessionDatabase } from './step-usage.js';
import { message } from './test-fixtures/step-db.js';
import { watchAntigravityPromptOutcome } from './turn-outcome.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const profile = mkdtempSync(path.join(tmpdir(), 'wevir-agy-outcome-'));
  directories.push(profile);
  const id = 'session-test';
  const file = antigravitySessionDatabase(profile, id);
  mkdirSync(path.dirname(file), { recursive: true });
  let index = 0;
  const add = (type: number, text: string) => {
    const db = openDatabase(file);
    try {
      db.exec(
        'CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)',
      );
      db.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(index++, type, Buffer.from(text));
    } finally {
      db.close();
    }
  };
  return { profile, id, file, add, watch: () => watchAntigravityPromptOutcome(profile, id) };
}

const QUOTA =
  'Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, Details: [reason:QUOTA_EXHAUSTED quotaResetTimeStamp:2026-12-01T00:00:00Z]';

describe('Antigravity prompt outcome', () => {
  it('识别 end_turn 的额度错误与恢复时间；忽略旧回合错误和正常回答中的错误文字', () => {
    const f = fixture();
    const first = f.watch();
    f.add(17, QUOTA);
    expect(first({ stopReason: 'end_turn' })).toMatchObject({
      type: 'turn.failed',
      category: 'provider',
      code: 429,
      usageLimit: { resetsAt: '2026-12-01T00:00:00Z' },
    });
    const next = f.watch();
    expect(next({ stopReason: 'end_turn' })).toBeUndefined();
    f.add(15, QUOTA);
    expect(next({ stopReason: 'end_turn' })).toBeUndefined();
  });

  it('普通上游错误算失败；临时 429 也带 usageLimit，未知错误不暴露栈', () => {
    const f = fixture();
    for (const [text, expected] of [
      [
        'Error 503, Message: Service unavailable, Status: UNAVAILABLE\nstack',
        { message: 'Service unavailable', code: 503 },
      ],
      [
        'Error 429, Message: Rate limited, Status: RESOURCE_EXHAUSTED',
        { message: 'Rate limited', usageLimit: {} },
      ],
      [
        'internal stack and private paths',
        { message: 'Antigravity stopped this turn because of an error.' },
      ],
    ] as const) {
      const check = f.watch();
      f.add(17, text);
      expect(check({ stopReason: 'end_turn' })).toMatchObject(expected);
    }
  });

  it('读取 1.5 状态、数字前缀与 JSON，不把 protobuf 尾部当说明', () => {
    const f = fixture();
    for (const [text, code, detail] of [
      ['Error 502, Message: Proxy down, Status: 502 Bad Gateway', 502, 'Proxy down'],
      ['\u0012D402 (code 402): Credits required\u001aHTTP 402', 402, 'Credits required'],
      ['NOT_FOUND (code 404): Missing\u001aHTTP 404', 404, 'Missing'],
      ['HTTP 403\n{"error":{"code":403,"message":"Denied"}}', 403, 'Denied'],
    ] as const) {
      const check = f.watch();
      f.add(17, text);
      const outcome = check({ stopReason: 'end_turn' });
      expect(outcome).toMatchObject({ code, message: detail });
      expect(outcome).not.toHaveProperty('usageLimit');
    }
    const check = f.watch();
    f.add(17, 'RESOURCE_EXHAUSTED (code 429): Too many requests. Resets in 4m42s.');
    const now = Date.now();
    expect(
      Date.parse(check({ stopReason: 'end_turn' })?.usageLimit?.resetsAt ?? ''),
    ).toBeGreaterThanOrEqual(now + 282000);
    const quota = f.watch();
    f.add(
      17,
      '{"error":{"code":429,"message":"quota","details":[{"reason":"QUOTA_EXHAUSTED","quotaResetTimeStamp":"2027-01-01T00:00:00Z"}]}}',
    );
    expect(quota({ stopReason: 'end_turn' })).toMatchObject({
      code: 429,
      usageLimit: { resetsAt: '2027-01-01T00:00:00Z' },
    });
  });

  it('只判定已完成且没有工具调用的空白回答', () => {
    const f = fixture();
    const db = openDatabase(f.file);
    try {
      db.exec(
        'CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)',
      );
      const blank = message([[1, ' \n\t']]);
      for (const [status, format, payload, failed] of [
        [3, 0, blank, true],
        [
          3,
          0,
          message([
            [1, ' '],
            [7, 'call'],
          ]),
          false,
        ],
        [3, 0, message([[2, 'thought']]), false],
        [3, 0, message([[1, 'answer']]), false],
        [2, 0, blank, false],
        [3, 1, blank, false],
      ] as const) {
        const check = f.watch();
        db.prepare(
          'INSERT INTO steps(step_type,status,step_format,step_payload) VALUES (15,?,?,?)',
        ).run(status, format, message([[20, payload]]));
        expect(check({ stopReason: 'end_turn' })?.type).toBe(failed ? 'turn.failed' : undefined);
        expect(check({ stopReason: 'cancelled' })).toBeUndefined();
      }
    } finally {
      db.close();
    }
  });

  it('非法恢复时间回退到时长；cancelled 不变成额度错误', () => {
    const f = fixture();
    const check = f.watch();
    const before = Date.now();
    f.add(
      17,
      QUOTA.replace('2026-12-01T00:00:00Z', 'soon').replace(']', ' quotaResetDelay:1h2m3s]'),
    );
    const outcome = check({ stopReason: 'end_turn' });
    const at = Date.parse(outcome?.usageLimit?.resetsAt ?? '');
    expect(at).toBeGreaterThanOrEqual(before + 3_723_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 3_723_000);
    expect(check({ stopReason: 'cancelled' })).toBeUndefined();
  });

  it('普通限流从 retryDelay 取恢复时间；额度时长优先于 retryDelay', () => {
    const f = fixture();
    for (const [text, delay] of [
      [
        'Error 429, Message: Resource has been exhausted., Status: RESOURCE_EXHAUSTED, Details: [map[reason:RATE_LIMIT_EXCEEDED] map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s]]',
        42_000,
      ],
      [
        'Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, Details: [map[retryDelay:42s] map[quotaResetDelay:3600s quotaResetTimeStamp:soon] reason:QUOTA_EXHAUSTED]',
        3_600_000,
      ],
    ] as const) {
      const check = f.watch();
      const before = Date.now();
      f.add(17, text);
      const at = Date.parse(check({ stopReason: 'end_turn' })?.usageLimit?.resetsAt ?? '');
      expect(at).toBeGreaterThanOrEqual(before + delay);
      expect(at).toBeLessThanOrEqual(Date.now() + delay);
    }
  });

  it('refusal 没有会话库时仍算额度错误；拒绝路径穿越与链接日志', () => {
    const f = fixture();
    const invalid = watchAntigravityPromptOutcome(f.profile, '../outside');
    expect(invalid({ stopReason: 'refusal' })).toMatchObject({ usageLimit: {} });
    f.add(17, QUOTA);
    const linked = antigravitySessionDatabase(f.profile, 'linked');
    symlinkSync(f.file, linked);
    const check = watchAntigravityPromptOutcome(f.profile, 'linked');
    expect(check({ stopReason: 'end_turn' })).toBeUndefined();
    expect(check({ stopReason: 'refusal' })).toMatchObject({ usageLimit: {} });
  });
});
