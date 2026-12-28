// 助理页（首页）：所有配对电脑上的助理合并成一个聊天式列表，等用户决定的在前，其余按最后动静排；行内标电脑名。右上角新建：能建群
// （有助理群、至少两个助理）时是新建助理与新建群聊的菜单；这台设备在哪台电脑上都没有建助理的权限（手机默认没有）时灰掉，列表下面说明到
// 电脑上哪里开。一台电脑都没配对时空状态换成“添加电脑”。

import { Stack, useRouter } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, Text } from 'react-native';
import { BotRow } from '../../../components/bot-row';
import { HeaderButton, HeaderMenu } from '../../../components/header-button';
import { EmptyState, Group } from '../../../components/ui';
import { t } from '../../../i18n';
import {
  useBotCreators,
  useBotStore,
  useBots,
  useGroupCreators,
  useOnlineBotHosts,
} from '../../../state/bots';
import { useMinuteClock } from '../../../state/clock';
import { usePullToRefresh } from '../../../state/refresh';
import { useComputers, useRegistry } from '../../../state/registry';
import { SPACE, TEXT, useTheme } from '../../../theme';

export default function BotsScreen() {
  const router = useRouter();
  const { loaded, bots } = useBots();
  const now = useMinuteClock();
  const theme = useTheme();
  const canCreate = useBotCreators().length > 0;
  const canGroup = useGroupCreators().length > 0;
  const online = useOnlineBotHosts();
  const paired = useComputers();
  const registry = useRegistry();
  const store = useBotStore();
  const pull = usePullToRefresh(async () => {
    await Promise.all([registry.refresh(), store.refresh()]);
  });
  const unpaired = paired.loaded && paired.computers.length === 0;
  const create = () => router.push('/new-bot');
  const forbidden =
    online > 0 && !canCreate ? (
      <Text style={[styles.note, { color: theme.mutedForeground }]}>{t('bots.newForbidden')}</Text>
    ) : undefined;
  return (
    <>
      <Stack.Screen options={{ title: t('bots.title') }} />
      {unpaired ? null : canGroup ? (
        <HeaderMenu
          sf="plus"
          md="add"
          label={t('bots.new')}
          sections={[
            {
              items: [
                ...(canCreate
                  ? [{ label: t('bots.new'), icon: 'sparkles' as const, onPress: create }]
                  : []),
                {
                  label: t('bots.newGroup'),
                  icon: 'person.3' as const,
                  onPress: () => router.push('/edit-group'),
                },
              ],
            },
          ]}
        />
      ) : (
        <HeaderButton
          sf="plus"
          md="add"
          label={t('bots.new')}
          onPress={create}
          disabled={!canCreate}
        />
      )}
      <ScrollView
        refreshControl={<RefreshControl {...pull} tintColor={theme.mutedForeground} />}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
      >
        {bots.length > 0 ? (
          <Group style={styles.list}>
            {bots.map((bot, index) => (
              <BotRow
                key={bot.key}
                bot={bot}
                now={now}
                last={index === bots.length - 1}
                onPress={() => router.push({ pathname: '/bot/[key]', params: { key: bot.key } })}
              />
            ))}
          </Group>
        ) : unpaired ? (
          <EmptyState
            icon={{ ios: 'laptopcomputer.and.iphone', android: 'devices' }}
            title={t('computers.empty')}
            action={{
              title: t('computers.add'),
              icon: { ios: 'qrcode.viewfinder', android: 'qr_code_scanner' },
              onPress: () => router.push('/add'),
            }}
          />
        ) : (
          loaded && (
            <EmptyState
              icon={{ ios: 'sparkles', android: 'auto_awesome' }}
              title={t('bots.empty')}
              {...(canCreate && {
                action: {
                  title: t('bots.new'),
                  icon: { ios: 'plus', android: 'add' },
                  onPress: create,
                },
              })}
            />
          )
        )}
        {forbidden}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: SPACE.page, paddingBottom: 120 },
  list: { marginTop: 8 },
  note: { fontSize: TEXT.small, lineHeight: 20, marginTop: 12, marginHorizontal: 6 },
});
