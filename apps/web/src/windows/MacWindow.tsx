import type { KeyboardEvent, ReactNode } from 'react';
import { PixelSprite } from '../ui/PixelSprite';
import { spriteFor } from '../ui/sprites';
import { useSettingsStore } from '../stores/settingsStore';
import '../styles/mac-chrome.css';

export interface MacWindowProps {
  title: string;
  /** Active windows show the pinstripes; inactive ones show a flat bar. */
  active: boolean;
  /** Resizable windows get the 15 px grow box and take Shift+arrow resize. */
  resizable: boolean;
  /** A collapsed window shows only its title bar. */
  collapsed: boolean;
  onClose: () => void;
  onZoom: () => void;
  /** Called with the title bar's arrow key presses (move, or resize with Shift). */
  onArrowKey: (key: string, shift: boolean) => void;
  onFocus?: () => void;
  /** Class that react-rnd uses as the drag handle. */
  handleClassName?: string;
  children?: ReactNode;
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * Classic Mac window chrome: 1 px outline, 18 px title bar with a close box at the left and a
 * zoom box at the right, and an optional 15 px grow box. Sizes live in `mac-chrome.css`.
 * The title bar is the focusable drag handle. The window rectangle comes from the parent.
 */
export function MacWindow({
  title,
  active,
  resizable,
  collapsed,
  onClose,
  onZoom,
  onArrowKey,
  onFocus,
  handleClassName,
  children,
}: MacWindowProps) {
  const theme = useSettingsStore((s) => s.theme);
  const onBarKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed on the close and zoom boxes keep their own meaning.
    if (e.target !== e.currentTarget || !ARROWS.has(e.key)) return;
    e.preventDefault();
    onArrowKey(e.key, e.shiftKey);
  };
  const onCloseKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
  const hint = resizable
    ? 'Arrow keys move, Shift with arrow keys resizes.'
    : 'Arrow keys move.';
  return (
    <div
      className="rvr-mac-window"
      data-active={active}
      data-collapsed={collapsed}
      data-resizable={resizable}
    >
      <div
        className={`rvr-titlebar${handleClassName ? ` ${handleClassName}` : ''}`}
        data-active={active}
        role="group"
        aria-label={`${title} window. ${hint}`}
        tabIndex={0}
        onFocus={onFocus}
        onKeyDown={onBarKeyDown}
      >
        <button
          type="button"
          className="rvr-box rvr-close-box"
          aria-label={`Close ${title}`}
          onClick={onClose}
          onKeyDown={onCloseKeyDown}
        >
          <PixelSprite sprite={spriteFor('closeBox', theme)} />
        </button>
        <span className="rvr-title-stripes" aria-hidden="true" />
        <span className="rvr-title-plate">{title}</span>
        <span className="rvr-title-stripes" aria-hidden="true" />
        <button
          type="button"
          className="rvr-box rvr-zoom-box"
          aria-label={`Zoom ${title}`}
          onClick={onZoom}
        >
          <PixelSprite sprite={spriteFor('zoomBox', theme)} />
        </button>
      </div>
      <div className="rvr-window-body">{children}</div>
      {resizable && !collapsed && (
        <div className="rvr-grow-box" aria-hidden="true">
          <PixelSprite sprite={spriteFor('growBox', theme)} />
        </div>
      )}
    </div>
  );
}
