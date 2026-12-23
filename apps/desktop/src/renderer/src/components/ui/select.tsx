// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/select/select.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli

import { Select as SelectPrimitive } from '@base-ui/react/select';
import { cn } from 'cn';
import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import menu from './dropdown-menu.module.css';
import field from './field.module.css';
import styles from './select.module.css';

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: ReactNode;
  /** 左边的图标。 */
  icon?: ReactNode;
  description?: ReactNode;
}

export function Select<Value extends string>({
  id,
  value,
  options,
  onValueChange,
  disabled,
  showValueTitle,
  className,
  popupClassName,
  'aria-label': ariaLabel,
  ...rest
}: {
  id?: string;
  value: Value;
  options: readonly SelectOption<Value>[];
  onValueChange: (value: Value) => void;
  disabled?: boolean;
  showValueTitle?: boolean;
  /** 触发按钮的额外样式（宽度、字体）。 */
  className?: string;
  popupClassName?: string;
  'aria-label'?: string;
} & Record<`data-${string}`, string | boolean | undefined>) {
  const selected = options.find((option) => option.value === value);
  return (
    <SelectPrimitive.Root
      {...(id !== undefined && { id })}
      value={value}
      items={options.map((option) => ({ value: option.value, label: option.label }))}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next as Value);
      }}
      disabled={disabled ?? false}
      modal={false}
    >
      <SelectPrimitive.Trigger
        data-slot="select-trigger"
        aria-label={ariaLabel}
        title={showValueTitle && typeof selected?.label === 'string' ? selected.label : undefined}
        className={cn(field.field, styles.trigger, className)}
        {...rest}
      >
        {selected?.icon !== undefined && (
          <span aria-hidden className={styles.icon}>
            {selected.icon}
          </span>
        )}
        <SelectPrimitive.Value className={styles.value} />
        <SelectPrimitive.Icon className={styles.chevron}>
          <ChevronDownIcon aria-hidden className="size-4" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner
          className={menu.positioner}
          sideOffset={4}
          collisionPadding={8}
          collisionAvoidance={{ side: 'flip', align: 'shift' }}
          alignItemWithTrigger={false}
        >
          <SelectPrimitive.Popup
            data-slot="select-content"
            className={cn(menu.popup, styles.popup, popupClassName)}
          >
            <SelectPrimitive.List className={menu.list}>
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  data-slot="select-item"
                  className={cn(menu.item, menu.choice)}
                >
                  {option.icon !== undefined && (
                    <span aria-hidden className={styles.icon}>
                      {option.icon}
                    </span>
                  )}
                  <span className={styles.copy}>
                    <SelectPrimitive.ItemText className={styles.value}>
                      {option.label}
                    </SelectPrimitive.ItemText>
                    {option.description && (
                      <span className={styles.description}>{option.description}</span>
                    )}
                  </span>
                  <SelectPrimitive.ItemIndicator className={menu.indicator}>
                    <CheckIcon aria-hidden className="size-4" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
