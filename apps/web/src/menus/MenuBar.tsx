import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { buildMenus, type MenuItem, type MenuState } from './menuModel';
import { hiddenStore } from '../stores/hiddenStore';
import { participantSelectionStore } from '../stores/participantSelectionStore';
import './menus.css';

export interface MenuBarProps {
  state: MenuState;
  onAction: (actionId: string) => void;
}

const itemRole = (kind: MenuItem['kind']) =>
  kind === 'checkbox' ? 'menuitemcheckbox' : kind === 'radio' ? 'menuitemradio' : 'menuitem';

/** Generic multicolour application icon (no Apple logo), coloured only from theme tokens. */
function AppIcon() {
  return (
    <svg className="rvr-menu-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect x="0" y="0" width="6" height="6" fill="var(--rvr-orange)" />
      <rect x="6" y="0" width="6" height="6" fill="var(--rvr-green)" />
      <rect x="0" y="6" width="6" height="6" fill="var(--rvr-purple)" />
      <rect x="6" y="6" width="6" height="6" fill="var(--rvr-icon-navy)" />
    </svg>
  );
}

export function MenuBar({ state: given, onAction }: MenuBarProps) {
  const selected = participantSelectionStore((s) => s.selected);
  const selectedHidden = hiddenStore((s) => (selected === null ? null : s.hidden.has(selected)));
  // App may supply the selected-or-only participant; otherwise use the selection store.
  const state: MenuState = {
    ...given,
    selectedParticipantHidden:
      given.selectedParticipantHidden !== undefined ? given.selectedParticipantHidden : selectedHidden,
    selectedParticipantName:
      given.selectedParticipantName !== undefined ? given.selectedParticipantName : selected,
  };
  const { menus, themeItem, demoLabel } = buildMenus(state);
  const count = menus.length + 1; // menus plus the theme item
  const [top, setTop] = useState(0); // roving tabindex target
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [itemIdx, setItemIdx] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const topRefs = useRef<Array<HTMLElement | null>>([]);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);

  const navigable = (i: number) =>
    menus[i]?.items
      .map((it, idx) => ({ it, idx }))
      .filter((x) => x.it.kind !== 'separator' && x.it.kind !== 'heading') ?? [];

  useEffect(() => {
    if (focusTick === 0) return;
    if (openIdx === null) topRefs.current[top]?.focus();
    else itemRefs.current[itemIdx]?.focus();
  }, [focusTick, openIdx, itemIdx, top]);

  const focusTop = (i: number, open: boolean) => {
    const n = (i + count) % count;
    setTop(n);
    const isMenu = n < menus.length;
    setOpenIdx(open && isMenu ? n : null);
    setItemIdx(open && isMenu ? (navigable(n)[0]?.idx ?? 0) : 0);
    setFocusTick((t) => t + 1);
  };
  const close = () => {
    setOpenIdx(null);
    setFocusTick((t) => t + 1);
  };
  const activate = (item: MenuItem) => {
    if (!item.enabled) return;
    setOpenIdx(null);
    setFocusTick((t) => t + 1);
    onAction(item.action);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const key = e.key;
    const handled = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Escape', 'Home', 'End'];
    if (!handled.includes(key)) return;
    e.preventDefault();
    if (openIdx === null) {
      if (key === 'ArrowRight') focusTop(top + 1, false);
      else if (key === 'ArrowLeft') focusTop(top - 1, false);
      else if (key === 'Home') focusTop(0, false);
      else if (key === 'End') focusTop(count - 1, false);
      else if (key === 'Enter' || key === ' ' || key === 'ArrowDown') {
        if (top < menus.length) focusTop(top, true);
        else if (key !== 'ArrowDown') activate(themeItem);
      } else if (key === 'ArrowUp' && top < menus.length) {
        const list = navigable(top);
        setOpenIdx(top);
        setItemIdx(list[list.length - 1]?.idx ?? 0);
        setFocusTick((t) => t + 1);
      }
      return;
    }
    const list = navigable(openIdx);
    const pos = Math.max(0, list.findIndex((x) => x.idx === itemIdx));
    const go = (p: number) => {
      setItemIdx(list[(p + list.length) % list.length]?.idx ?? 0);
      setFocusTick((t) => t + 1);
    };
    if (key === 'ArrowDown') go(pos + 1);
    else if (key === 'ArrowUp') go(pos - 1);
    else if (key === 'Home') go(0);
    else if (key === 'End') go(list.length - 1);
    else if (key === 'ArrowRight') focusTop(openIdx + 1, true);
    else if (key === 'ArrowLeft') focusTop(openIdx - 1, true);
    else if (key === 'Escape') close();
    else activate(menus[openIdx]!.items[itemIdx]!);
  };

  return (
    <div className="rvr-menubar-wrap">
      <AppIcon />
      <div
        className="rvr-menubar"
        role="menubar"
        aria-label="Menu bar"
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpenIdx(null);
        }}
      >
        {menus.map((menu, mi) => {
          const isOpen = openIdx === mi;
          return (
            <div className="rvr-menu-slot" key={menu.id}>
              <button
                type="button"
                role="menuitem"
                className="rvr-menu-title"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                tabIndex={top === mi ? 0 : -1}
                onFocus={() => setTop(mi)}
                ref={(el) => {
                  topRefs.current[mi] = el;
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  if (isOpen) close();
                  else focusTop(mi, true);
                }}
                onPointerEnter={() => {
                  if (openIdx !== null && openIdx !== mi) focusTop(mi, true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
                }}
              >
                {menu.label}
              </button>
              {isOpen && (
                <div className="rvr-menu" role="menu" aria-label={menu.label}>
                  {menu.items.map((item, ii) =>
                    item.kind === 'separator' ? (
                      <div key={item.id} role="separator" className="rvr-menu-sep" />
                    ) : item.kind === 'heading' ? (
                      <div key={item.id} role="presentation" className="rvr-menu-heading">
                        {item.label}
                      </div>
                    ) : (
                      <div
                        key={item.id}
                        role={itemRole(item.kind)}
                        className="rvr-menu-item"
                        tabIndex={itemIdx === ii ? 0 : -1}
                        aria-disabled={item.enabled ? undefined : true}
                        aria-checked={item.kind === 'action' ? undefined : !!item.checked}
                        aria-label={item.ariaLabel}
                        aria-description={item.description}
                        data-checked={item.checked ? 'true' : undefined}
                        ref={(el) => {
                          itemRefs.current[ii] = el;
                        }}
                        onPointerEnter={() => setItemIdx(ii)}
                        onClick={() => activate(item)}
                      >
                        <span className="rvr-menu-mark" aria-hidden="true">
                          {item.checked ? (item.kind === 'radio' ? '\u2022' : '\u2713') : ''}
                        </span>
                        {item.label}
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div className="rvr-menu-spacer" />
        {demoLabel !== null && (
          <span className="rvr-menu-demo" data-testid="demo-label">
            {demoLabel}
          </span>
        )}
        <button
          type="button"
          role="menuitem"
          className="rvr-menu-title rvr-menu-theme"
          tabIndex={top === menus.length ? 0 : -1}
          onFocus={() => setTop(menus.length)}
          ref={(el) => {
            topRefs.current[menus.length] = el;
          }}
          onClick={() => activate(themeItem)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
          }}
          onKeyUp={(e) => {
            if (e.key === ' ') e.preventDefault();
          }}
        >
          {themeItem.label}
        </button>
      </div>
    </div>
  );
}
