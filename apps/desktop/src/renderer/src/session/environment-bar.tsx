import { cn } from 'cn';
import {
  Check,
  ChevronRight,
  Copy,
  Folder,
  FolderCog,
  GitFork,
  Laptop,
  Layers,
  Settings,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { COMPACT_DETAIL, COMPACT_ICON, COMPACT_ITEM } from '@/components/compact-menu';
import { Hint } from '@/components/hint';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isChats, projectsOf, type WorkspaceEntry } from '@/data/workbench-model';
import {
  environmentSummary,
  useActiveEnvironment,
  type WorktreeChoice,
} from '@/environments/environments';
import { t } from '@/i18n';
import { platformApi } from '@/platform/platform';
import { useChatsSupported } from '@/projects/chats';
import { ProjectMenuContent, StartTruncated } from '@/projects/project-menu';
import { paths } from '@/routes/paths';
import { WorktreeStart } from './worktree-start';

/** “已复制”停留多久。 */
const COPIED_MS = 1500;

const ITEM =
  'inline-flex h-7 min-w-0 items-center gap-1.5 px-2 text-xs text-soft-foreground [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';

/**
 * 新会话输入框上方的环境栏（U12，照 Codex 桌面端）：在哪个项目里（点开换项目或创建项目）、在哪里运行（此计算机；Host 能单独
 * 新开 worktree 时点开选“此计算机 / 新工作树”，照 Claude Code 桌面端），右边的齿轮是本地环境的设置。首页与新会话草稿页用，
 * 作为 `Composer` 的 `tray`。
 */
export function EnvironmentBar({
  current,
  workspaces,
  onSelect,
  worktree,
}: {
  /** 选的项目；不在项目里（0.39.0）时省略，“对话”工作区也算不在项目里。 */
  current: WorkspaceEntry | undefined;
  workspaces: readonly WorkspaceEntry[];
  onSelect: (workspaceId: string | null) => void;
  /** 页面的 `useWorktreeChoice`（建会话时也要用，所以由页面读）。 */
  worktree: WorktreeChoice;
}) {
  const chats = useChatsSupported();
  const workspace = current && !isChats(current.workspace) ? current.workspace : undefined;
  // 新会话页选中的环境（U22.1）。
  const environment = useActiveEnvironment(workspace?.id);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="sm" />}
          data-testid="environment-project"
          className={cn(ITEM, 'max-w-60')}
        >
          <Folder aria-hidden />
          <span className={cn('truncate', !workspace && !chats && 'text-muted-foreground')}>
            {workspace?.displayName ?? t(chats ? 'home.noProject' : 'home.chooseProject')}
          </span>
        </DropdownMenuTrigger>
        <ProjectMenuContent
          currentId={workspace?.id}
          workspaces={projectsOf(workspaces)}
          onSelect={onSelect}
          chats={chats}
          side="top"
          sideOffset={6}
        />
      </DropdownMenu>
      {environment && (
        <Hint label={environmentSummary(environment)}>
          <span className={ITEM} data-testid="environment-name">
            <Layers aria-hidden />
            <span className="truncate">{environment.name}</span>
          </span>
        </Hint>
      )}
      {worktree.supported ? (
        <LocationMenu choice={worktree} />
      ) : (
        <span className={ITEM} data-testid="environment-location">
          <Laptop aria-hidden />
          {t('environment.local')}
        </span>
      )}
      {workspace && worktree.supported && !worktree.unavailable && (
        <WorktreeStart className={ITEM} id={workspace.id} local={() => worktree.choose(false)} />
      )}
      <span className="flex-1" />
      <EnvironmentSettings rootPath={workspace?.rootPath} />
    </>
  );
}

/**
 * “此计算机 ▾”（0.18.0）：此计算机或新工作树。新工作树用不上时（选了环境、没有项目、不是 git 仓库）变灰并写明原因，选过的也按
 * 此计算机算。
 */
function LocationMenu({ choice }: { choice: WorktreeChoice }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" />}
        data-testid="environment-location"
        className={ITEM}
      >
        {choice.active ? <GitFork aria-hidden /> : <Laptop aria-hidden />}
        {choice.active ? t('worktree.new') : t('environment.local')}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        sideOffset={6}
        align="start"
        className="w-auto max-w-72 min-w-44"
      >
        <LocationItem
          icon={<Laptop />}
          label={t('environment.local')}
          selected={!choice.active}
          onClick={() => choice.choose(false)}
          testId="location-local"
        />
        <LocationItem
          icon={<GitFork />}
          label={t('worktree.new')}
          reason={choice.unavailable}
          selected={choice.active}
          onClick={() => choice.choose(true)}
          testId="location-worktree"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 菜单的一项（紧凑菜单）；给了 `reason` 就是不可选的，原因弱色写在名称后面。 */
function LocationItem({
  icon,
  label,
  reason,
  selected,
  onClick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  reason?: string | undefined;
  selected: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <DropdownMenuItem
      closeOnClick
      disabled={reason !== undefined}
      onClick={onClick}
      data-testid={testId}
      className={COMPACT_ITEM}
    >
      <span className={cn('flex shrink-0', COMPACT_ICON)}>{icon}</span>
      <span className="shrink-0">{label}</span>
      <span className={COMPACT_DETAIL}>{reason}</span>
      {selected && <Check aria-hidden />}
    </DropdownMenuItem>
  );
}

/** 齿轮点开的“本地环境”：工作目录（点一下复制路径）与项目设置。 */
function EnvironmentSettings({ rootPath }: { rootPath: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    if (rootPath)
      void platformApi()
        .copyText(rootPath)
        .then(() => setCopied(true));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <IconButton
            label={t('environment.settings')}
            size="icon-xs"
            className="text-muted-foreground aria-expanded:bg-muted aria-expanded:text-foreground"
            data-testid="environment-settings"
          >
            <Settings />
          </IconButton>
        }
      />
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="w-72 gap-0 p-1"
        data-testid="environment-popover"
      >
        <p className="px-2 pt-1 pb-1 text-xs text-muted-foreground">{t('environment.settings')}</p>
        <Row icon={<Laptop />} label={t('environment.location')}>
          <span className="text-muted-foreground">{t('environment.local')}</span>
        </Row>
        <Row
          icon={<Folder />}
          label={t('environment.directory')}
          disabled={!rootPath}
          onClick={copy}
          title={rootPath && t('environment.copyPath')}
        >
          {rootPath ? (
            <StartTruncated text={rootPath} className="max-w-40 text-muted-foreground" />
          ) : (
            <span className="text-muted-foreground">{t('environment.noDirectory')}</span>
          )}
          {rootPath &&
            (copied ? (
              <Check
                aria-label={t('environment.copied')}
                className="confirm-pop text-icon-success"
              />
            ) : (
              <Copy aria-hidden />
            ))}
        </Row>
        <div className="-mx-1 my-1 h-px bg-border" />
        <Row
          icon={<FolderCog />}
          label={t('environment.projectSettings')}
          onClick={() => {
            setOpen(false);
            navigate(paths.settings('workspaces'), { state: { from: location } });
          }}
        >
          <ChevronRight aria-hidden />
        </Row>
      </PopoverContent>
    </Popover>
  );
}

/** 弹层里的一行：左边图标与名称，右边是值或箭头；给了 `onClick` 才是按钮。 */
function Row({
  icon,
  label,
  children,
  onClick,
  disabled,
  title,
}: {
  icon: ReactNode;
  label: string;
  children?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  title?: string | undefined;
}) {
  const content = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="shrink-0">{label}</span>
      <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
        {children}
      </span>
    </>
  );
  const className = 'flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-sm';
  if (!onClick) return <div className={className}>{content}</div>;
  return (
    <Hint label={title}>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={cn(className, 'justify-start')}
      >
        {content}
      </Button>
    </Hint>
  );
}
