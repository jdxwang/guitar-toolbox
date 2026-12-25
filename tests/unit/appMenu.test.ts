import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { buildAppMenuTemplate } from '../../src/main/appMenu';

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu) : []),
  ]);
}

describe('Application menu', () => {
  it.each([true, false])('has no Reload item or shortcut when packaged (isMac: %s)', (isMac) => {
    const items = flatten(buildAppMenuTemplate({ isMac, onReload: null }));
    expect(items.some((i) => /reload/i.test(`${i.id} ${i.label} ${i.role}`))).toBe(false);
    // The viewMenu role would bring Electron's own Reload item back
    expect(items.some((i) => i.role === 'viewMenu')).toBe(false);
    expect(items.some((i) => /\+R$/.test(String(i.accelerator)))).toBe(false);
  });

  it('keeps Reload and Force Reload in development', () => {
    const onReload = vi.fn();
    const items = flatten(buildAppMenuTemplate({ isMac: false, onReload }));
    for (const id of ['reload', 'force-reload']) {
      (items.find((i) => i.id === id)!.click as () => void)();
    }
    expect(onReload.mock.calls).toEqual([[false], [true]]);
  });
});
