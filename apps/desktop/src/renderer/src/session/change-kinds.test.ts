import { expect, it } from 'vitest';
import { changeKind } from './change-kinds';

it.each([
  ['src/main.ts', 'code'],
  ['src/contest.ts', 'code'],
  ['src/lib.test.tsx', 'tests'],
  ['src\\__tests__\\a.ts', 'tests'],
  ['a_test.go', 'tests'],
  ['test/__snapshots__/x.spec.js.snap', 'mock'],
  ['src/__mocks__/a.ts', 'mock'],
  ['pnpm-lock.yaml', 'generated'],
  ['package-lock.json', 'generated'],
  ['x.pb.go', 'generated'],
  ['abc.gen.ts', 'generated'],
  ['README.md', 'docs'],
  ['docs/api.rst', 'docs'],
])('classifies %s as %s', (path, kind) => expect(changeKind(path)).toBe(kind));
