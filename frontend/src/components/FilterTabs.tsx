import { KeyboardEvent, useRef } from 'react';

export interface FilterTabOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  activeClassName?: string;
  inactiveClassName?: string;
  id?: string;
}

export interface FilterTabsProps<T extends string> {
  options: FilterTabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  mode?: 'toggle' | 'tablist';
  ariaLabel: string;
  className?: string;
  buttonClassName?: string;
  activeClassName?: string;
  inactiveClassName?: string;
}

const DEFAULT_BUTTON_CLASS =
  'px-4 py-2 rounded-lg font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2';
const DEFAULT_ACTIVE_CLASS = 'bg-blue-600 text-white';
const DEFAULT_INACTIVE_CLASS = 'bg-white text-gray-700 hover:bg-gray-100';

export default function FilterTabs<T extends string>({
  options,
  value,
  onChange,
  mode = 'toggle',
  ariaLabel,
  className = 'flex gap-2',
  buttonClassName = DEFAULT_BUTTON_CLASS,
  activeClassName = DEFAULT_ACTIVE_CLASS,
  inactiveClassName = DEFAULT_INACTIVE_CLASS,
}: FilterTabsProps<T>) {
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const isTablist = mode === 'tablist';

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!isTablist || options.length === 0) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      onChange(options[nextIndex].value);
      buttonRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div
      role={isTablist ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={className}
    >
      {options.map((option, index) => {
        const isActive = option.value === value;
        const stateClass = isActive
          ? (option.activeClassName ?? activeClassName)
          : (option.inactiveClassName ?? inactiveClassName);

        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            id={option.id}
            type="button"
            role={isTablist ? 'tab' : undefined}
            aria-selected={isTablist ? isActive : undefined}
            aria-pressed={!isTablist ? isActive : undefined}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={`${buttonClassName} ${stateClass}`.trim()}
          >
            {option.count !== undefined ? `${option.label} (${option.count})` : option.label}
          </button>
        );
      })}
    </div>
  );
}
