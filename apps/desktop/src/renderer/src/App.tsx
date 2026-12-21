import { CSPProvider } from '@base-ui/react/csp-provider';
import { RouterProvider } from 'react-router/dom';
import { BrowserCoordinator } from '@/browser/browser-coordinator';
import { ActionToasts } from '@/components/action-toasts';
import { ToastViewport } from '@/components/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ComputerCoordinator } from '@/computer/computer-coordinator';
import { PreventSleepCoordinator } from '@/data/prevent-sleep';
import { WorkbenchDataProvider } from '@/data/workbench-data';
import { ConnectionToast } from '@/host/connection-toast';
import { HostConnectionProvider } from '@/host/host-connection';
import { SplashGate } from '@/layout/splash';
import { McpFailureToasts } from '@/notifications/mcp-failure-toasts';
import { NotificationCoordinator } from '@/notifications/notification-coordinator';
import { capabilities } from '@/platform/platform';
import { router } from '@/routes/router';
import { OfflineLibrary } from '@/session/offline-library';
import { CustomThemeCoordinator } from '@/theme/custom-theme-coordinator';
import { RestartConfirm } from '@/updates/restart-confirm';

export function App() {
  const platform = capabilities();
  return (
    // CSP 不放行内联 <style>（src/shared/csp.ts）：Base UI 不再自己插样式标签，它需要的规则在 index.css。
    <CSPProvider disableStyleElements>
      <HostConnectionProvider>
        <CustomThemeCoordinator />
        <WorkbenchDataProvider>
          {/* 启动画面：数据就绪后撤掉（layout/splash.tsx）。 */}
          <SplashGate />
          <TooltipProvider>
            <RouterProvider router={router} />
            <OfflineLibrary />
            {/* 内置浏览器（0.33.0）：登记为浏览器提供方，转交 agent 的浏览器命令。外壳没有的功能不登记（platform/platform.ts）。 */}
            {platform.browserPane && <BrowserCoordinator />}
            {/* 电脑操作（0.114.0）：登记为提供方，弹授权框，Esc 停下时取消回合。 */}
            {platform.computerUse && <ComputerCoordinator />}
            {platform.preventSleep && <PreventSleepCoordinator />}
            {/* “重启以更新”前，有会话在进行或后台命令在跑时先确认。 */}
            {platform.updates && <RestartConfirm />}
            {/* 连接通知在窗口右下角，工作台与设置页都看得到（T5.5，U25）。 */}
            <ToastViewport>
              <ConnectionToast />
              {/* 菜单动作的失败提示（归档、分支、删除…）。 */}
              <ActionToasts />
              <McpFailureToasts />
              {/* 会话的通知（U31）：系统通知与应用内提醒。 */}
              <NotificationCoordinator />
            </ToastViewport>
          </TooltipProvider>
        </WorkbenchDataProvider>
      </HostConnectionProvider>
    </CSPProvider>
  );
}
