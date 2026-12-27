// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/context-menu/context-menu.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli

import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu';
import { cn } from 'cn';
import type * as React from 'react';
import { withClasses } from './classes';
import styles from './context-menu.module.css';
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from './dropdown-menu';
import menu from './dropdown-menu.module.css';
import { MenuHighlight } from './menu-highlight';

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuTrigger({ ...props }: ContextMenuPrimitive.Trigger.Props) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />;
}

function ContextMenuContent({
  className,
  ...props
}: ContextMenuPrimitive.Popup.Props & { children?: React.ReactNode }) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        className={menu.positioner}
        side="inline-end"
        collisionPadding={8}
        collisionAvoidance={{ side: 'flip', align: 'shift' }}
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={withClasses(cn(menu.popup, styles.menu), className)}
          {...props}
        >
          <div className={menu.list}>
            <MenuHighlight />
            {props.children}
          </div>
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DropdownMenuItem as ContextMenuItem,
  DropdownMenuSeparator as ContextMenuSeparator,
  DropdownMenuSub as ContextMenuSub,
  DropdownMenuSubContent as ContextMenuSubContent,
  DropdownMenuSubTrigger as ContextMenuSubTrigger,
};
