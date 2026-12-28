import type { Channel, ChannelPost } from '@wevir/protocol';
import { describe, expect, it, vi } from 'vitest';
import { BotStore, PAGE_SIZE } from './bot-store';
import {
  approval,
  at,
  CHANNEL_A,
  CHANNEL_B,
  channel,
  FakeChannels,
  group,
  post,
  thread,
} from './bot-test-utils';
import { botKey } from './bots';

const KEY = botKey('mac', CHANNEL_A);

function setup(options: { posts?: number; canCreate?: boolean } = {}) {
  const host = new FakeChannels({ canCreate: options.canCreate });
  host.channels = [
    channel(CHANNEL_A, { unreadCount: 2, lastPostSeq: options.posts ?? 0 }),
    channel(CHANNEL_B, { lastPost: { seq: 1, author: 'host', preview: '早', at: at(90) } }),
  ];
  for (let seq = 1; seq <= (options.posts ?? 0); seq++) host.add(post(CHANNEL_A, seq));
  const store = new BotStore();
  store.setHosts([{ computer: 'mac', computerName: 'MacBook', client: host.client }]);
  return { host, store };
}

describe('BotStore', () => {
  it('下拉刷新重读在线电脑的助理列表', async () => {
    const { host, store } = setup();
    await vi.waitFor(() => expect(store.bot(KEY)).toBeDefined());
    host.channels = [channel(CHANNEL_A, { title: '更新后的名称' })];
    await store.refresh();
    expect(store.bot(KEY)?.name).toBe('更新后的名称');
    expect(store.bot(botKey('mac', CHANNEL_B))).toBeUndefined();
  });

  it('后台返回换连接时，即使仍在线也通知定位器重试，并使用新连接加载旧帖', async () => {
    const { host, store } = setup({ posts: 95 });
    await store.open(KEY);
    const before = store.access(KEY);
    const next = new FakeChannels();
    next.channels = host.channels;
    next.posts = host.posts;
    store.setHosts([{ computer: 'mac', computerName: 'MacBook', client: next.client }]);
    expect(store.access(KEY).online).toBe(true);
    expect(store.access(KEY).connectionVersion).toBeGreaterThan(before.connectionVersion);
    await vi.waitFor(() => expect(next.watches.has(CHANNEL_A)).toBe(true));
    await store.loadThrough(KEY, 2);
    expect(store.timeline(KEY).posts.some((p) => p.seq === 2)).toBe(true);
    expect(next.calls('channel.posts').some((params) => params.beforeSeq !== undefined)).toBe(true);
  });
  it('引用和表情写回同一帖子，通知定位可越过多页，旧 Host 不发引用字段', async () => {
    const { host, store } = setup({ posts: 95 });
    Object.assign(host.client, { chat: true, canPause: true });
    await store.loadThrough(KEY, 2);
    const root = store.timeline(KEY).posts.find((p) => p.seq === 2) as ChannelPost;
    expect(root).toBeDefined();
    await store.send(KEY, 'answer', [], [], 'client1', root.id);
    expect(host.calls('channel.post').at(-1)).toMatchObject({ replyTo: root.id });
    await store.react(KEY, root.id, '👀');
    expect(store.timeline(KEY).posts.find((p) => p.id === root.id)?.reactions).toEqual([
      { emoji: '👀', by: 'user' },
    ]);
    await store.react(KEY, root.id, null);
    expect(store.timeline(KEY).posts.find((p) => p.id === root.id)?.reactions).toEqual([]);
    await store.pause(KEY, true);
    expect(store.bot(KEY)?.state).toBe('paused');
    await store.pause(KEY, false);
    expect(store.bot(KEY)?.state).toBe('idle');
    Object.assign(host.client, { chat: false });
    await store.send(KEY, 'legacy', [], [], 'client2', root.id);
    expect(host.calls('channel.post').at(-1)).not.toHaveProperty('replyTo');
  });
  it('每台在线的电脑读自己的助理，合并成一个按最后动静排的列表', async () => {
    const { store } = setup();
    const other = new FakeChannels();
    other.channels = [channel(CHANNEL_A, { title: '代码巡检', state: 'waiting' })];
    store.setHosts([
      { computer: 'mac', computerName: 'MacBook', client: setup().host.client },
      { computer: 'studio', computerName: 'Mac Studio', client: other.client },
      { computer: 'off', computerName: 'Offline', client: undefined },
    ]);
    await vi.waitFor(() => expect(store.list).toHaveLength(3));
    expect(store.list.map((b) => [b.computerName, b.name])).toEqual([
      ['Mac Studio', '代码巡检'],
      ['MacBook', '读书笔记'],
      ['MacBook', '小管家'],
    ]);
    expect(store.loaded).toBe(true);
  });

  it('离线后助理留在列表里，电脑被移除时一起去掉', async () => {
    const { host, store } = setup();
    await vi.waitFor(() => expect(store.list).toHaveLength(2));
    store.setHosts([{ computer: 'mac', computerName: 'MacBook', client: undefined }]);
    expect(store.list).toHaveLength(2);
    expect(host.listenerCount).toBe(0);
    store.setHosts([]);
    expect(store.list).toHaveLength(0);
  });

  it('打开时取最新一页并从最后一条起看，往上翻取更早的', async () => {
    const { host, store } = setup({ posts: 45 });
    await store.open(KEY);
    expect(host.watches.get(CHANNEL_A)?.afterSeq).toBe(45);
    let timeline = store.timeline(KEY);
    expect(timeline.loading).toBe(false);
    expect(timeline.posts.map((p) => p.seq)).toEqual(
      Array.from({ length: PAGE_SIZE }, (_, i) => 45 - PAGE_SIZE + 1 + i),
    );
    expect(timeline.hasMore).toBe(true);
    await store.loadOlder(KEY);
    timeline = store.timeline(KEY);
    expect(timeline.posts).toHaveLength(45);
    expect(timeline.hasMore).toBe(false);
  });

  it('新帖、帖子与线程、审批的更新跟着订阅改', async () => {
    const { host, store } = setup({ posts: 3 });
    await store.open(KEY);
    host.posted(post(CHANNEL_A, 4));
    host.posted(post(CHANNEL_A, 4));
    expect(store.timeline(KEY).posts.map((p) => p.seq)).toEqual([1, 2, 3, 4]);
    const root = post(CHANNEL_A, 2, { routedTo: [thread(post(CHANNEL_A, 2).id).sessionId] });
    host.updated(CHANNEL_A, {
      posts: [root],
      threads: [thread(root.id)],
      approvals: [approval()],
      channel: channel(CHANNEL_A, { state: 'working' }),
    });
    const timeline = store.timeline(KEY);
    expect(timeline.posts[1]?.routedTo).toHaveLength(1);
    expect(timeline.threads).toHaveLength(1);
    expect(timeline.approvals).toHaveLength(1);
    expect(store.bot(KEY)?.state).toBe('working');
  });

  it('列表变化：版本接上就改，接不上重读；重连后重读列表与线程、审批', async () => {
    const { host, store } = setup({ posts: 3 });
    await store.open(KEY);
    host.changed({
      listVersion: 2,
      upserted: [channel(CHANNEL_B, { title: '旅行' })],
      removed: [],
    });
    expect(store.list.map((b) => b.name)).toContain('旅行');
    const lists = host.calls('channel.list').length;
    host.changed({ listVersion: 9, upserted: [], removed: [CHANNEL_B] });
    await vi.waitFor(() => expect(host.calls('channel.list')).toHaveLength(lists + 1));
    host.approvals = [approval()];
    host.changed(undefined);
    await vi.waitFor(() => expect(store.timeline(KEY).approvals).toHaveLength(1));
    expect(host.calls('channel.list')).toHaveLength(lists + 2);
  });

  it('发帖、采纳提议、批准审批', async () => {
    const { host, store } = setup({ posts: 1 });
    const suggestion = post(CHANNEL_A, 2, {
      card: { kind: 'suggestion', text: '周五前回复', status: 'open' },
    });
    host.add(suggestion);
    host.approvals = [approval()];
    await store.open(KEY);
    await store.send(KEY, '  好的  ');
    expect(host.calls('channel.post')[0]).toMatchObject({
      channelId: CHANNEL_A,
      content: [{ type: 'text', text: '好的' }],
    });
    expect(store.timeline(KEY).posts.at(-1)?.author).toEqual({ kind: 'user' });
    await store.respondSuggestion(KEY, suggestion.id, true);
    expect(store.timeline(KEY).posts[1]?.card).toMatchObject({ status: 'accepted' });
    await store.respondApproval(KEY, approval().id, 'once');
    expect(host.calls('approval.respond')).toEqual([
      { approvalId: approval().id, optionId: 'once' },
    ]);
    host.updated(CHANNEL_A, { approvals: [] });
    expect(store.timeline(KEY).decided).toEqual([{ request: approval(), decision: 'approved' }]);
  });

  it('带照片发帖、停止（0.135.0）', async () => {
    const { host, store } = setup({ posts: 1 });
    await store.open(KEY);
    const image = await store.uploadImage(KEY, 'image/jpeg', 'AAAA');
    expect(host.calls('image.upload')).toEqual([{ mimeType: 'image/jpeg', data: 'AAAA' }]);
    await store.send(KEY, '   ', [], [image]);
    expect(host.calls('channel.post')[0]).toMatchObject({ content: [image] });
    await store.send(KEY, '这张', [], [image]);
    expect(host.calls('channel.post')[1]).toMatchObject({
      content: [{ type: 'text', text: '这张' }, image],
    });
    await store.send(KEY, ' ');
    expect(host.calls('channel.post')).toHaveLength(2);
    await store.stop(KEY);
    expect(host.calls('channel.stop')).toEqual([{ channelId: CHANNEL_A }]);
  });

  it('图片分段读完；线程开在项目里时查一次项目名', async () => {
    const { host, store } = setup({ posts: 1 });
    host.threads = [
      thread(post(CHANNEL_A, 1).id, { workspaceId: 'ws_web' as never }),
      thread(post(CHANNEL_A, 1).id, { workspaceId: 'ws_gone' as never }),
    ];
    await store.open(KEY);
    await vi.waitFor(() => expect(store.projects(KEY).get('ws_web')).toBe('web'));
    expect(store.projects(KEY).has('ws_hidden')).toBe(false);
    host.updated(CHANNEL_A, { threads: host.threads });
    expect(host.calls('workspace.list')).toHaveLength(1);

    const chunks: string[] = [];
    await store.readImage(KEY, 'img_01JA2B3C4D5E6F7G8H9JKMNPQR', async (data) => {
      chunks.push(data);
    });
    expect(chunks).toEqual(['AQIDBA==', 'BQYH']);
    expect(host.calls('image.read').map((p) => p.offset)).toEqual([0, 4]);
  });

  it('已读：只在有更新的 seq 时发，并清掉未读数', async () => {
    const { host, store } = setup({ posts: 3 });
    await store.open(KEY);
    await store.markRead(KEY);
    await store.markRead(KEY);
    expect(host.calls('channel.markRead')).toEqual([{ channelId: CHANNEL_A, seq: 3 }]);
    expect(store.bot(KEY)?.unreadCount).toBe(0);
  });

  it('建助理：要有权限，协调者沿用已有助理的 Provider，没有时用第一个启用的', async () => {
    const denied = setup();
    await vi.waitFor(() => expect(denied.store.list).toHaveLength(2));
    expect(denied.store.creators()).toEqual([]);
    await expect(
      denied.store.create({
        computer: 'mac',
        name: 'x',
        description: '',
        avatar: { type: 'pebble', color: 0, seed: 0 },
      }),
    ).rejects.toThrow();

    const { host, store } = setup({ canCreate: true });
    await vi.waitFor(() => expect(store.list).toHaveLength(2));
    expect(store.creators()).toEqual([{ computer: 'mac', name: 'MacBook' }]);
    const avatar = { type: 'drop' as const, color: 1, seed: 0.5 };
    const bot = await store.create({ computer: 'mac', name: '旅行', description: '行程', avatar });
    expect(host.calls('channel.create')[0]).toEqual({
      kind: 'assistant',
      name: '旅行',
      description: '行程',
      avatar,
      coordinator: { providerId: 'prov_1' },
    });
    expect(store.bot(bot.key)?.name).toBe('旅行');

    const empty = new FakeChannels({ canCreate: true });
    const fresh = new BotStore();
    fresh.setHosts([{ computer: 'mac', computerName: 'MacBook', client: empty.client }]);
    await vi.waitFor(() => expect(empty.calls('channel.list')).toHaveLength(1));
    await fresh.create({ computer: 'mac', name: 'n', description: '', avatar });
    expect(empty.calls('channel.create')[0]).toMatchObject({
      coordinator: { providerId: 'prov_on' as NonNullable<Channel['coordinator']>['providerId'] },
    });
  });

  it('建群与改群（0.133.0）：要能改设置、有助理群、至少两个助理，成员按建的先后列出', async () => {
    const readOnly = setup();
    await vi.waitFor(() => expect(readOnly.store.list).toHaveLength(2));
    expect(readOnly.store.groupCreators()).toEqual([]);
    await expect(readOnly.store.createGroup('mac', '周会', [CHANNEL_A, CHANNEL_B])).rejects.toThrow(
      'cannot create groups',
    );

    const { host, store } = setup({ canCreate: true });
    await vi.waitFor(() => expect(store.list).toHaveLength(2));
    expect(store.groupCreators()).toEqual([{ computer: 'mac', name: 'MacBook' }]);
    expect(store.assistants('mac').map((a) => a.id)).toEqual([CHANNEL_A, CHANNEL_B]);
    const created = await store.createGroup('mac', '周会', [CHANNEL_B, CHANNEL_A]);
    expect(host.calls('channel.create')[0]).toEqual({
      kind: 'group',
      name: '周会',
      members: [CHANNEL_B, CHANNEL_A],
    });
    expect(created).toMatchObject({ kind: 'group', name: '周会' });
    expect(created.members.map((m) => m.name)).toEqual(['读书笔记', '小管家']);
    // 群不算成员可选的助理。
    expect(store.assistants('mac')).toHaveLength(2);
    await store.update(created.key, { members: [CHANNEL_A, CHANNEL_B] });
    expect(store.bot(created.key)?.members.map((m) => m.id)).toEqual([CHANNEL_A, CHANNEL_B]);

    const single = new FakeChannels({ canEdit: true });
    single.channels = [channel(CHANNEL_A), group(CHANNEL_B, '旧群', [CHANNEL_A])];
    const lone = new BotStore();
    lone.setHosts([{ computer: 'mini', computerName: 'Mini', client: single.client }]);
    await vi.waitFor(() => expect(lone.list).toHaveLength(2));
    expect(lone.groupCreators()).toEqual([]);
  });

  it('改助理：权限、模型服务与项目文件夹，改完更新列表', async () => {
    const readOnly = setup();
    await vi.waitFor(() => expect(readOnly.store.list).toHaveLength(2));
    expect(readOnly.store.access(KEY)).toEqual({
      online: true,
      connectionVersion: 2,
      canWrite: true,
      chat: false,
      panel: false,
      canPause: false,
      canEdit: false,
      canReadProviders: false,
      composer: false,
      speech: false,
    });
    expect(readOnly.store.onlineCount()).toBe(1);

    const { host, store } = setup({ canCreate: true });
    await vi.waitFor(() => expect(store.list).toHaveLength(2));
    expect(store.access(KEY)).toEqual({
      online: true,
      connectionVersion: 2,
      canWrite: true,
      chat: false,
      panel: false,
      canPause: false,
      canEdit: true,
      canReadProviders: true,
      composer: false,
      speech: false,
    });
    await store.update(KEY, { name: '大管家', folders: ['/Users/me/web'] });
    expect(host.calls('channel.update')[0]).toEqual({
      channelId: CHANNEL_A,
      name: '大管家',
      folders: ['/Users/me/web'],
    });
    expect(store.bot(KEY)?.name).toBe('大管家');
    expect(store.channel(KEY)?.assistant?.folders).toEqual(['/Users/me/web']);
    expect((await store.providers(KEY)).map((p) => p.id)).toEqual(['prov_on']);
    expect(await store.projectFolders(KEY)).toEqual(['/Users/me/api', '/Users/me/web']);

    store.setHosts([{ computer: 'mac', computerName: 'MacBook', client: undefined }]);
    expect(store.access(KEY).online).toBe(false);
    await expect(store.update(KEY, { name: 'x' })).rejects.toMatchObject({ sent: false });
  });
});
