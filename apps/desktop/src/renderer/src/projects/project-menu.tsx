import { cn } from 'cn';
import { Folder, FolderPlus, X } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import {
  COMPACT_DETAIL,
  COMPACT_ICON,
  COMPACT_ITEM,
  COMPACT_RADIO_ITEM,
} from '@/components/compact-menu';
import { ScrollFade } from '@/components/scroll-fade';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
} from '@/components/ui/dropdown-menu';
import { MenuHighlight } from '@/components/ui/menu-highlight';
import type { WorkspaceEntry } from '@/data/workbench-model';
import { requestRemoveProject, useWorkspaceManagement } from '@/data/workspace-actions';
import { t } from '@/i18n';
import { abbreviateHome, parentDirectory } from '@/layout/rail-model';
import { openCreateProject } from './create-project';

interface ProjectSelection {
  currentId: string | undefined;
  workspaces: readonly WorkspaceEntry[];
  onSelect: (workspaceId: string | null) => void;
}

/**
 * 选项目的下拉菜单内容（紧凑菜单，`components/compact-menu.ts`）：每个项目一行，文件夹图标、名称与截掉开头的上一级目录
 * （`~` 开头），当前的打勾；下面是“创建项目…”，Host 能建对话时（0.39.0，照 Codex 桌面端）最下面还有“不在目录中工作”，
 * 没选项目时它打勾。项目多时列表最高 320 px，带滚动边缘渐隐，列表里放自己的高亮指示块（随列表滚动）；窗口矮、弹层放
 * 不下时只压缩项目列表（菜单的列表区改成纵向 flex，其余行不收缩），下面两项始终露出，不让整个菜单再套一层滚动条。
 * 在输入框上方的环境栏中，右键可移除对应项目，不改变当前选择。
 * `workspaces` 只放项目（`projectsOf`），`onSelect(null)` 是不在项目里。
 */
export function ProjectMenuContent({
  currentId,
  workspaces,
  onSelect,
  chats = false,
  ...props
}: ProjectSelection & {
  /** 列出“不在目录中工作”（`useChatsSupported`）。 */
  chats?: boolean;
} & Pick<ComponentProps<typeof DropdownMenuContent>, 'align' | 'side' | 'sideOffset'>) {
  const { create, remove } = useWorkspaceManagement();
  return (
    <DropdownMenuContent
      className="w-auto max-w-80 min-w-56 *:flex *:flex-col [&>*>:not(.scroll-fade)]:shrink-0"
      {...props}
    >
      <ScrollFade className="relative isolate max-h-80 min-h-0 overflow-y-auto [--scroll-fade-size:16px]">
        <MenuHighlight />
        <ProjectRows
          currentId={currentId}
          workspaces={workspaces}
          onSelect={onSelect}
          remove={remove}
        />
      </ScrollFade>
      {create && workspaces.length > 0 && <DropdownMenuSeparator />}
      {create && (
        <DropdownMenuItem onClick={() => openCreateProject()} className={COMPACT_ITEM}>
          <FolderPlus aria-hidden className={COMPACT_ICON} />
          {t('home.createProject')}
        </DropdownMenuItem>
      )}
      {chats && (
        <DropdownMenuRadioGroup value={currentId ?? ''} onValueChange={() => onSelect(null)}>
          <DropdownMenuRadioItem
            value=""
            closeOnClick
            className={COMPACT_RADIO_ITEM}
            data-testid="project-none"
          >
            <X aria-hidden className={COMPACT_ICON} />
            {t('home.workWithoutProject')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      )}
    </DropdownMenuContent>
  );
}

function ProjectRows({
  currentId,
  workspaces,
  onSelect,
  remove,
}: ProjectSelection & {
  remove: boolean;
}) {
  const [menu, setMenu] = useState<{
    id: string;
    anchor: { getBoundingClientRect: () => DOMRect };
  }>();
  const target = remove && menu && workspaces.find(({ workspace }) => workspace.id === menu.id);
  function openMenu(id: string, x: number, y: number) {
    setMenu({ id, anchor: { getBoundingClientRect: () => new DOMRect(x, y) } });
  }
  return (
    <>
      <DropdownMenuRadioGroup value={currentId ?? ''} onValueChange={(id: string) => onSelect(id)}>
        {workspaces.map(({ workspace }) => (
          <DropdownMenuRadioItem
            key={workspace.id}
            value={workspace.id}
            title={workspace.rootPath}
            onContextMenu={(event) => {
              if (!remove) return;
              event.preventDefault();
              openMenu(workspace.id, event.clientX, event.clientY);
            }}
            onKeyDown={(event) => {
              if (
                !remove ||
                !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
              )
                return;
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu(workspace.id, rect.left, rect.bottom);
            }}
            closeOnClick
            className={COMPACT_RADIO_ITEM}
          >
            <Folder aria-hidden className={COMPACT_ICON} />
            <span className="max-w-48 shrink-0 truncate">{workspace.displayName}</span>
            <span dir="rtl" className={cn(COMPACT_DETAIL, 'text-left')}>
              <bdi dir="ltr">{abbreviateHome(parentDirectory(workspace.rootPath))}</bdi>
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {target && (
        <DropdownMenuSub open onOpenChange={(open) => !open && setMenu(undefined)}>
          <DropdownMenuSubContent
            aria-label={target.workspace.displayName}
            anchor={menu.anchor}
            side="bottom"
            alignOffset={0}
            sideOffset={2}
          >
            <DropdownMenuItem
              className={COMPACT_ITEM}
              data-menu-item="remove-project"
              ref={(node) => node?.focus({ preventScroll: true })}
              onClick={() => requestRemoveProject(target)}
            >
              <X aria-hidden className={COMPACT_ICON} />
              {t('project.remove')}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  );
}

/**
 * 截掉开头、留住最后一段的路径（等宽、12 px）：容器从右往左排，省略号就落在左边；路径本身用 bdi 保持从左往右。
 */
export function StartTruncated({ text, className }: { text: string; className?: string }) {
  return (
    <span dir="rtl" className={cn('block truncate text-left font-mono text-xs', className)}>
      <bdi dir="ltr">{text}</bdi>
    </span>
  );
}
