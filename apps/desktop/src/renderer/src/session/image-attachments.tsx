import { ErrorNote } from '@/components/error-note';
import { SimulatorAnnotator } from '@/simulator/simulator-annotator';
import { useTranscriptSessionId } from './fold-state';
// 消息里的图片（0.28.0）：上传、按引用读回、输入框上方的缩略图与消息里的图片、点开的大图。规则在 composer-images.ts。
// 图片一律用 data URL 显示（CSP 的 img-src 只放行 'self' 与 data:）。

import type { WevirClient } from '@wevir/client-sdk';
import { hostSupports } from '@wevir/client-sdk';
import type { ImageId, UserImageMimeType, UserImagePart } from '@wevir/protocol';
import { cn } from 'cn';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useWorkbenchProviders } from '@/data/workbench-data';
import { useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { LruMap } from '@/lib/lru';
import { base64Of, modelAcceptsImages } from './composer-images';
import { RemoveAttachmentButton } from './pasted-text';

/** data URL 的 UTF-16 字节预算；正在显示的图片仍由组件持有。 */
const CACHE_LIMIT = 40;
const CACHE_MAX_BYTES = 16 * 1024 * 1024;
const cache = new LruMap<ImageId, { data: Promise<string>; bytes: number }>(CACHE_LIMIT, {
  maxWeight: CACHE_MAX_BYTES,
  weigh: (entry) => entry.bytes,
});

function remember(imageId: ImageId, data: Promise<string>): Promise<string> {
  cache.set(imageId, { data, bytes: 0 });
  data.then(
    (src) => {
      if (cache.get(imageId)?.data !== data) return;
      const bytes = src.length * 2;
      if (bytes > CACHE_MAX_BYTES) cache.delete(imageId);
      else cache.set(imageId, { data, bytes });
    },
    () => {
      if (cache.get(imageId)?.data === data) cache.delete(imageId);
    },
  );
  return data;
}

/** 能不能给这个模型发图片：Host 有 `user_images`，模型列表没说它不收（`modelAcceptsImages`）。 */
export function useAcceptsImages(
  choice: { providerId: string; modelId: string } | undefined,
): boolean {
  const { client } = useHostConnection();
  const providers = useWorkbenchProviders();
  if (choice === undefined || client === undefined) return false;
  // 重连时上传请求会排队，沿用最近一次握手的能力，避免把截图误判成不支持的文件。
  if (!hostSupports(client.hello.features, 'user_images')) return false;
  const provider = providers?.find((candidate) => candidate.id === choice.providerId);
  return modelAcceptsImages(provider, choice.modelId);
}

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('cannot read the image'));
    reader.readAsDataURL(file);
  });
}

/** 传给 Host。返回的引用指向 Host 规范化后的字节。 */
export async function uploadImage(
  client: WevirClient,
  dataUrl: string,
  mimeType: UserImageMimeType,
  name?: string,
): Promise<UserImagePart> {
  const { image } = await client.request('image.upload', {
    mimeType,
    data: base64Of(dataUrl),
    ...(name !== undefined && name !== '' && { name: name.slice(0, 255) }),
  });
  return image;
}

/** 按引用读回一张图片（`image.read`，大的分几段）。 */
export function readImage(client: WevirClient, part: UserImagePart): Promise<string> {
  const cached = cache.get(part.imageId);
  if (cached) return cached.data;
  const load = async () => {
    const first = await client.request('image.read', { imageId: part.imageId });
    let binary = atob(first.data);
    if (binary.length >= first.size) return `data:${first.mimeType};base64,${first.data}`;
    // 大的图片分几段读；每段是独立的 base64，先解开再合起来。
    while (binary.length < first.size) {
      const next = await client.request('image.read', {
        imageId: part.imageId,
        offset: binary.length,
      });
      const chunk = atob(next.data);
      if (chunk.length === 0) break;
      binary += chunk;
    }
    return `data:${first.mimeType};base64,${btoa(binary)}`;
  };
  return remember(part.imageId, load());
}

/** 一张消息里的图片：读回来之前（与还没有图片时）是 undefined。 */
export function useImageData(part: UserImagePart | undefined): { src?: string; failed: boolean } {
  const { client } = useHostConnection();
  const [state, setState] = useState<{ src?: string; failed: boolean }>({ failed: false });
  useEffect(() => {
    if (!client || part === undefined) return;
    let live = true;
    setState({ failed: false });
    readImage(client, part).then(
      (src) => live && setState({ src, failed: false }),
      () => live && setState({ failed: true }),
    );
    return () => {
      live = false;
    };
  }, [client, part]);
  return state;
}

/** 点开的大图。 */
export function ImagePreview({
  src,
  name,
  draftKey,
  replace,
  onClose,
}: {
  src: string | undefined;
  draftKey?: string;
  replace?: string | undefined;
  name?: string;
  onClose: () => void;
}) {
  const session = useTranscriptSessionId();
  const { client } = useHostConnection();
  const key = draftKey ?? session;
  return (
    <Dialog open={src !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="w-auto max-w-[min(90vw,1200px)] p-2 sm:max-w-[min(90vw,1200px)]"
        data-testid="image-preview"
      >
        <DialogTitle className="sr-only">{name ?? t('image.preview')}</DialogTitle>
        {src && (
          <EditableImage
            key={src}
            src={src}
            alt={name ?? t('image.preview')}
            save={
              key && client
                ? async (dataUrl) => {
                    const { attachDraftImage } = await import('./composer');
                    await attachDraftImage(
                      key,
                      client,
                      { dataUrl, mimeType: 'image/png', name: 'annotation.png' },
                      replace,
                    );
                    onClose();
                  }
                : undefined
            }
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 输入框附件条里的一张缩略图：传完之前转圈，右上角移除。 */
export function ComposerThumb({
  src,
  name,
  uploading,
  onRemove,
  onOpen,
}: {
  src: string | undefined;
  name?: string;
  uploading: boolean;
  onRemove: () => void;
  onOpen: () => void;
}) {
  return (
    <div className="relative size-14 shrink-0" data-testid="composer-image">
      <button
        type="button"
        onClick={onOpen}
        disabled={!src}
        aria-label={name ?? t('image.preview')}
        className="size-full overflow-hidden rounded-xl border border-border bg-muted outline-none focus-visible:focus-field"
      >
        <img src={src} alt="" className={cn('size-full object-cover', uploading && 'opacity-50')} />
      </button>
      {uploading && (
        <LoaderCircle
          aria-hidden
          className="pointer-events-none absolute inset-0 m-auto size-4 animate-spin text-foreground"
        />
      )}
      <RemoveAttachmentButton
        label={t('composer.removeImage')}
        {...(name && { name })}
        action="remove-image"
        onClick={onRemove}
      />
    </div>
  );
}

/** 消息里的图片：一行缩略图，按像素比例占位，点开看大图。 */
export function MessageImages({
  images,
  className,
}: {
  images: readonly UserImagePart[];
  className?: string | undefined;
}) {
  const [open, setOpen] = useState<{ src: string; name?: string }>();
  return (
    <div
      className={cn('flex max-w-[85%] flex-wrap justify-end gap-1.5', className)}
      data-testid="message-images"
    >
      {images.map((image) => (
        <MessageImage
          key={image.imageId}
          image={image}
          onOpen={(src) => setOpen({ src, ...(image.name !== undefined && { name: image.name }) })}
        />
      ))}
      <ImagePreview src={open?.src} name={open?.name} onClose={() => setOpen(undefined)} />
    </div>
  );
}

/** 缩略图的高度（px）；宽度按像素比例，最宽 240。 */
const THUMB_HEIGHT = 128;

function MessageImage({ image, onOpen }: { image: UserImagePart; onOpen: (src: string) => void }) {
  const { src, failed } = useImageData(image);
  const ratio =
    image.width !== undefined && image.height !== undefined ? image.width / image.height : 1;
  const width = Math.min(240, Math.max(48, Math.round(THUMB_HEIGHT * ratio)));
  return (
    <button
      type="button"
      disabled={src === undefined}
      onClick={() => src && onOpen(src)}
      aria-label={image.name ?? t('image.preview')}
      data-image-id={image.imageId}
      style={{ width, height: THUMB_HEIGHT }}
      className="overflow-hidden rounded-lg border border-border bg-card outline-none focus-visible:focus-field"
    >
      {src ? (
        <img src={src} alt={image.name ?? ''} className="size-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center text-xs text-muted-foreground">
          {failed ? t('image.unavailable') : null}
        </span>
      )}
    </button>
  );
}

function EditableImage({
  src,
  alt,
  save,
}: {
  src: string;
  alt: string;
  save: ((url: string) => Promise<void>) | undefined;
}) {
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState<string>();
  const scale = size
    ? Math.min(1, (innerHeight * 0.7) / size.height, Math.min(1150, innerWidth * 0.85) / size.width)
    : 1;
  const display = size && { width: size.width * scale, height: size.height * scale };
  return (
    <div className="flex flex-col items-center gap-2">
      {edit && size && display ? (
        <div style={display}>
          <SimulatorAnnotator
            toolbar={toolbar}
            image={{ ...size, dataUrl: src }}
            display={display}
            radius={8}
            onCancel={() => setEdit(false)}
            onDone={async (url) => {
              try {
                await save?.(url);
              } catch (reason) {
                setError(String(reason));
              }
            }}
          />
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          onLoad={(e) =>
            setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
          }
          className="max-h-[80vh] max-w-full rounded-lg object-contain"
        />
      )}
      {save && !edit && (
        <button type="button" className="text-xs" onClick={() => setEdit(true)}>
          {t('simulator.annotate')}
        </button>
      )}
      <div ref={setToolbar} className="relative flex justify-center" />
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
