import { hostSupports } from '@wevir/client-sdk';
import { type GatewayPrivacySettings, GatewayPrivacySettingsSchema } from '@wevir/protocol';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Switch } from '@/components/switch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useHostSettings } from '@/data/host-settings';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { CopyButton } from '@/session/copy-button';
import { LIST_CARD, type Notice, NoticeBanner, SettingsRow, SettingsSection } from './settings-ui';

export function PrivacySettings() {
  const { view } = useHostConnection();
  const { settings, editable, update } = useHostSettings();
  const privacy = settings.gatewayPrivacy ?? {};
  const supported =
    view.status === 'connected' && hostSupports(view.hello.features, 'gateway_privacy');
  const savedRules = (privacy.excludedPatterns ?? []).join('\n');
  const [rules, setRules] = useState(savedRules);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [removing, setRemoving] = useState<string>();
  useEffect(() => setRules(savedRules), [savedRules]);

  const save = async (patch: Partial<GatewayPrivacySettings>) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const next = { ...privacy, ...patch };
      if (!GatewayPrivacySettingsSchema.safeParse(next).success)
        throw new Error(t('settings.privacy.invalidRules'));
      await update({ gatewayPrivacy: next });
    } catch (reason) {
      setNotice({ tone: 'error', text: t('settings.privacy.failed', { error: describe(reason) }) });
    } finally {
      setBusy(false);
    }
  };

  const addValue = async () => {
    setBusy(true);
    setNotice(undefined);
    try {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
      const hash = [...new Uint8Array(bytes)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      await update({
        gatewayPrivacy: {
          ...privacy,
          excludedValueHashes: [...new Set([...(privacy.excludedValueHashes ?? []), hash])],
        },
      });
      setValue('');
    } catch (reason) {
      setNotice({ tone: 'error', text: t('settings.privacy.failed', { error: describe(reason) }) });
    } finally {
      setBusy(false);
    }
  };

  if (!supported)
    return <NoticeBanner notice={{ tone: 'info', text: t('settings.privacy.unsupported') }} />;
  const disabled = !editable || busy;
  return (
    <>
      <NoticeBanner notice={notice} className="mb-3" />
      <SettingsSection>
        <div className={LIST_CARD}>
          <SettingsRow
            title={t('settings.privacy.enabled')}
            control={
              <Switch
                label={t('settings.privacy.enabled')}
                checked={privacy.enabled === true}
                disabled={disabled}
                onChange={(enabled) => void save({ enabled })}
                data-action="gateway-privacy"
              />
            }
          />
          <SettingsRow
            title={t('settings.privacy.coverage')}
            control={
              <span className="text-sm text-muted-foreground">{t('settings.privacy.covered')}</span>
            }
          />
          <SettingsRow
            title={t('settings.privacy.excluded')}
            control={
              <span className="text-sm text-muted-foreground">{t('settings.privacy.outside')}</span>
            }
          />
        </div>
      </SettingsSection>
      <SettingsSection title={t('settings.privacy.exemptValues')}>
        <div className={LIST_CARD}>
          <form
            className="flex gap-2 p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void addValue();
            }}
          >
            <Input
              type="password"
              aria-label={t('settings.privacy.exemptValue')}
              autoComplete="off"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              disabled={disabled}
              maxLength={65536}
            />
            <Button
              type="submit"
              disabled={
                disabled || value === '' || (privacy.excludedValueHashes?.length ?? 0) >= 100
              }
            >
              {t('settings.privacy.add')}
            </Button>
          </form>
          {(privacy.excludedValueHashes ?? []).map((hash) => (
            <ExemptHashRow
              key={hash}
              hash={hash}
              disabled={disabled}
              onRemove={() => setRemoving(hash)}
            />
          ))}
        </div>
      </SettingsSection>
      <SettingsSection title={t('settings.privacy.exemptRules')}>
        <div className="space-y-3">
          <Textarea
            aria-label={t('settings.privacy.exemptRules')}
            value={rules}
            onChange={(event) => setRules(event.target.value)}
            disabled={disabled}
            spellCheck={false}
            className="min-h-28 font-mono text-xs"
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={disabled || rules === savedRules}
              onClick={() =>
                void save({ excludedPatterns: rules.split(/\r?\n/).filter((rule) => rule !== '') })
              }
            >
              {t('settings.privacy.save')}
            </Button>
          </div>
        </div>
      </SettingsSection>
      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        title={t('settings.privacy.remove')}
        confirmLabel={t('settings.privacy.remove')}
        onConfirm={async () => {
          if (removing === undefined) return;
          await update({
            gatewayPrivacy: {
              ...privacy,
              excludedValueHashes: privacy.excludedValueHashes?.filter((item) => item !== removing),
            },
          });
        }}
        failure={(error) => t('settings.privacy.failed', { error })}
      >
        <code className="font-mono text-xs break-all">{removing}</code>
      </ConfirmDialog>
    </>
  );
}

function ExemptHashRow({
  hash,
  disabled,
  onRemove,
}: {
  hash: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <code className="min-w-0 font-mono text-xs break-all">{hash}</code>
          <CopyButton text={hash} />
        </span>
      }
      control={
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onRemove}>
          {t('settings.privacy.remove')}
        </Button>
      }
    />
  );
}
