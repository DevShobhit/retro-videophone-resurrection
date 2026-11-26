import { MAX_CHARS, codePointLength, validateMessage, type ChatMessage } from '@rvr/core/chat';
import { filterChat, sendVisibilityKind, type ChatFilter } from '@rvr/core/desktop';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { MacScrollbar } from '../ui/MacScrollbar';
import { useChatStore } from '../stores/chatStore';
import './talk-panel.css';

export interface TalkPanelProps {
  /** Display name used as the sender. */
  selfName: string;
  /** Participants a private message can go to. v1 is two-party, so the first one is the target. */
  participants: readonly string[];
  /** Sends over the data channel. A thrown error or `false` marks the message undelivered (Requirement 6.4). */
  transmit(msg: ChatMessage): boolean | void;
  /** Injected time source. */
  now(): number;
}

const FILTERS: ReadonlyArray<{ id: ChatFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'public', label: 'Public' },
  { id: 'private', label: 'Private' },
];
const LINE = 10;

function FilterMenu(): ReactElement {
  const filter = useChatStore((s) => s.filter);
  const setFilter = useChatStore((s) => s.setFilter);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
    else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
    else return;
    e.preventDefault();
  };
  return (
    <span className="rvr-chat-filter">
      <button
        ref={button}
        type="button"
        className="rvr-button rvr-button-filter"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Filter: ${FILTERS.find((f) => f.id === filter)?.label ?? 'All'}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="rvr-button-label">Filter</span>
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Chat filter"
          className="rvr-chat-menu"
          onKeyDown={onKey}
          ref={(el) => el?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()}
        >
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="menuitemradio"
              aria-checked={filter === f.id}
              className="rvr-chat-menu-item"
              onClick={() => {
                setFilter(f.id);
                close();
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function Transcript(): ReactElement {
  const all = useChatStore((s) => s.messages);
  const viewStart = useChatStore((s) => s.viewStart);
  const filter = useChatStore((s) => s.filter);
  const messages = filterChat(all.slice(viewStart), filter);
  const view = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [size, setSize] = useState({ client: 0, content: 0 });
  const stick = useRef(true);

  const measure = (): void => {
    const el = view.current;
    if (!el) return;
    setSize({ client: el.clientHeight, content: el.scrollHeight });
  };
  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    measure();
    if (stick.current) {
      el.scrollTop = el.scrollHeight;
      setScrollTop(el.scrollTop);
    }
  }, [messages.length]);
  useEffect(() => {
    const el = view.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const move = (to: number): void => {
    const el = view.current;
    if (!el) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.min(max, Math.max(0, to));
    stick.current = el.scrollTop >= max;
    setScrollTop(el.scrollTop);
  };

  const track = Math.max(0, size.client - 30);
  const overflow = size.content > size.client && size.client > 0;
  const range = Math.max(1, size.content - size.client);
  const thumb = overflow ? Math.round((track * size.client) / size.content) : track;
  const offset = overflow ? Math.round((scrollTop / range) * (track - Math.max(15, thumb))) : 0;

  return (
    <div className="rvr-chat-transcript-row">
      <div
        ref={view}
        className="rvr-chat-transcript"
        role="log"
        aria-label="Chat transcript"
        tabIndex={0}
        onScroll={(e) => {
          stick.current = e.currentTarget.scrollTop >= e.currentTarget.scrollHeight - e.currentTarget.clientHeight;
          setScrollTop(e.currentTarget.scrollTop);
        }}
      >
        <ul className="rvr-chat-lines" aria-label="Messages">
          {messages.map((m) => (
            <li key={m.id} className="rvr-chat-line">
              <b className="rvr-chat-name">{m.sender}:</b> {m.text}
              {m.status === 'Undelivered' && <b> (undelivered)</b>}
            </li>
          ))}
        </ul>
      </div>
      <MacScrollbar
        orientation="vertical"
        active
        label="Chat transcript scroll"
        trackLength={track}
        thumbLength={thumb}
        thumbOffset={offset}
        onStep={(d) => move(scrollTop + d * LINE)}
        onPage={(d) => move(scrollTop + d * Math.max(LINE, size.client - LINE))}
      />
    </div>
  );
}

/**
 * Chat Window content (Requirement 6, 29.27 to 29.31). Messages over 1000 characters are rejected
 * with the limit shown. Filter also selects the visibility of entered messages.
 */
export function TalkPanel({ selfName, participants, transmit, now }: TalkPanelProps): ReactElement {
  const send = useChatStore((s) => s.send);
  const filter = useChatStore((s) => s.filter);
  const clearView = useChatStore((s) => s.clearView);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const target = participants[0] ?? null;
  const kind = sendVisibilityKind(filter);
  const overLimit = !validateMessage(text).ok;
  const privateWithoutTarget = kind === 'Private' && target === null;

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const v = validateMessage(text);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    if (text.trim() === '' || privateWithoutTarget) return;
    const outcome = send(
      {
        sender: selfName,
        text,
        timestamp: now(),
        visibility: kind === 'Private' && target !== null ? { kind: 'Private', target } : { kind: 'Public' },
      },
      transmit,
    );
    if (outcome.kind === 'rejected') {
      setError(outcome.error);
      return;
    }
    setError(null);
    setText('');
  };

  return (
    <div className="rvr-chat" role="group" aria-label="Chat Window">
      <Transcript />
      <div className="rvr-chat-buttons">
        <FilterMenu />
        <button type="button" className="rvr-button rvr-button-reset" onClick={clearView}>
          <span className="rvr-button-label">Reset</span>
        </button>
        <button
          type="button"
          className="rvr-button rvr-button-config"
          disabled
          aria-description="Not available in this version"
        >
          <span className="rvr-button-label">Config</span>
        </button>
        <span className="rvr-chat-count" aria-live="off">
          {codePointLength(text)}/{MAX_CHARS}
        </span>
      </div>
      <form onSubmit={submit} className="rvr-chat-entry" aria-label="Send message">
        <input
          className="rvr-chat-input"
          aria-label="Message"
          value={text}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={overLimit}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
      </form>
      {(error !== null || overLimit) && (
        <p role="alert" className="rvr-chat-error">
          {error ?? `Limit is ${MAX_CHARS} characters`}
        </p>
      )}
    </div>
  );
}
