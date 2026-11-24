import type { WindowId } from '@rvr/core/theme';
import type { KeyboardEvent, ReactNode } from 'react';
import { Rnd } from 'react-rnd';
import { MIN_WINDOW_SIZE, applyArrowKey, useLayoutStore } from './layoutStore';

export interface RndWindowProps {
  id: WindowId;
  title: string;
  children?: ReactNode;
}

const HANDLE_CLASS = 'rvr-titlebar';

/** Movable, resizable window. The title bar is focusable and takes arrow keys (21.5). */
export function RndWindow({ id, title, children }: RndWindowProps) {
  const rect = useLayoutStore((s) => s.layout[id]);
  const z = useLayoutStore((s) => s.order.indexOf(id) + 1);
  const active = useLayoutStore((s) => s.order[s.order.length - 1] === id);
  const setRect = useLayoutStore((s) => s.setRect);
  const focus = useLayoutStore((s) => s.focus);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = applyArrowKey(rect, e.key, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    setRect(id, next);
  };

  return (
    <Rnd
      className="rvr-window"
      data-testid={`window-${id}`}
      data-active={active}
      // react-rnd sets display: inline-block inline; the body needs the flex column to get a height.
      style={{ zIndex: z, display: 'flex' }}
      position={{ x: rect.x, y: rect.y }}
      size={{ width: rect.width, height: rect.height }}
      minWidth={MIN_WINDOW_SIZE.width}
      minHeight={MIN_WINDOW_SIZE.height}
      dragHandleClassName={HANDLE_CLASS}
      bounds="parent"
      onMouseDown={() => focus(id)}
      onDragStart={() => focus(id)}
      onDragStop={(_e, d) => setRect(id, { x: d.x, y: d.y })}
      onResizeStop={(_e, _dir, ref, _delta, pos) =>
        setRect(id, {
          x: pos.x,
          y: pos.y,
          width: ref.offsetWidth,
          height: ref.offsetHeight,
        })
      }
    >
      <div
        className={HANDLE_CLASS}
        data-active={active}
        role="group"
        aria-label={`${title} window. Arrow keys move, Shift with arrow keys resizes.`}
        tabIndex={0}
        onFocus={() => focus(id)}
        onKeyDown={onKeyDown}
      >
        {title}
      </div>
      <div className="rvr-window-body">{children}</div>
    </Rnd>
  );
}
