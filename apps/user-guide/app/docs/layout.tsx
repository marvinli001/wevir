import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import Image from 'next/image';
import type { ReactNode } from 'react';
import mark from '../../../../assets/icons/exports/brand/light/mark-48.png';
import { source } from '../../lib/source';

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <DocsLayout
      tree={source.getPageTree()}
      nav={{
        url: '/docs',
        title: (
          <>
            <Image src={mark} width={23} height={23} alt="" />
            Wevir 用户手册
          </>
        ),
      }}
    >
      {children}
    </DocsLayout>
  );
}
