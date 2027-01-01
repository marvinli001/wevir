import { formatShortcut } from '@/lib/shortcuts';
import { createPersistedStore, createStore } from '@/lib/store';

export const liveKey = formatShortcut({ code: 'KeyL', mod: true, shift: true, alt: true });
export const liveShortcut = createPersistedStore('wevir.live.shortcut', true, (raw) =>
  typeof raw === 'boolean' ? raw : undefined,
);
export const liveRegistration = createStore<'off' | 'active' | 'conflict'>('off');
