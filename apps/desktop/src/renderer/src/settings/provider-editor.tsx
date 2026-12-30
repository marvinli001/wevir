import { isRpcError, type WevirClient } from '@wevir/client-sdk';
import { inferredReasoningEfforts, ProviderReasoningLevelSchema } from '@wevir/protocol';
import { cn } from 'cn';
import { ArrowLeft, ChevronDown, ExternalLink, Plus, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Collapse } from '@/components/collapse';
import { ErrorNote } from '@/components/error-note';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Radio, RadioGroup } from '@/components/ui/radio-group';
import { Select } from '@/components/ui/select';
import { describe } from '@/host/host-connection';
import { t } from '@/i18n';
import { formatTokens } from '@/layout/rail-model';
import { platformApi } from '@/platform/platform';
import { effortLabel } from '@/session/model-picker';
import { ImageModelsField } from './image-models';
import { catalogEntry } from './provider-catalog';
import {
  ASSUMED_CONTEXT_WINDOW,
  connectionChanged,
  contextWindowMissing,
  deepseekModelChoices,
  type FormErrors,
  hasProviderPlaceholder,
  modelReasoningEfforts,
  modelRow,
  type ProviderForm,
  placeholderError,
  toUpsertParams,
  validateForm,
} from './provider-form';
import { ProviderModelDiscovery } from './provider-model-discovery';
import { FORM_APIS } from './provider-presets';
import { VertexFields } from './vertex-fields';
import { ZuvModels } from './zuv-models';

export interface SaveOutcome {
  id: string;
  displayName: string;
  hasSecret: boolean;
  /** 改了影响连接的字段（或是新建的）：列表要丢掉旧的测试结果，有 Key 时重测。 */
  connectionChanged: boolean;
  /** Profile 已保存，但引擎没能用上新配置（ENGINE_ERROR，host-api.md §3.1）。 */
  engineError?: string;
}

/** 新增或编辑一个 Provider 的表单（字段与检查在 provider-form.ts）。 */
export function ProviderEditor({
  client,
  initial,
  takenIds,
  onSaved,
  onCancel,
}: {
  client: WevirClient;
  initial: ProviderForm;
  takenIds: string[];
  onSaved: (outcome: SaveOutcome) => Promise<void>;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<FormErrors>({});
  /** 保存失败，或 Host 退回了没有对应输入框的问题（compat 等）。 */
  const [failure, setFailure] = useState<{ title: string; items: string[] }>();
  const [saving, setSaving] = useState(false);
  const ids = useId();

  const update = (patch: Partial<ProviderForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setErrors({});
  };
  const vertex = form.kind === 'google-vertex';
  const openAI = form.kind !== 'deepseek-official';
  const zuv = form.preset?.modelCatalog === 'zuv';
  const keyURL = catalogEntry(form.preset?.id ?? '')?.keyURL;
  const name = form.editing
    ? initial.displayName
    : form.preset
      ? t(form.preset.name)
      : openAI
        ? t('provider.form.customName')
        : t('provider.catalog.deepseek');

  const urlError = placeholderError(form.baseURL) ?? errors.baseURL;
  // 普通模板聚焦 Key；资源地址有占位时先聚焦地址。
  const keyFirst = !form.editing && (form.preset !== undefined || !openAI);
  const resourceFirst = !form.editing && hasProviderPlaceholder(initial.baseURL);
  const keyField = vertex ? null : (
    <FormField id={`${ids}-key`} label={t('provider.form.apiKey')}>
      <Input
        id={`${ids}-key`}
        type="password"
        className="font-mono"
        autoComplete="off"
        spellCheck={false}
        autoFocus={keyFirst && !resourceFirst}
        value={form.apiKey}
        placeholder={
          form.hasSecret
            ? t('provider.form.apiKeyPlaceholderSet')
            : t('provider.form.apiKeyPlaceholder')
        }
        onChange={(event) => update({ apiKey: event.target.value })}
      />
    </FormField>
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const local = validateForm(form, form.editing ? [] : takenIds);
    setErrors(local);
    setFailure(undefined);
    if (Object.keys(local).length > 0) return;
    const params = toUpsertParams(form);
    const outcome: SaveOutcome = {
      id: params.id,
      displayName: params.displayName,
      hasSecret:
        (params.kind === 'google-vertex'
          ? params.serviceAccountJson !== undefined
          : params.apiKey !== undefined) || form.hasSecret,
      connectionChanged: connectionChanged(initial, form),
    };
    setSaving(true);
    try {
      await client.request('provider.upsert', params);
    } catch (error) {
      if (isRpcError(error, 'ENGINE_ERROR')) {
        await onSaved({ ...outcome, engineError: describe(error) });
        return;
      }
      setSaving(false);
      if (isRpcError(error, 'INVALID_PARAMS') && error.data?.issues.length) {
        // 适配器的检查（validateProvider）比本地的多，比如 compat 开关与协议不匹配。
        const fields: FormErrors = {};
        const rest: string[] = [];
        for (const issue of error.data.issues) {
          const key = issue.path.join('.');
          if (FIELD_KEYS.some((field) => key === field || key.startsWith(`${field}.`))) {
            fields[key] = issue.message;
          } else rest.push(issue.message);
        }
        setErrors(fields);
        if (rest.length > 0) setFailure({ title: t('provider.form.rejected'), items: rest });
        return;
      }
      setFailure({ title: t('provider.form.saveFailed', { error: describe(error) }), items: [] });
      return;
    }
    await onSaved(outcome);
  };

  return (
    <form className="space-y-5" onSubmit={submit} noValidate data-provider-form={form.kind}>
      <div className="flex items-center gap-1.5">
        <IconButton label={t('provider.form.back')} onClick={onCancel} disabled={saving}>
          <ArrowLeft />
        </IconButton>
        <h3 className="text-sm font-semibold">
          {form.editing
            ? t('provider.form.titleEdit', { name })
            : t('provider.form.titleNew', { name })}
        </h3>
      </div>

      {!vertex && form.preset && (form.preset.note || form.preset.docsURL || keyURL) && (
        <div className="space-y-1.5 rounded-lg bg-muted px-3.5 py-2.5 text-sm text-muted-foreground">
          {form.preset.note && <p>{t(form.preset.note)}</p>}
          {keyURL && (
            <button
              type="button"
              className="mr-3 inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
              onClick={() => void platformApi().openExternal(keyURL)}
            >
              {t('welcome.getKey')}
              <ExternalLink className="size-3.5" aria-hidden />
            </button>
          )}
          {form.preset.docsURL && (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
              onClick={() => void platformApi().openExternal(form.preset?.docsURL ?? '')}
            >
              {t('provider.form.docs')}
              <ExternalLink className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
      )}

      {keyFirst && keyField}

      <FormField
        id={`${ids}-name`}
        label={t('provider.form.displayName')}
        error={errors.displayName}
      >
        <Input
          id={`${ids}-name`}
          value={form.displayName}
          onChange={(event) => update({ displayName: event.target.value })}
          aria-invalid={!!errors.displayName}
        />
      </FormField>

      <FormField id={`${ids}-id`} label={t('provider.form.id')} error={errors.id}>
        <Input
          id={`${ids}-id`}
          className="font-mono"
          value={form.id}
          readOnly={form.editing || !openAI}
          disabled={form.editing || !openAI}
          spellCheck={false}
          onChange={(event) => update({ id: event.target.value })}
          aria-invalid={!!errors.id}
        />
      </FormField>

      {vertex ? (
        <>
          <VertexFields form={form} errors={errors} onChange={update} />
          <ModelsField form={form} errors={errors} onChange={update} />
          {form.api === 'anthropic-messages' && (
            <ThinkingFormatField form={form} onChange={update} />
          )}
        </>
      ) : zuv ? (
        <ZuvModels client={client} form={form} onChange={update} />
      ) : openAI ? (
        <>
          <FormField id={`${ids}-api`} label={t('provider.form.api')}>
            <Select
              id={`${ids}-api`}
              value={form.api}
              onValueChange={(api) => update({ api })}
              options={FORM_APIS.map((api) => ({
                value: api,
                label: t(`provider.form.api.${api}`),
              }))}
            />
          </FormField>
          <FormField id={`${ids}-url`} label={t('provider.form.baseURL')} error={urlError}>
            <Input
              id={`${ids}-url`}
              className="font-mono"
              value={form.baseURL}
              autoFocus={resourceFirst}
              spellCheck={false}
              placeholder="https://"
              onChange={(event) => update({ baseURL: event.target.value })}
              aria-invalid={!!urlError}
            />
          </FormField>
          <ProviderModelDiscovery client={client} form={form} onChange={update} />
          <ModelsField form={form} errors={errors} onChange={update} />
          {form.api === 'anthropic-messages' && (
            <ThinkingFormatField form={form} onChange={update} />
          )}
          <FormField
            id={`${ids}-transcription`}
            label={t('provider.form.transcriptionModels')}
            error={errors.transcriptionModels}
          >
            <Input
              id={`${ids}-transcription`}
              className="font-mono"
              value={form.transcriptionModels}
              spellCheck={false}
              placeholder="whisper-1"
              onChange={(event) => update({ transcriptionModels: event.target.value })}
              aria-invalid={!!errors.transcriptionModels}
            />
          </FormField>
          <ImageModelsField
            id={`${ids}-images`}
            client={client}
            form={form}
            error={errors.imageModels}
            onChange={update}
          />
        </>
      ) : (
        <>
          <FormField
            id={`${ids}-model`}
            label={t('provider.form.defaultModel')}
            error={errors.defaultModelId}
          >
            <Select
              id={`${ids}-model`}
              className="font-mono"
              popupClassName="font-mono"
              value={form.defaultModelId}
              onValueChange={(defaultModelId) => update({ defaultModelId })}
              options={deepseekModelChoices(form).map((id) => ({ value: id, label: id }))}
            />
          </FormField>
          <FormField
            id={`${ids}-url`}
            label={t('provider.form.baseURLOptional')}
            error={errors.baseURL}
          >
            <Input
              id={`${ids}-url`}
              className="font-mono"
              value={form.baseURL}
              spellCheck={false}
              placeholder="https://api.deepseek.com/anthropic"
              onChange={(event) => update({ baseURL: event.target.value })}
              aria-invalid={!!errors.baseURL}
            />
          </FormField>
        </>
      )}

      {!keyFirst && keyField}

      {failure && (
        <ErrorNote className="text-sm">
          <span className="block min-w-0 break-words">
            <span className="block">{failure.title}</span>
            {failure.items.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {failure.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </span>
        </ErrorNote>
      )}

      <div className="flex justify-end gap-2 border-t border-border pt-4">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          {t('provider.form.cancel')}
        </Button>
        <Button type="submit" disabled={saving} data-action="save-provider">
          {saving ? t('provider.form.saving') : t('provider.form.save')}
        </Button>
      </div>
    </form>
  );
}

/** 有输入框的字段：Host 退回的 `issues[].path` 落在这些字段（或其下）时显示在输入框旁。 */
const FIELD_KEYS = [
  'displayName',
  'id',
  'baseURL',
  'models',
  'defaultModelId',
  'vertex',
  'serviceAccountJson',
  'transcriptionModels',
  'imageModels',
];

function FormField({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <ErrorNote className="text-sm">{error}</ErrorNote>
      ) : (
        hint && <p className="text-sm text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/** OpenAI 兼容 Provider 的模型列表：每行模型 ID、上下文长度与图片输入，单选默认模型。 */
export function ModelsField({
  form,
  errors,
  onChange,
}: {
  form: ProviderForm;
  errors: FormErrors;
  onChange: (patch: Partial<ProviderForm>) => void;
}) {
  const id = useId();
  const [reasoning, setReasoning] = useState<Record<string, boolean>>({});
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const pending = useRef<string | null>(null);
  const general = errors.models ?? errors.defaultModelId;
  const setRow = (index: number, patch: Partial<ProviderForm['models'][number]>) =>
    onChange({
      models: form.models.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  const removeRow = (index: number) =>
    onChange({
      models: form.models.filter((_, i) => i !== index),
      defaultIndex:
        form.defaultIndex > index
          ? form.defaultIndex - 1
          : form.defaultIndex === index
            ? 0
            : form.defaultIndex,
    });

  useEffect(() => {
    const key = pending.current;
    if (key === null || !form.models.some((row) => row.key === key)) return;
    const input = inputs.current.get(key);
    if (!input) return;
    pending.current = null;
    input.scrollIntoView({ block: 'nearest' });
    input.focus();
  }, [form.models]);

  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-sm font-medium">{t('provider.form.models')}</legend>
      {/* 顶对齐，避免校验错误把同一行的输入框错开。 */}
      <div className="overflow-x-auto">
        <RadioGroup
          value={String(form.defaultIndex)}
          onValueChange={(value) => onChange({ defaultIndex: Number(value) })}
          aria-label={t('provider.form.defaultModel')}
          className="grid min-w-[22rem] grid-cols-[2rem_minmax(7rem,1fr)_minmax(7rem,9rem)_auto_auto] items-start gap-x-2 gap-y-1.5"
        >
          <span className="flex h-8 items-center text-xs text-muted-foreground">
            {t('provider.form.default')}
          </span>
          <span className="flex h-8 items-center text-xs text-muted-foreground">
            {t('provider.form.modelId')}
          </span>
          <span className="flex h-8 items-center text-xs text-muted-foreground">
            {t('provider.form.contextWindow')}
          </span>
          <span className="flex h-8 items-center justify-center text-xs text-muted-foreground">
            {t('provider.form.images')}
          </span>
          <span />
          {form.models.map((row, index) => {
            const idError = placeholderError(row.id) ?? errors[`models.${index}.id`];
            const contextError = errors[`models.${index}.contextWindow`];
            const contextHintId =
              !contextError && contextWindowMissing(row)
                ? `${id}-context-hint-${index}`
                : undefined;
            const efforts = modelReasoningEfforts(row);
            const inferred = inferredReasoningEfforts(row.id.trim());
            const panelId = `${id}-reasoning-${index}`;
            const open = reasoning[row.key] === true;
            return (
              <div key={row.key} className="contents" data-model-row={index}>
                <label className="flex h-8 w-8 cursor-pointer items-center justify-start">
                  <Radio value={String(index)} aria-label={t('provider.form.defaultModel')} />
                </label>
                <div>
                  <Input
                    ref={(node) => {
                      if (node) inputs.current.set(row.key, node);
                      else inputs.current.delete(row.key);
                    }}
                    className="font-mono"
                    value={row.id}
                    spellCheck={false}
                    aria-label={t('provider.form.modelId')}
                    aria-invalid={!!idError}
                    onChange={(event) => setRow(index, { id: event.target.value })}
                  />
                  {idError && <ErrorNote className="mt-1 text-sm">{idError}</ErrorNote>}
                </div>
                <div>
                  <Input
                    className="font-mono"
                    inputMode="numeric"
                    value={row.contextWindow}
                    placeholder={t('provider.form.contextWindowPlaceholder')}
                    aria-label={t('provider.form.contextWindow')}
                    aria-describedby={contextHintId}
                    aria-invalid={!!contextError}
                    onChange={(event) => setRow(index, { contextWindow: event.target.value })}
                  />
                  {contextError && <ErrorNote className="mt-1 text-sm">{contextError}</ErrorNote>}
                </div>
                <div className="flex h-8 items-center justify-center">
                  <Checkbox
                    checked={row.images}
                    onCheckedChange={(images) => setRow(index, { images })}
                    aria-label={t('provider.form.images')}
                    data-model-images={index}
                  />
                </div>
                <div className="flex h-8 items-center">
                  <IconButton
                    label={t('provider.form.removeModel', { id: row.id })}
                    disabled={form.models.length <= 1}
                    onClick={() => removeRow(index)}
                  >
                    <X />
                  </IconButton>
                </div>
                <div
                  className="col-start-2 -col-end-1 grid grid-cols-subgrid items-start"
                  data-model-reasoning={index}
                >
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={panelId}
                    onClick={() => setReasoning((current) => ({ ...current, [row.key]: !open }))}
                    className="flex min-h-7 items-center justify-self-start gap-1 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
                  >
                    <ChevronDown
                      aria-hidden
                      className={cn(
                        'size-3.5 shrink-0 transition-transform duration-200 ease-expand',
                        open && 'rotate-180',
                      )}
                    />
                    {t('provider.form.reasoning')}
                  </button>
                  {contextHintId && (
                    <p
                      id={contextHintId}
                      className="col-span-3 self-center text-xs text-muted-foreground"
                      data-context-missing={index}
                    >
                      {t('provider.form.contextWindowMissing', {
                        size: formatTokens(ASSUMED_CONTEXT_WINDOW),
                      })}
                    </p>
                  )}
                  <Collapse open={open} id={panelId} className="col-span-full">
                    <div className="mt-1.5 flex flex-wrap items-center gap-3">
                      <Select
                        className="w-auto min-w-28 max-w-48"
                        showValueTitle
                        aria-label={t('provider.form.reasoning')}
                        value={
                          efforts === undefined ? 'auto' : efforts.length === 0 ? 'fixed' : 'custom'
                        }
                        options={[
                          { value: 'auto', label: t('provider.form.reasoningAuto') },
                          { value: 'fixed', label: t('model.effort.fixed') },
                          { value: 'custom', label: t('provider.form.reasoningCustom') },
                        ]}
                        onValueChange={(mode) =>
                          setRow(index, {
                            reasoningEfforts:
                              mode === 'auto'
                                ? null
                                : mode === 'fixed'
                                  ? []
                                  : (inferred ?? ['low', 'medium', 'high']),
                          })
                        }
                      />
                      {efforts !== undefined && efforts.length !== 0
                        ? ProviderReasoningLevelSchema.options.map((level) => (
                            <label key={level} className="flex items-center gap-1.5">
                              <Checkbox
                                checked={efforts.includes(level)}
                                onCheckedChange={(checked) => {
                                  setRow(index, {
                                    reasoningEfforts: ProviderReasoningLevelSchema.options.filter(
                                      (entry) =>
                                        entry === level ? checked : efforts.includes(entry),
                                    ),
                                  });
                                }}
                              />
                              {effortLabel(level)}
                            </label>
                          ))
                        : efforts === undefined && (
                            <span className="text-xs text-muted-foreground">
                              {inferred?.map(effortLabel).join(' · ') ?? t('model.effort.fixed')}
                            </span>
                          )}
                    </div>
                  </Collapse>
                </div>
              </div>
            );
          })}
        </RadioGroup>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="ml-10"
        onClick={() => {
          const row = modelRow();
          pending.current = row.key;
          onChange({ models: [...form.models, row] });
        }}
      >
        <Plus data-icon="inline-start" />
        {t('provider.form.addModel')}
      </Button>
      {general && <ErrorNote className="text-sm">{general}</ErrorNote>}
    </fieldset>
  );
}

function ThinkingFormatField({
  form,
  onChange,
}: {
  form: ProviderForm;
  onChange: (patch: Partial<ProviderForm>) => void;
}) {
  const id = useId();
  return (
    <FormField id={id} label={t('provider.form.thinkingFormat')}>
      <Select
        id={id}
        value={form.compat?.thinkingFormat ?? 'auto'}
        options={[
          { value: 'auto', label: t('provider.form.reasoningAuto') },
          { value: 'adaptive', label: t('provider.form.thinkingAdaptive') },
          { value: 'enabled', label: t('provider.form.thinkingBudget') },
        ]}
        onValueChange={(value) => {
          const { thinkingFormat: _previous, ...compat } = form.compat ?? {};
          onChange({ compat: { ...compat, ...(value !== 'auto' && { thinkingFormat: value }) } });
        }}
      />
    </FormField>
  );
}
