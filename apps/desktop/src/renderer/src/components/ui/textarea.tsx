// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/textarea/textarea.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli
import { cn } from 'cn';
import type { ComponentProps } from 'react';
import field from './field.module.css';
import styles from './textarea.module.css';

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      {...props}
      className={cn(field.field, styles.textarea, className)}
    />
  );
}
