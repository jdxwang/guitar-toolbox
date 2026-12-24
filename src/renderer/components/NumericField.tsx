import React, { useRef, useState } from 'react';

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
  const [draft, setDraft] = useState<string | null>(null);
  const skipNextBlurRef = useRef(false);

  const commitDraft = () => {
    const current = draft;
    setDraft(null);
    if (current === null) return;
    const parsed = Number.parseInt(current, 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(min, Math.min(max, Math.round(parsed)));
      onCommit(clamped);
    }
  };

  return (
    <label className={`ui-numeric-field${className ? ` ${className}` : ''}`}>
      <span>{label}</span>
      <input
        type="text"
        inputMode="numeric"
        className="input ui-numeric-input"
        aria-label={ariaLabel}
        disabled={disabled}
        value={draft ?? String(value)}
        onFocus={() => {
          skipNextBlurRef.current = false;
          setDraft(String(value));
        }}
        onChange={(e) => setDraft(e.target.value)}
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
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            skipNextBlurRef.current = true;
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
};
