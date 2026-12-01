import { zhCN } from '@fumadocs/language/zh-cn';
import { defineTranslations } from 'fumadocs-core/i18n';
import { i18nProvider, uiTranslations } from 'fumadocs-ui/i18n';
import { RootProvider } from 'fumadocs-ui/provider/next';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import icon from '../../../assets/icons/exports/brand/light/mark-48.png';
import './style.css';

const translations = defineTranslations().extend(uiTranslations()).preset(zhCN());

export const metadata: Metadata = {
  title: { default: 'Wevir 用户手册', template: '%s · Wevir 用户手册' },
  description: 'Wevir 桌面端、命令行、网页和移动端的中文使用文档。',
  icons: { icon: icon.src },
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <RootProvider
          i18n={i18nProvider(translations)}
          search={{ options: { type: 'static', api: '/search-index.json' } }}
        >
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
