import { livePacket } from '@wevir/protocol';
import { expect, it } from 'vitest';
import { hostSupports } from './capabilities.js';

it('does not infer live from legacy control and binds binary packets to epoch and sequence', () => {
  expect(hostSupports({ computer_use: true }, 'computer_live')).toBe(false);
  expect(hostSupports({ computer_live: true }, 'computer_live')).toBe(true);
  expect(Array.from(livePacket(1, 10, 11, new Uint8Array([1, 2])))).toEqual([
    1, 1, 0, 0, 0, 10, 0, 0, 0, 11, 1, 2,
  ]);
  expect(() => livePacket(2, 1, 2, new Uint8Array(2097153))).toThrow();
});
