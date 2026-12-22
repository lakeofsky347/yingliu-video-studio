import type { CSSProperties } from 'react';
import { Icon } from './icons.tsx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: string;
  title?: string;
  disabled?: boolean;
  tone?: 'default' | 'reference';
}

/**
 * DSH-style segmented control with a sliding physical indicator pill.
 * Uses arithmetic CSS variables (--dsh-segment-count / --dsh-segment-index) so
 * the indicator moves smoothly on GPU transform without DOM measurement.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  mode = 'radio',
  compact = false,
  className = '',
  fullWidth = false,
}: {
  options: readonly SegmentedOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  label: string;
  mode?: 'radio' | 'group';
  compact?: boolean;
  className?: string;
  fullWidth?: boolean;
}) {
  const activeIndex = Math.max(0, options.findIndex(item => item.value === value));
  const hasSelection = value !== null && options.some(item => item.value === value);
  const tabbableIndex = options[activeIndex]?.value === value && !options[activeIndex]?.disabled
    ? activeIndex : options.findIndex(item => !item.disabled);
  const style = {
    '--dsh-segment-count': String(Math.max(1, options.length)),
    '--dsh-segment-index': String(activeIndex),
  } as CSSProperties;

  return (
    <div
      className={`vs-segmented vs-seg-animated ${compact ? 'is-compact' : ''} ${fullWidth ? 'is-full' : ''} ${className}`.trim()}
      role={mode === 'radio' ? 'radiogroup' : 'group'}
      aria-label={label}
      style={style}
    >
      {hasSelection && options.length > 0 && <span className="vs-seg-indicator" aria-hidden="true" />}
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            type="button"
            key={option.value}
            role={mode === 'radio' ? 'radio' : undefined}
            aria-label={option.label}
            aria-checked={mode === 'radio' ? active : undefined}
            aria-pressed={mode === 'group' ? active : undefined}
            tabIndex={mode === 'radio' ? (index === tabbableIndex ? 0 : -1) : undefined}
            disabled={option.disabled}
            title={option.title ?? option.label}
            className={`${active ? 'is-active' : ''} ${option.tone === 'reference' ? 'is-reference' : ''}`.trim()}
            onClick={() => onChange(option.value)}
            onKeyDown={event => {
              if (mode !== 'radio' || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const enabled = options.map((item, i) => ({ item, i })).filter(({ item }) => !item.disabled);
              const current = enabled.findIndex(({ i }) => i === index);
              const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
              const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1) : enabled[(current + direction + enabled.length) % enabled.length];
              if (!next) return;
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[next.i]?.focus();
              onChange(next.item.value);
            }}
          >
            {option.icon && <Icon name={option.icon} />}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
