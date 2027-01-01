import { describe, expect, it } from 'vitest';
import { mentionMatches, mentionReplacement, sessionMentions } from './composer-mentions';
import { detectMentionTrigger, replaceTextRange } from './composer-trigger';
import { sessionHrefId } from './session-link-model';

const peers = [
  { id: 'ses_AAAAAA', title: '修复 Login' },
  { id: 'ses_BBBBBB', title: '修复 Login' },
  { id: 'ses_CCCCCC', title: ' \n ' },
] as const;

describe('输入框 @ 会话', () => {
  it('气泡只将有效会话引用转为链接，保留相邻文字和其他链接原文', () => {
    const link = mentionReplacement({ kind: 'session', id: 'ses_A', label: '看 [a]\\b' });
    const rest = '\n[外部](https://example.org) [项目](wevir://session/ws_A)';
    expect(sessionMentions(`看 ${link}${link}${rest}`)).toEqual([
      '看 ',
      { id: 'ses_A', start: 2, raw: link },
      { id: 'ses_A', start: 2 + link.length, raw: link },
      rest,
    ]);
  });

  it('不列自己、归档、子会话和支线；项目草稿无当前会话', () => {
    const sessions = [
      ...peers,
      { id: 'ses_old', title: 'old', archivedAt: '2026-01-01T00:00:00Z' },
      { id: 'ses_child', title: 'child', parentSessionId: 'ses_AAAAAA' },
      { id: 'ses_side', title: 'side', side: true },
    ] as const;
    expect(mentionMatches(sessions, 'ses_AAAAAA', '', []).map(mentionReplacement)).toEqual([
      '[修复 Login](wevir://session/ses_BBBBBB)',
      '[未命名会话](wevir://session/ses_CCCCCC)',
    ]);
    expect(mentionMatches(peers, undefined, '未命名', [])).toMatchObject([{ id: 'ses_CCCCCC' }]);
  });

  it('同名按最近活动顺序列出，可按 ID 或尾码定位；文件迟到不改变所选会话', () => {
    const sessions = mentionMatches(peers, undefined, 'login', []);
    const file = { kind: 'file', path: 'src/login test.ts' } as const;
    expect(mentionMatches(peers, undefined, 'LOGIN', [file])).toEqual([...sessions, file]);
    expect(sessions.map(mentionReplacement)).toEqual([
      '[修复 Login](wevir://session/ses_AAAAAA)',
      '[修复 Login](wevir://session/ses_BBBBBB)',
    ]);
    for (const query of ['ses_BBBBBB', 'bbbb']) {
      expect(mentionMatches(peers, undefined, query, [])).toEqual([sessions[1]]);
    }
    expect(mentionReplacement(file)).toBe('@`src/login test.ts`');
  });

  it('精确标题优先于最近的部分匹配', () => {
    const recent = Array.from({ length: 8 }, (_, i) => ({
      id: `ses_${i}` as const,
      title: `login issue ${i}`,
    }));
    const sessions = [...recent, { id: 'ses_older', title: 'Login' }] as const;
    expect(mentionMatches(sessions, undefined, 'login', [])[0]).toMatchObject({ id: 'ses_older' });
  });

  it('标题保持单行并转义链接边界，只替换光标前的触发词', () => {
    const text = '先看 @修然后继续';
    const trigger = detectMentionTrigger(text, '先看 @修'.length);
    const [link] = mentionMatches(
      [{ id: 'ses_1', title: '修复 [a]\\\n路径' }],
      undefined,
      '修',
      [],
    ).map(mentionReplacement);
    if (!trigger || !link) throw new Error('missing mention');
    expect(link).toBe('[修复 \\[a\\]\\\\ 路径](wevir://session/ses_1)');
    expect(sessionHrefId(link.slice(link.lastIndexOf('(') + 1, -1))).toBe('ses_1');
    expect(replaceTextRange(text, trigger.rangeStart, trigger.rangeEnd, `${link} `)).toEqual({
      text: `先看 ${link} 然后继续`,
      cursor: `先看 ${link} `.length,
    });
  });
});
