// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/button/button.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cn } from 'cn';
import styles from './button.module.css';
import { withClasses } from './classes';

type Variant = 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link';
type Size = 'xs' | 'sm' | 'default' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg';
type Variants = { variant?: Variant | null | undefined; size?: Size | null | undefined };

export function buttonVariants({
  variant = 'default',
  size = 'default',
  className,
  class: extra,
}: Variants & { className?: string; class?: string } = {}) {
  return cn(
    'group/button',
    styles.button,
    styles[variant ?? 'default'],
    styles[`size-${size ?? 'default'}`],
    extra,
    className,
  );
}

export function Button({
  className,
  variant,
  size,
  loading,
  children,
  disabled,
  focusableWhenDisabled,
  ...props
}: ButtonPrimitive.Props & Variants & { loading?: boolean }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      {...props}
      disabled={disabled || !!loading}
      focusableWhenDisabled={disabled ? focusableWhenDisabled : loading || focusableWhenDisabled}
      aria-busy={loading || props['aria-busy']}
      className={withClasses(buttonVariants({ variant, size }), className)}
    >
      {loading === undefined ? (
        children
      ) : (
        <>
          <span className={styles.label}>{children}</span>
          <span aria-hidden className={styles.loader}>
            <span className={styles.spinner} />
          </span>
        </>
      )}
    </ButtonPrimitive>
  );
}
