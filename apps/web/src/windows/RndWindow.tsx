import { MENU_BAR_HEIGHT, type MacWindowId } from '@rvr/core/desktop';
import type { ReactNode } from 'react';
import { Rnd } from 'react-rnd';
import { MIN_WINDOW_SIZE, outerHeight, useLayoutStore } from './layoutStore';
import { MacWindow } from './MacWindow';

export interface RndWindowProps {
  id: MacWindowId;
  title: string;
  children?: ReactNode;
  /** Replaces the default `close(id)` of the close box. */
  onClose?: (() => void) | undefined;
}

const HANDLE_CLASS = 'rvr-drag-handle';
const CANCEL = '.rvr-box';
const GROW_ONLY = {
  top: false,
  right: false,
  bottom: false,
  left: false,
  topRight: false,
  bottomRight: true,
  bottomLeft: false,
  topLeft: false,
} as const;
const NO_RESIZE = {
  top: false,
  right: false,
  bottom: false,
  left: false,
  topRight: false,
  bottomRight: false,
  bottomLeft: false,
  topLeft: false,
} as const;
/** The invisible resize handle sits exactly on the 15x15 grow box. */
const GROW_HANDLE = { bottomRight: { right: 0, bottom: 0, width: 15, height: 15 } };

/**
 * Movable, resizable Mac window. Layout rectangles are in Desktop coordinates (y below the 20 px bar);
 * react-rnd works inside the Desktop_Area (`bounds="parent"`), so y is shifted by the bar height.
 * The title bar is the focusable handle (21.5).
 */
export function RndWindow({ id, title, children, onClose }: RndWindowProps) {
  const rect = useLayoutStore((s) => s.layout[id]);
  const isOpen = useLayoutStore((s) => s.open.includes(id));
  const z = useLayoutStore((s) => s.order.indexOf(id) + 1);
  const active = useLayoutStore((s) => {
    const top = [...s.order].reverse().find((w) => s.open.includes(w));
    return top === id;
  });
  const { setRect, focus, close, zoom, nudge } = useLayoutStore.getState();
  const canResize = !rect.collapsed;

  return (
    <Rnd
      className="rvr-window"
      data-testid={`window-${id}`}
      data-active={active}
      data-open={isOpen}
      // react-rnd sets display: inline-block inline; the frame needs a box with a definite size.
      // Closed windows are hidden with visibility, not display: none. react-rnd measures its offset
      // from the parent at mount with getBoundingClientRect; a display: none box measures at 0, 0 and
      // the window would later open at twice its stored position.
      style={{ zIndex: z, display: 'flex', visibility: isOpen ? 'visible' : 'hidden' }}
      position={{ x: rect.x, y: rect.y - MENU_BAR_HEIGHT }}
      size={{ width: rect.width, height: outerHeight(rect) }}
      minWidth={MIN_WINDOW_SIZE.width}
      minHeight={MIN_WINDOW_SIZE.height}
      dragHandleClassName={HANDLE_CLASS}
      cancel={CANCEL}
      bounds="parent"
      enableResizing={canResize ? GROW_ONLY : NO_RESIZE}
      resizeHandleStyles={GROW_HANDLE}
      onMouseDown={() => focus(id)}
      onDragStart={() => focus(id)}
      onDragStop={(_e, d) => setRect(id, { x: d.x, y: d.y + MENU_BAR_HEIGHT })}
      onResizeStop={(_e, _dir, ref, _delta, pos) =>
        setRect(id, { x: pos.x, y: pos.y + MENU_BAR_HEIGHT, width: ref.offsetWidth, height: ref.offsetHeight })
      }
    >
      <MacWindow
        title={title}
        active={active}
        resizable
        collapsed={rect.collapsed}
        handleClassName={HANDLE_CLASS}
        onFocus={() => focus(id)}
        onClose={onClose ?? (() => close(id))}
        onZoom={() => zoom(id)}
        onArrowKey={(key, shift) => nudge(id, key, shift)}
      >
        {children}
      </MacWindow>
    </Rnd>
  );
}
