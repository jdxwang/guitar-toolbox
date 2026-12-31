import React, { useRef, useState } from 'react';

export interface NumericInputProps {
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
  onStep?: (delta: number) => void;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
  testId?: string;
}

export const NumericInput: React.FC<NumericInputProps> = ({
  value,
  min,
  max,
  onCommit,
  onStep,
  ariaLabel,
  className = '',
  disabled = false,
  testId,
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const skipNextBlurRef = useRef(false);

  const commitValue = (raw: string | null) => {
    if (raw === null || raw.length === 0 || !/^\d+$/.test(raw)) {
      return;
    }
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(min, Math.min(max, parsed));
      onCommit(clamped);
    }
  };

  const commitDraft = () => {
    const current = draft;
    setDraft(null);
    commitValue(current);
  };

  const applyInsertedText = (input: HTMLInputElement, inserted: string) => {
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const candidate = input.value.slice(0, start) + inserted + input.value.slice(end);
    const trimmed = candidate.trim();
    if (/^\d+$/.test(trimmed)) {
      setDraft(trimmed);
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      className={className}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      value={draft ?? String(value)}
      onFocus={() => {
        skipNextBlurRef.current = false;
      }}
      onChange={(e) => {
        const next = e.target.value;
        if (/^\d*$/.test(next)) {
          setDraft(next);
        } else {
          const trimmed = next.trim();
          if (/^\d+$/.test(trimmed)) {
            setDraft(trimmed);
          }
        }
      }}
      onPaste={(e) => {
        e.preventDefault();
        applyInsertedText(e.currentTarget, e.clipboardData.getData('text'));
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (disabled) return;
        const trimmed = e.dataTransfer.getData('text').trim();
        if (/^\d+$/.test(trimmed)) {
          setDraft(trimmed);
          e.currentTarget.focus();
        }
      }}
      onBlur={() => {
        if (skipNextBlurRef.current) {
          skipNextBlurRef.current = false;
          return;
        }
        commitDraft();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commitDraft();
          skipNextBlurRef.current = true;
          e.currentTarget.blur();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          skipNextBlurRef.current = true;
          setDraft(null);
          e.currentTarget.blur();
          return;
        }
        if (onStep && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          if (e.ctrlKey || e.altKey || e.metaKey) {
            return;
          }
          e.preventDefault();
          if (draft !== null) {
            commitValue(draft);
            setDraft(null);
          }
          const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1);
          onStep(delta);
          return;
        }
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (!/^[0-9]$/.test(e.key)) {
            e.preventDefault();
          }
        }
      }}
    />
  );
};

export interface NumericFieldProps {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
  disabled?: boolean;
  className?: string;
}

export const NumericField: React.FC<NumericFieldProps> = ({
  label,
  ariaLabel,
  value,
  min,
  max,
  onCommit,
  disabled = false,
  className = '',
}) => {
  return (
    <label className={`ui-numeric-field${className ? ` ${className}` : ''}`}>
      <span>{label}</span>
      <NumericInput
        className="input ui-numeric-input"
        ariaLabel={ariaLabel}
        value={value}
        min={min}
        max={max}
        onCommit={onCommit}
        disabled={disabled}
      />
    </label>
  );
};
