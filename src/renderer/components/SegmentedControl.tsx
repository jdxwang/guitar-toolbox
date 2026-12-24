import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  ariaLabel?: string;
  extra?: React.ReactNode;
  testId?: string;
  wide?: boolean;
  title?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  role?: 'group' | 'tablist';
  stretch?: boolean;
  className?: string;
}

interface ThumbRect {
  left: number;
  width: number;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'sm',
  role = 'group',
  stretch = false,
  className = '',
}: SegmentedControlProps<T>): React.ReactElement {
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Map<T, HTMLButtonElement | null>>(new Map());
  const [thumb, setThumb] = useState<ThumbRect | null>(null);
  const [animated, setAnimated] = useState(false);
  const hasMeasuredRef = useRef(false);

  const measure = useCallback(() => {
    const activeBtn = btnRefs.current.get(value);
    if (!activeBtn) {
      setThumb(null);
      return;
    }
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    if (width <= 0) return;

    setThumb((prev) =>
      prev && prev.left === left && prev.width === width ? prev : { left, width }
    );

    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true;
      requestAnimationFrame(() => setAnimated(true));
    }
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options]);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(track);
    const activeBtn = btnRefs.current.get(value);
    if (activeBtn) {
      observer.observe(activeBtn);
    }
    return () => observer.disconnect();
  }, [measure, value, options]);

  const isTablist = role === 'tablist';

  return (
    <div
      ref={trackRef}
      className={`segmented-control segmented-control-${size}${stretch ? ' segmented-control-stretch' : ''}${className ? ` ${className}` : ''}`}
      role={role}
      aria-label={ariaLabel}
    >
      {thumb && (
        <span
          className={`segmented-control-thumb${animated ? ' is-animated' : ''}`}
          style={{
            transform: `translateX(${thumb.left}px)`,
            width: `${thumb.width}px`,
          }}
          aria-hidden="true"
        />
      )}
      {options.map((opt) => {
        const isSelected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current.set(opt.value, el);
            }}
            type="button"
            role={isTablist ? 'tab' : undefined}
            aria-selected={isTablist ? isSelected : undefined}
            aria-pressed={isTablist ? undefined : isSelected}
            aria-label={opt.ariaLabel}
            title={opt.title}
            data-testid={opt.testId}
            className={`segmented-control-btn${isSelected ? ' is-active' : ''}${opt.wide ? ' is-wide' : ''}`}
            onClick={() => onChange(opt.value)}
          >
            <span className="segmented-control-label">{opt.label}</span>
            {opt.extra}
          </button>
        );
      })}
    </div>
  );
}
