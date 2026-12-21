import type { PluginsList } from '@wevir/protocol';
import { useEffect, useState } from 'react';
import { Toast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { reportActionFailure } from '@/data/action-notices';
import { useWorkbenchStore } from '@/data/workbench-data';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { signInConnector } from '@/plugins/connector-login';
import { mcpSignInTarget } from '@/plugins/plugins-model';
import { paths } from '@/routes/paths';
import { router } from '@/routes/router';
import { CopyButton } from '@/session/copy-button';
import { isFresh } from './notification-model';
import { getNotificationSettings } from './notification-settings';

interface Failure {
  key: string;
  server: string;
  workspaceId: string;
  message?: string;
  open: boolean;
}

/** 只听工作台的新事件。打开历史消息、切换会话和重新挂载消息组件都不会再提醒。 */
export function McpFailureToasts() {
  const store = useWorkbenchStore();
  const { client } = useHostConnection();
  const [failures, setFailures] = useState<Failure[]>([]);
  const [plugins, setPlugins] = useState<PluginsList>();
  const manager = client?.supports('plugins') && client.can('host.manage') ? client : undefined;
  const active = failures.length > 0;

  useEffect(() => {
    return store?.onSessionEvent((event, session) => {
      if (event.type !== 'engine.notice' || event.payload.detail.kind !== 'mcp_failed') return;
      if (event.syncOrigin || !isFresh(event, Date.now()) || !getNotificationSettings().inApp)
        return;
      const { server, message } = event.payload.detail;
      const { workspaceId } = session;
      const key = `${session.id}:${event.seq}`;
      setFailures((current) => {
        // 重新加载 MCP 会让多个会话同时报告同一个服务失败。
        if (
          current.some(
            (item) => item.open && item.workspaceId === workspaceId && item.server === server,
          )
        ) {
          return current;
        }
        return [...current, { key, workspaceId, server, message, open: true }].slice(-3);
      });
    });
  }, [store]);

  useEffect(() => {
    if (!active || !manager?.supports('mcp_oauth')) return;
    const stop = manager.watchPlugins(setPlugins);
    return () => {
      stop();
      setPlugins(undefined);
    };
  }, [manager, active]);

  // 等通知离场后再释放诊断原文与插件订阅。
  useEffect(() => {
    if (failures.every((item) => item.open)) return;
    const timer = window.setTimeout(
      () => setFailures((current) => current.filter((item) => item.open)),
      400,
    );
    return () => window.clearTimeout(timer);
  }, [failures]);

  return failures.map(({ key, server, message, workspaceId, open }) => {
    const target = plugins && mcpSignInTarget(plugins, workspaceId, server, message);
    const close = () =>
      setFailures((current) =>
        current.map((item) => (item.key === key ? { ...item, open: false } : item)),
      );
    return (
      <Toast
        key={key}
        open={open}
        tone="attention"
        title={t('engineNotice.mcpFailed', { server })}
        duration={8000}
        testId="mcp-failure"
        onClose={close}
      >
        <div className="flex items-center gap-2 pt-1">
          {manager && (
            <Button
              key={target ? 'login' : 'manage'}
              size="sm"
              variant="outline"
              onClick={() => {
                close();
                if (!target) {
                  void router.navigate(paths.plugins('connectors'));
                  return;
                }
                void signInConnector(manager, target).catch((reason: unknown) =>
                  reportActionFailure(
                    t('plugins.connector.signIn.failed', { error: describe(reason) }),
                  ),
                );
              }}
            >
              {t(target ? 'plugins.connector.signInAgain' : 'rail.context.manageConnectors')}
            </Button>
          )}
          {message && <CopyButton text={message} className="text-muted-foreground" />}
        </div>
      </Toast>
    );
  });
}
