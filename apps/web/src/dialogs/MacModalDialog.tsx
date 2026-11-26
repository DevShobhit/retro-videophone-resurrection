import { useEffect, useId, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import '../styles/mac-dialog.css';
export interface MacModalDialogProps {
  /** Title shown on the plate in the title bar. */
  title: string;
  /** Called on Escape. */
  onEscape(): void;
  /** Called on Enter when focus is not on a button (the default button action). */
  onEnter?(): void;
  /** `alertdialog` for messages, `dialog` for forms. */
  role?: 'alertdialog' | 'dialog';
  /** The description element id the dialog points at (set `id` on the element in children). */
  descriptionId: string;
  /** Element to focus first. Defaults to the first focusable element. */
  initialFocus?: () => HTMLElement | null;
  children: ReactNode;
}
const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';
/**
 * System 7 modal dialog shell: a dim-free full-viewport blocker, a fixed-size window with a
 * flat title bar (no close or zoom boxes), a focus trap, Escape and default-button Enter.
 * Reused by the Reflector Message and the Connect dialog (task 21.33).
 */
export function MacModalDialog(props: MacModalDialogProps): ReactElement {
  const { title, onEscape, onEnter, role = 'dialog', descriptionId, initialFocus, children } = props;
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = initialFocus?.() ?? box.current?.querySelector<HTMLElement>(FOCUSABLE) ?? box.current;
    first?.focus();
    return () => previous?.focus();
    // Focus moves once, when the dialog opens.
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
    } else if (e.key === 'Enter' && onEnter && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      e.stopPropagation();
      onEnter();
    } else if (e.key === 'Tab') {
      const items = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !box.current?.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !box.current?.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  return (
    <div className="rvr-modal-blocker" data-testid="mac-modal-blocker">
      <div
        ref={box}
        className="rvr-modal"
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="rvr-modal-title" id={titleId}>
          <span className="rvr-modal-title-plate">{title}</span>
        </div>
        <div className="rvr-modal-body">{children}</div>
      </div>
    </div>
  );
}
