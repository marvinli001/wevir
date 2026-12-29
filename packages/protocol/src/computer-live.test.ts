import { expect, it } from 'vitest';
import { LiveInputSchema, LiveStepSchema } from './computer-live.js';

it('rejects scripts, approvals, foreign directions and unbounded control strings', () => {
  for (const value of [
    { action: 'eval', target: 'ok' },
    { action: 'press', target: 'ok', approved: true },
    { action: 'scroll', target: 'ok', value: '500' },
    { action: 'setValue', target: 'ok', value: 'x'.repeat(2001) },
  ])
    expect(LiveStepSchema.safeParse(value).success).toBe(false);
  expect(
    LiveInputSchema.safeParse({
      type: 'proposal',
      epoch: 1,
      seq: 1,
      id: 1,
      step: { action: 'mark', target: 'ok' },
    }).success,
  ).toBe(false);
});
