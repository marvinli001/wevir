// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/input/input.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli
import { Input as InputPrimitive } from '@base-ui/react/input';
import { cn } from 'cn';
import type { ComponentProps } from 'react';
import { RollingNumber } from '@/components/rolling-number';
import fieldStyles from './field.module.css';
import styles from './input.module.css';

export function Input({
  className,
  rollingNumber,
  value,
  type = 'text',
  ...props
}: ComponentProps<'input'> & { rollingNumber?: boolean }) {
  const numericField = rollingNumber && (type === 'number' || type === 'text');
  const showNumber =
    typeof value === 'number' || (typeof value === 'string' && /^[+-]?[\d.,]+$/.test(value));
  const field = (
    <InputPrimitive
      data-slot="input"
      {...props}
      type={type}
      value={value}
      className={cn(
        fieldStyles.field,
        styles.input,
        (numericField || type === 'number') && 'tabular-nums',
        !numericField && className,
      )}
    />
  );
  if (!numericField) return field;
  return (
    <span
      className={cn(styles.numberField, className)}
      data-rolling-value={showNumber || undefined}
    >
      {field}
      {showNumber && (
        <span aria-hidden className={styles.number}>
          <RollingNumber value={String(value)} />
        </span>
      )}
    </span>
  );
}
