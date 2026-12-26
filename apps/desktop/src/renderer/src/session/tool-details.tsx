import { cn } from 'cn';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { Fragment, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { currentLocale, t } from '@/i18n';
import { platformApi } from '@/platform/platform';
import { CopyButton } from './copy-button';
import { FilePreviewBlock } from './file-preview';
import { filePreviews } from './file-preview-model';
import { formatJson } from './format';
import { formatFileSize } from './shared-files-model';
import { ToolImageList } from './tool-images';
import { type ToolPart, toolParameters } from './tool-model';
import { ToolResult } from './tool-result';

// 工具调用的详情（T5.3 的工具卡片展开后的内容，U2 起在工作组里逐条展开时显示）：参数与完整结果；修改与写文件（§56）是
// 按文件的预览。

/** 一次工具调用的参数与结果。`root` 是会话的工作目录（改动的文件路径相对它显示）。 */
export function ToolDetails({
  part,
  root,
  visibleTarget,
}: {
  part: ToolPart;
  root?: string;
  visibleTarget?: string | undefined;
}) {
  const previews = filePreviews(part);
  if (previews) {
    // 修改与写文件：按文件显示改动；成功时结果只是“已修改”一类的确认，不再列出。
    return (
      <div className="space-y-2">
        {previews.map((preview, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同一次改动里的文件列表不变。
          <FilePreviewBlock key={index} preview={preview} root={root} />
        ))}
        {part.status !== 'completed' && part.output && (
          <OutputText id={part.toolCallId} text={part.output.text} />
        )}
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
        {part.output?.text.trim() && <OutputText id={part.toolCallId} text={part.output.text} />}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <ToolInput part={part} target={visibleTarget} />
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
              className="truncate font-mono text-2xs text-muted-foreground"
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
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-2xs tabular-nums',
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
        <OutputText part={part} id={part.toolCallId} text={output.text} />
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

function StructuredInput({ fields }: { fields: [string, unknown][] }) {
  return (
    <dl className="grid grid-cols-[minmax(4rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {fields.map(([name, value]) => {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        const link =
          typeof value === 'string' && /^https?:\/\/\S+$/i.test(value) && URL.canParse(value);
        return (
          <Fragment key={name}>
            <dt className="max-w-36 break-all text-muted-foreground">{name}</dt>
            <dd className="min-w-0 font-mono whitespace-pre-wrap break-words">
              {link ? (
                <button
                  type="button"
                  className="max-w-full rounded-sm text-left break-all underline underline-offset-2 outline-none focus-visible:focus-ring"
                  onClick={() => void platformApi().openExternal(value)}
                >
                  {text}
                </button>
              ) : (
                text
              )}
            </dd>
          </Fragment>
        );
      })}
    </dl>
  );
}

function ToolInput({ part, target }: { part: ToolPart; target: string | undefined }) {
  const input = toolParameters(part);
  if (input && typeof input === 'object' && !Array.isArray(input) && !('$truncated' in input)) {
    const fields = Object.entries(input).filter(
      ([, value]) =>
        value !== undefined &&
        !(typeof value === 'string' && value === target && !/[\r\n]/.test(value)),
    );
    return fields.length ? (
      <Section label={t('tool.input')}>
        <StructuredInput fields={fields} />
      </Section>
    ) : null;
  }
  const { text, truncatedFrom } = formatJson(input);
  return (
    <Section label={t('tool.input')}>
      <Pre text={text} />
      {truncatedFrom !== undefined && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('tool.inputTruncated', { length: truncatedFrom })}
        </p>
      )}
    </Section>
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

function OutputText({ id, text, part }: { part?: ToolPart; id: string; text: string }) {
  return text.length > 8000 ? (
    <LargeOutput part={part} key={id} text={text} />
  ) : (
    <Pre part={part} text={text} />
  );
}

function LargeOutput({ text, part }: { part: ToolPart | undefined; text: string }) {
  const [open, setOpen] = useState(false);
  const info = useMemo(() => {
    let chars = 0;
    let end = 0;
    for (const char of text) {
      if (++chars <= 2000) end += char.length;
      if (chars > 50000) break;
    }
    return { chars, end, bytes: new TextEncoder().encode(text).byteLength };
  }, [text]);
  if (info.chars <= 8000) return <Pre part={part} text={text} />;
  return (
    <>
      <Pre part={part} text={text} limit={open ? undefined : info.end} />
      <div className="mt-1 flex items-center gap-1.5 text-xs tabular-nums">
        {info.chars > 50000 && (
          <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-icon-warning" />
        )}
        {formatFileSize(info.bytes, currentLocale())}
        <Button
          size="xs"
          variant="ghost"
          data-output-expand
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? t('message.collapse') : t('changes.expandAll')}
        </Button>
      </div>
    </>
  );
}

function Pre({
  text,
  limit,
  part,
}: {
  part?: ToolPart | undefined;
  text: string;
  limit?: number | undefined;
}) {
  const ref = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const shell = part?.display.kind === 'shell';
  useLayoutEffect(() => {
    const node = ref.current;
    if (shell && node && follow.current && text && limit === undefined)
      node.scrollTop = node.scrollHeight;
  }, [text, limit, shell]);
  const value = text.slice(0, limit);
  const Output =
    part &&
    (part.display.kind === 'read' ||
      part.display.kind === 'search' ||
      /^(?:load_)?skill$/i.test(part.toolName))
      ? 'section'
      : 'pre';
  return (
    <div className="group/pre relative">
      <Output
        aria-label={t('tool.output')}
        ref={(el: HTMLElement | null) => {
          ref.current = el;
        }}
        onScroll={(event) => {
          const el = event.currentTarget;
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 16;
        }}
        tabIndex={0}
        className={cn(
          'rounded-md border border-border bg-muted/40 py-1.5 pr-9 pl-2 font-mono text-xs whitespace-pre-wrap break-words outline-none focus-visible:focus-field',
          limit === undefined
            ? shell
              ? 'max-h-[60dvh] min-h-12 resize-y overflow-auto'
              : 'max-h-80 overflow-auto'
            : 'max-h-48 overflow-clip [mask-image:linear-gradient(to_top,transparent,black_3rem)]',
        )}
      >
        {part ? <ToolResult part={part} text={value} /> : value}
      </Output>
      {text !== '' && (
        <CopyButton
          text={text}
          className="absolute top-1 right-1 text-muted-foreground opacity-0 transition-opacity group-hover/pre:opacity-100 group-focus-within/pre:opacity-100 data-[copy-state=failed]:opacity-100 data-[copy-state=copied]:opacity-100"
        />
      )}
    </div>
  );
}
