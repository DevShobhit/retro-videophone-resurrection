import { useId, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import './secondary-panels.css';

export interface MacSelectProps<T extends string> {
  label: string;
  value: T | null;
  options: ReadonlyArray<readonly [T, string]>;
  onChange(value: T): void;
  disabled?: boolean;
  placeholder?: string;
}

/** Labelled native pop-up (role combobox) with square classic styling. */
export function MacSelect<T extends string>(props: MacSelectProps<T>): ReactElement {
  const { label, value, options, onChange, disabled = false, placeholder } = props;
  const id = useId();
  return (
    <div className="rvr-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="rvr-select"
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {value === null && <option value="">{placeholder ?? ''}</option>}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

export interface MacTab {
  id: string;
  label: string;
  content: ReactNode;
}

/** Classic tab strip with roving tabindex. Left and right arrows move between tabs. */
export function MacTabs(props: {
  label: string;
  tabs: readonly MacTab[];
  active: string;
  onChange(id: string): void;
}): ReactElement {
  const { label, tabs, active, onChange } = props;
  const base = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent, index: number): void => {
    const next =
      e.key === 'ArrowRight' ? (index + 1) % tabs.length : e.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1;
    const tab = tabs[next];
    if (!tab) return;
    e.preventDefault();
    onChange(tab.id);
    refs.current[next]?.focus();
  };
  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <div className="rvr-tabs">
      <div role="tablist" aria-label={label} className="rvr-tablist">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.id}`}
            aria-selected={t.id === current?.id}
            aria-controls={`${base}-panel`}
            tabIndex={t.id === current?.id ? 0 : -1}
            className="rvr-tab"
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <span className="rvr-button-label">{t.label}</span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${current?.id ?? ''}`} className="rvr-tabpanel">
        {current?.content}
      </div>
    </div>
  );
}
