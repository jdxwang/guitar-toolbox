const TEXT_ENTRY_INPUT_TYPES = new Set([
  'text',
  'search',
  'number',
  'email',
  'url',
  'password',
  'tel',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
]);

/**
 * Returns true only when the event target is a text-entry control
 * (text/search/number/date/etc. input, textarea, or contenteditable).
 * Non-text controls (select, checkbox, range slider, button) return false
 * so global shortcuts win outside text fields.
 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const inputType = ((target as HTMLInputElement).type || 'text').toLowerCase();
    return TEXT_ENTRY_INPUT_TYPES.has(inputType);
  }
  return false;
}

/**
 * Returns true when the event target is a dropdown or range slider inside
 * the metronome settings panel so those controls keep arrow, Space, and
 * type-ahead keys instead of triggering global shortcuts.
 */
export function isMetronomePanelControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (!target.closest('.metronome-popover')) return false;
  if (target.tagName === 'SELECT') return true;
  if (target.tagName === 'INPUT') {
    return (target as HTMLInputElement).type.toLowerCase() === 'range';
  }
  return false;
}
