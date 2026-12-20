import { cn } from 'cn';
import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { CopyButton } from './copy-button';
import { FilePreviewBlock } from './file-preview';
import { filePreviews } from './file-preview-model';
import { formatJson } from './format';
import { ToolImageList } from './tool-images';
import { type ToolPart, toolParameters } from './tool-model';

// 工具调用的详情（T5.3 的工具卡片展开后的内容，U2 起在工作组里逐条展开时显示）：参数与完整结果；修改与写文件（§56）是
// 按文件的预览。

/** 一次工具调用的参数与结果。`root` 是会话的工作目录（改动的文件路径相对它显示）。 */
export function ToolDetails({ part, root }: { part: ToolPart; root?: string }) {
  const previews = filePreviews(part);
  if (previews) {
    // 修改与写文件：按文件显示改动；成功时结果只是“已修改”一类的确认，不再列出。
    return (
      <div className="space-y-2">
        {previews.map((preview, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同一次改动里的文件列表不变。
          <FilePreviewBlock key={index} preview={preview} root={root} />
        ))}
        {part.status !== 'completed' && part.output && <Pre text={part.output.text} />}
      </div>
    );
  }
  if (part.display.kind === 'shell') {
    const input = toolParameters(part);
    const command = part.display.command ?? inputText(input, 'command');
    if (command) {
      const cwd = part.display.cwd ?? inputText(input, 'cwd') ?? root;
      return <ShellDetails part={part} command={command} cwd={cwd} />;
    }
  }
  const images = part.images ?? [];
  if (images.length > 0 && part.display.kind === 'read') {
    // 读图片（照 Claude Code）：路径与图片，不列参数；结果里有文字时接在后面。
    const path = part.display.paths?.[0] ?? part.display.summary;
    return (
      <div className="space-y-2">
        {path && (
          <p className="font-mono text-xs break-all text-muted-foreground select-text">{path}</p>
        )}
        <ToolImageList images={images} />
        {part.output?.text.trim() && <Pre text={part.output.text} />}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Section label={t('tool.input')}>
        <ToolInput part={part} />
      </Section>
      {!hostedSearchWithoutResults(part) && (
        <Section label={t('tool.output')}>
          {part.exitCode !== undefined && (
            <p className="mb-1 text-xs text-muted-foreground">
              {t('tool.exitCode', { code: part.exitCode })}
            </p>
          )}
          <ToolOutput part={part} />
        </Section>
      )}
    </div>
  );
}

function inputText(input: unknown, key: 'command' | 'cwd'): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function ShellDetails({
  part,
  command,
  cwd,
}: {
  part: ToolPart;
  command: string;
  cwd: string | undefined;
}) {
  const exit = part.exitCode;
  return (
    <section
      className="overflow-hidden rounded-lg border border-border bg-(--code-background)"
      data-shell-tool
    >
      <header className="flex items-start gap-2 border-b border-border px-2.5 py-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          {cwd && (
            <p
              className="truncate font-mono text-[11px] text-muted-foreground"
              title={cwd}
              data-shell-cwd
            >
              {cwd}
            </p>
          )}
          <p className="font-mono text-xs break-words whitespace-pre-wrap">
            <span aria-hidden className="mr-1.5 text-muted-foreground select-none">
              $
            </span>
            {command}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {exit !== undefined && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] tabular-nums',
                exit === 0 ? 'text-muted-foreground' : 'bg-muted text-foreground',
              )}
              data-shell-exit={exit}
            >
              {exit !== 0 && <CircleAlert aria-hidden className="size-3 text-icon-danger" />}
              {t('tool.exitCode', { code: exit })}
            </span>
          )}
          <CopyButton text={command} className="text-muted-foreground" />
        </div>
      </header>
      <div className="px-2.5 py-2">
        <ToolOutput part={part} />
      </div>
    </section>
  );
}

function ToolOutput({ part }: { part: ToolPart }) {
  const { output, images = [] } = part;
  return (
    <>
      {output?.text ? (
        <Pre text={output.text} />
      ) : images.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('tool.noOutput')}</p>
      ) : null}
      {output?.truncated && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('tool.outputTruncated', { length: output.originalLength ?? output.text.length })}
        </p>
      )}
      {images.length > 0 && (
        <div className={cn(output && 'mt-2')}>
          <ToolImageList images={images} />
        </div>
      )}
    </>
  );
}

/** Codex 托管的网页搜索只把结果交给模型，item 里没有结果：不写“无输出”。 */
function hostedSearchWithoutResults(part: ToolPart): boolean {
  return part.toolName === 'webSearch' && part.status === 'completed' && !part.output?.text;
}

function ToolInput({ part }: { part: ToolPart }) {
  const { text, truncatedFrom } = formatJson(toolParameters(part) ?? {});
  return (
    <>
      <Pre text={text} />
      {truncatedFrom !== undefined && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('tool.inputTruncated', { length: truncatedFrom })}
        </p>
      )}
    </>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1 text-xs font-medium text-muted-foreground">{label}</h4>
      {children}
    </section>
  );
}

function Pre({ text }: { text: string }) {
  return (
    <div className="group/pre relative">
      <pre
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动的正文要能用键盘滚动。
        tabIndex={0}
        className="max-h-80 overflow-auto rounded-md border border-border bg-muted/40 py-1.5 pr-9 pl-2 font-mono text-xs whitespace-pre-wrap break-words outline-none focus-visible:focus-field"
      >
        {text}
      </pre>
      {text !== '' && (
        <CopyButton
          text={text}
          className="absolute top-1 right-1 text-muted-foreground opacity-0 transition-opacity group-hover/pre:opacity-100 group-focus-within/pre:opacity-100 data-[copy-state=failed]:opacity-100 data-[copy-state=copied]:opacity-100"
        />
      )}
    </div>
  );
}
