// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/switch/switch.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli
import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import { cn } from 'cn';
import styles from './ui/switch.module.css';

export function Switch({
  checked,
  label,
  disabled,
  onChange,
  className,
  ...rest
}: {
  checked: boolean;
  id?: string;
  label: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  'data-action'?: string;
}) {
  return (
    <SwitchPrimitive.Root
      {...rest}
      nativeButton
      render={<button type="button" />}
      data-slot="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled ?? false}
      onCheckedChange={onChange}
      className={cn(styles.track, className)}
    >
      <SwitchPrimitive.Thumb className={styles.thumb} />
    </SwitchPrimitive.Root>
  );
}
