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

const RANGE_SLIDER_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Home',
  'End',
]);

/**
 * Returns true when the event should stay with a dropdown or range slider
 * inside the metronome settings panel instead of triggering global shortcuts.
 *
 * - Non-preset `<select>` controls keep all keys (arrows, Space, type-ahead).
 *   The saved-presets dropdown is excluded because its `onChange` loads a
 *   preset immediately, so arrow keys while it stays focused would overwrite
 *   the current settings.
 * - Range sliders keep only slider navigation keys (arrows, PageUp/PageDown,
 *   Home/End), so Space and letter shortcuts still work after adjusting volume.
 */
export function isMetronomePanelControlKey(event: KeyboardEvent): boolean {
  const { target } = event;
  if (!(target instanceof HTMLElement)) return false;
  if (!target.closest('.metronome-popover')) return false;
  if (target.tagName === 'SELECT') {
    return !target.classList.contains('mp-preset-select');
  }
  if (target.tagName === 'INPUT') {
    const inputType = (target as HTMLInputElement).type.toLowerCase();
    return inputType === 'range' && RANGE_SLIDER_KEYS.has(event.key);
  }
  return false;
}
