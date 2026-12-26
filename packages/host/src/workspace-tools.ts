import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { codexPathDir, devCodexDir, resourcesCodexDir } from '@wevir/adapter-codex';
import type { MethodParams, MethodResult } from '@wevir/protocol';
import { HostError } from './errors.js';
import { runGit, safeConfig } from './git-diff.js';

export async function worktreePaths(dir: string) {
  const config = await safeConfig(dir);
  const git = async (...args: string[]) =>
    (await runGit(dir, [...config, ...args])).stdout.toString('utf8');
  const subdir = relative((await git('rev-parse', '--show-toplevel')).trim(), dir);
  const listing = await git('worktree', 'list', '--porcelain', '-z');
  const paths: string[] = [];
  for (const entry of listing.split('\0\0')) {
    const root = entry.split('\0')[0];
    if (!root?.startsWith('worktree ') || entry.includes('\0bare\0')) continue;
    const path = join(root.slice(9), subdir);
    if (
      path !== dir &&
      (await stat(path).then(
        (s) => s.isDirectory(),
        () => false,
      ))
    )
      paths.push(path);
  }
  return paths;
}

export async function searchCode(
  cwd: string,
  p: MethodParams<'workspace.searchCode'>,
): Promise<MethodResult<'workspace.searchCode'>> {
  const args = [
    '--no-config',
    '--json',
    '--max-filesize',
    '1M',
    '--threads',
    '2',
    '--glob',
    '!**/.git/**',
    '--glob',
    '!**/node_modules/**',
  ];
  if (!p.regex) args.push('-F');
  if (!p.sensitive) args.push('-i');
  if (p.word) args.push('-w');
  const resources = process.env.WEVIR_RESOURCES_DIR;
  const bin = process.env.WEVIR_CODEX_BIN;
  const bundled = bin
    ? codexPathDir(bin)
    : join(resources ? resourcesCodexDir(resources) : devCodexDir(), 'codex-path');
  const binary = bundled && join(bundled, process.platform === 'win32' ? 'rg.exe' : 'rg');
  const child = spawn(binary && existsSync(binary) ? binary : 'rg', [...args, '--', p.query, '.'], {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 8000,
  });
  const status = new Promise<number | null>((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('close', resolve);
  });
  let error = '';
  child.stderr.on('data', (data) => {
    if (error.length < 512) error += String(data).slice(0, 512);
  });
  const matches: MethodResult<'workspace.searchCode'>['matches'] = [];
  let truncated = false;
  const lines = createInterface({ input: child.stdout });
  try {
    for await (const line of lines) {
      if (!line.startsWith('{')) continue;
      if (line.length > 256000) {
        truncated = true;
        continue;
      }
      const row = JSON.parse(line);
      if (row.type !== 'match' || !row.data.path.text || !row.data.lines.text) continue;
      const path = row.data.path.text.replace(/^\.([\\/])/, '').replaceAll('\\', '/');
      const bytes = Buffer.from(row.data.lines.text);
      const ranges: [number, number][] = [];
      for (const { start, end } of row.data.submatches.slice(0, 32)) {
        const a = bytes.toString('utf8', 0, start).length;
        if (a >= 2000) break;
        ranges.push([a, bytes.toString('utf8', 0, end).length]);
      }
      matches.push({
        path,
        line: row.data.line_number,
        text: row.data.lines.text.slice(0, 2000).trimEnd(),
        ranges,
      });
      if (matches.length === 200) {
        truncated = true;
        break;
      }
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null && truncated) {
      child.kill();
      child.stdout.destroy();
    }
  }
  const code = await status;
  if (!truncated && code !== 0 && code !== 1) {
    const message = code === -1 ? 'ripgrep (rg) is required' : error || 'Search timed out';
    throw new HostError('INVALID_PARAMS', message, { issues: [{ path: ['query'], message }] });
  }
  return { matches, truncated };
}
