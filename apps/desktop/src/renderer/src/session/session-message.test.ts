import { type Session, SessionSendParamsSchema, type Workspace } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { resolveRoute } from '@/data/workbench-model';
import { messagePair, messageSourceId, sessionMessage } from './session-message';

const now = '2027-01-01T00:00:00Z';
const workspace: Workspace = {
  id: 'ws_a',
  rootPath: '/tmp/a',
  displayName: 'a',
  createdAt: now,
  updatedAt: now,
};
const source: Session = {
  id: 'ses_a',
  workspaceId: workspace.id,
  state: 'idle',
  cwd: workspace.rootPath,
  engine: { kind: 'echo', sessionId: 'a' },
  providerId: 'mock',
  modelId: 'mock',
  title: 'A',
  titleSource: 'first_prompt',
  createdAt: now,
  updatedAt: now,
  lastSeq: 1,
};
const target = { ...source, id: 'ses_b' } satisfies Session;

function route(to: Partial<Session> = {}, from: Partial<Session> = {}, kind?: Workspace['kind']) {
  return resolveRoute(
    {
      status: 'ready',
      providers: [],
      workspaces: [
        {
          workspace: { ...workspace, kind },
          sessions: [
            { ...source, ...from },
            { ...target, ...to },
          ],
        },
        {
          workspace: { ...workspace, id: 'ws_c' },
          sessions: [{ ...target, workspaceId: 'ws_c', id: 'ses_c' }],
        },
      ],
    },
    workspace.id,
    source.id,
  );
}

describe('向其他会话发送消息', () => {
  it('只从当前项目会话发给同一项目的另一个会话', () => {
    expect(messagePair(route(), target.id)).toEqual({ source, target });
    expect(messagePair(route(), source.id)).toBeUndefined();
    expect(messagePair(route(), 'ses_c')).toBeUndefined();
    expect(messagePair(route({}, {}, 'chats'), target.id)).toBeUndefined();
    expect(messagePair({ kind: 'loading' }, target.id)).toBeUndefined();
  });

  it('列表变化后排除只读、归档和特殊会话，允许向忙碌会话排队', () => {
    const special: Partial<Session>[] = [
      { parentSessionId: 'ses_parent' },
      { side: true },
      { archivedAt: now },
      { readOnly: { reason: 'imported', message: '', since: now } },
      { channel: { channelId: 'chn_a', role: 'thread' } },
      { opinionOf: { sessionId: 'ses_other', opinionId: 'opn_a' } },
      { automation: { automationId: 'aut_a', runId: 'arn_a' } },
    ];
    for (const fields of special) {
      expect(messagePair(route(fields), target.id)).toBeUndefined();
      expect(messagePair(route({}, fields), target.id)).toBeUndefined();
    }
    expect(messagePair(route({ state: 'closed' }), target.id)).toBeUndefined();
    expect(messagePair(route({ state: 'error' }), target.id)).toBeUndefined();
    expect(messagePair(route({ state: 'awaiting_approval' }), target.id)).toBeDefined();
  });

  it('只发用户正文，保留计划模式和来源，不改道审批或冒充 Agent', () => {
    const text = '  原文\nwevir://session/ses_other';
    const send = sessionMessage(source.id, target.id, text, true, 'plan');
    expect(send).toEqual({
      sessionId: target.id,
      content: [{ type: 'text', text }],
      clientMessageId: expect.any(String),
      delivery: 'queue',
      collaborationMode: 'plan',
    });
    expect(messageSourceId(SessionSendParamsSchema.parse(send).clientMessageId)).toBe(source.id);
    expect(messageSourceId(crypto.randomUUID())).toBeUndefined();
    expect(messageSourceId(send.clientMessageId?.replace(source.id, 'ws_a'))).toBeUndefined();
  });

  it('重试复用幂等键，改正文后另发，旧 Host 不带排队参数', () => {
    const first = sessionMessage(source.id, target.id, 'a', false, undefined);
    const retry = sessionMessage(source.id, target.id, 'a', false, undefined, first);
    const edited = sessionMessage(source.id, target.id, 'b', false, undefined, first);
    expect(first.delivery).toBeUndefined();
    expect(retry.clientMessageId).toBe(first.clientMessageId);
    expect(edited.clientMessageId).not.toBe(first.clientMessageId);
  });
});
