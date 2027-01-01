import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import './DropdownSelect.css';

export type DropdownOption<T extends string | number> = {
  value: T;
  label: React.ReactNode;
  testId?: string;
};

type DropdownSelectProps<T extends string | number> = {
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  testId?: string;
  triggerTestId?: string;
  menuAccentColor?: string;
  renderTrigger: (selected: DropdownOption<T>, isOpen: boolean) => React.ReactNode;
};

const MENU_MAX_HEIGHT = 280;
const MENU_GAP = 4;
const MENU_MARGIN = 8;

function valuesEqual<T extends string | number>(a: T, b: T): boolean {
  return String(a) === String(b);
}

export function DropdownSelect<T extends string | number>({ value, options, onChange, ariaLabel, className, testId, triggerTestId, menuAccentColor, renderTrigger }: DropdownSelectProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  // Where the open menu goes; null until that is worked out.
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const menuId = useId();

  const selected = options.find((o) => valuesEqual(o.value, value)) ?? options[0];

  // Opens under the trigger, or above it when there is more room there, and never past the window's edges.
  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) {
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const menu = menuRef.current;
    const wanted = Math.min(MENU_MAX_HEIGHT, (menu?.scrollHeight ?? 0) + 2);
    const below = window.innerHeight - rect.bottom - MENU_GAP - MENU_MARGIN;
    const above = rect.top - MENU_GAP - MENU_MARGIN;
    const openUp = wanted > below && above > below;
    const left = Math.max(MENU_MARGIN, Math.min(rect.left, window.innerWidth - (menu?.offsetWidth ?? 0) - MENU_MARGIN));
    setMenuStyle({
      left,
      minWidth: Math.min(rect.width, window.innerWidth - 2 * MENU_MARGIN),
      maxWidth: window.innerWidth - 2 * MENU_MARGIN,
      maxHeight: Math.min(MENU_MAX_HEIGHT, Math.max(96, openUp ? above : below)),
      ...(openUp ? { bottom: window.innerHeight - rect.top + MENU_GAP } : { top: rect.bottom + MENU_GAP }),
    });
  }, []);

  const close = useCallback(() => setIsOpen(false), []);

  const closeToTrigger = useCallback(() => {
    setIsOpen(false);
    triggerRef.current?.focus();
  }, []);

  const toggle = useCallback(() => setIsOpen((open) => !open), []);

  useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }
    updateMenuPosition();
    return () => setMenuStyle(null);
  }, [isOpen, updateMenuPosition]);

  // The menu takes the focus once it is in place: the selected option, or the first one.
  const isPlaced = menuStyle !== null;
  useLayoutEffect(() => {
    if (!isPlaced) {
      return;
    }
    const menu = menuRef.current;
    (menu?.querySelector<HTMLElement>('[aria-selected="true"]') ?? menu?.querySelector<HTMLElement>('[role="option"]'))?.focus();
  }, [isPlaced]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      close();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeToTrigger();
      }
    };

    const onScrollOrResize = () => updateMenuPosition();

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [close, closeToTrigger, isOpen, updateMenuPosition]);

  const handleSelect = (next: T) => {
    if (!valuesEqual(next, value)) {
      onChange(next);
    }
    closeToTrigger();
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
    const current = items.indexOf(document.activeElement as HTMLElement);
    const targets: Record<string, number> = { ArrowDown: Math.min(current + 1, items.length - 1), ArrowUp: Math.max(current - 1, 0), Home: 0, End: items.length - 1 };
    const target = items[targets[event.key]];
    if (!target) {
      return;
    }
    event.preventDefault();
    target.focus();
  };

  return (
    <div ref={rootRef} className={['dropdown-select', className].filter(Boolean).join(' ')} data-testid={testId}>
      <button
        ref={triggerRef}
        type="button"
        className="dropdown-select-trigger"
        onClick={toggle}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        data-testid={triggerTestId}
      >
        {selected ? renderTrigger(selected, isOpen) : null}
      </button>

      {isOpen && selected
        ? createPortal(
            <ul
              ref={menuRef}
              id={menuId}
              className={['dropdown-select-menu', menuAccentColor ? 'dropdown-select-menu--accent' : ''].filter(Boolean).join(' ')}
              style={{ ...menuStyle, ['--dropdown-accent' as string]: menuAccentColor }}
              role="listbox"
              aria-label={ariaLabel}
              onKeyDown={handleMenuKeyDown}
            >
              {options.map((option) => (
                <li key={String(option.value)} role="presentation">
                  <button
                    type="button"
                    className={['dropdown-select-option', valuesEqual(option.value, value) ? 'dropdown-select-option--selected' : ''].filter(Boolean).join(' ')}
                    role="option"
                    aria-selected={valuesEqual(option.value, value)}
                    data-testid={option.testId}
                    onClick={() => handleSelect(option.value)}
                  >
                    {option.label}
                  </button>
                </li>
              ))}
            </ul>,
            document.body
          )
        : null}
    </div>
  );
}
