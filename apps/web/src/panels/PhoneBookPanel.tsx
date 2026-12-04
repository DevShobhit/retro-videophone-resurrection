import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useStore, type StoreApi } from 'zustand';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '../components/ui/context-menu';
import { ContactSchema, VALIDATION_MESSAGES, type Contact } from '../phone-book/validation';
import { phoneBookStore, type PhoneBookState } from '../stores/phoneBookStore';
import { DefaultButtonRing } from '../ui/DefaultButtonRing';
import './phone-book.css';

export interface PhoneBookPanelProps {
  /** Starts a call to the contact (Requirement 19.3). */
  onCall(contact: Contact): void;
  /** Closes the Phone Book window. The Close button is disabled without it. */
  onClose?: () => void;
  /**
   * The Phone Book source: an IndexedDB-backed store by default, the in-memory demo store in Demo
   * Mode (App passes it), so Demo Mode never touches IndexedDB (Requirement 30.6).
   */
  store?: StoreApi<PhoneBookState>;
}

const NOT_AVAILABLE = 'Not available in this version';

type Mode = 'view' | 'add' | 'edit';
interface FieldErrors {
  name?: string;
  address?: string;
  root?: string;
}

/**
 * Phone Book in Mac chrome, laid out like the reference dialog: Directory Services button, list
 * box with New/Edit/Remove, a Nickname group, and Call/Close/Help (Requirement 19, 29.40, 29.41).
 * The list shows names only, never addresses.
 */
export function PhoneBookPanel({ onCall, onClose, store = phoneBookStore }: PhoneBookPanelProps): ReactElement {
  const contacts = useStore(store, (s) => s.contacts);
  const persistError = useStore(store, (s) => s.persistError);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [draft, setDraft] = useState<Contact>({ name: '', participantId: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const listRef = useRef<HTMLDivElement>(null);
  const ids = { name: useId(), address: useId(), conf: useId(), pass: useId(), list: useId() };

  useEffect(() => {
    if (!store.getState().loaded) void store.getState().load();
  }, [store]);

  // The first entry is selected when nothing (or a removed entry) is selected, as in the reference.
  const selected = contacts.find((c) => c.participantId === selectedAddress) ?? contacts[0] ?? null;
  const editing = mode !== 'view';
  const shown: Contact = editing ? draft : (selected ?? { name: '', participantId: '' });

  const startAdd = (): void => {
    setDraft({ name: '', participantId: '' });
    setErrors({});
    setMode('add');
  };
  const startEdit = (c: Contact): void => {
    setSelectedAddress(c.participantId);
    setDraft({ ...c });
    setErrors({});
    setMode('edit');
  };
  const cancel = (): void => {
    setMode('view');
    setErrors({});
  };
  const remove = (c: Contact): void => void store.getState().remove(c.participantId);

  const save = async (): Promise<void> => {
    const parsed = ContactSchema.safeParse(draft);
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] === 'participantId' ? 'address' : 'name';
        next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    const contact = { name: draft.name.trim(), participantId: draft.participantId.trim() };
    const { add, edit } = store.getState();
    const error = mode === 'edit' && selected !== null ? await edit(selected.participantId, contact) : await add(contact);
    if (error === null) {
      setSelectedAddress(contact.participantId);
      setMode('view');
      setErrors({});
      return;
    }
    setErrors(error === 'DUPLICATE' || error === 'INVALID_ID' ? { address: VALIDATION_MESSAGES[error] } : { root: VALIDATION_MESSAGES[error] });
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (contacts.length === 0) return;
    const index = Math.max(0, contacts.findIndex((c) => c.participantId === selected?.participantId));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = contacts[Math.min(contacts.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) setSelectedAddress(next.participantId);
    } else if (e.key === 'Enter' && selected !== null) {
      onCall(selected);
    } else return;
    e.preventDefault();
  };

  const rowId = (c: Contact): string => `${ids.list}-${c.participantId}`;

  return (
    <div className="rvr-pb">
      <button type="button" className="rvr-button rvr-pb-dir" disabled aria-label="Directory Services" aria-description={NOT_AVAILABLE}>
        Directory Services...
      </button>
      <div className="rvr-pb-main">
        <div
          ref={listRef}
          className="rvr-pb-list rvr-scroll"
          role="listbox"
          aria-label="Contacts"
          tabIndex={0}
          aria-activedescendant={selected ? rowId(selected) : undefined}
          onKeyDown={onListKey}
        >
          {contacts.map((c) => (
            <ContextMenu key={c.participantId}>
              <ContextMenuTrigger asChild>
                <div
                  id={rowId(c)}
                  role="option"
                  aria-selected={c.participantId === selected?.participantId}
                  className="rvr-pb-row"
                  onClick={() => {
                    if (!editing) setSelectedAddress(c.participantId);
                  }}
                  onContextMenu={() => setSelectedAddress(c.participantId)}
                  onDoubleClick={() => onCall(c)}
                >
                  {c.name}
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="rvr-pb-menu">
                <ContextMenuItem className="rvr-pb-menu-item" onSelect={() => onCall(c)}>Call</ContextMenuItem>
                <ContextMenuItem className="rvr-pb-menu-item" onSelect={() => startEdit(c)}>Edit</ContextMenuItem>
                <ContextMenuItem className="rvr-pb-menu-item" onSelect={() => remove(c)}>Delete</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ))}
        </div>
        <div className="rvr-pb-actions">
          <button type="button" className="rvr-button" aria-label="Add contact" disabled={editing} onClick={startAdd}>
            New...
          </button>
          <button
            type="button"
            className="rvr-button"
            aria-label={selected ? `Edit ${selected.name}` : 'Edit'}
            disabled={editing || selected === null}
            onClick={() => selected && startEdit(selected)}
          >
            Edit...
          </button>
          <button
            type="button"
            className="rvr-button"
            aria-label={selected ? `Delete ${selected.name}` : 'Remove'}
            disabled={editing || selected === null}
            onClick={() => selected && remove(selected)}
          >
            Remove
          </button>
        </div>
      </div>
      {persistError !== null && <p role="alert" className="rvr-pb-error">{persistError}</p>}
      <form
        className="rvr-pb-group"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (editing) void save();
        }}
      >
        <fieldset className="rvr-pb-fieldset">
          <legend className="rvr-pb-legend">Nickname</legend>
          <label htmlFor={ids.name}>Name</label>
          <input
            id={ids.name}
            className="rvr-pb-input"
            autoComplete="off"
            readOnly={!editing}
            value={shown.name}
            aria-invalid={errors.name !== undefined}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          {errors.name !== undefined && <p className="rvr-pb-error rvr-pb-span">{errors.name}</p>}
          <label htmlFor={ids.address}>Address</label>
          <input
            id={ids.address}
            className="rvr-pb-input"
            autoComplete="off"
            readOnly={!editing}
            value={shown.participantId}
            aria-invalid={errors.address !== undefined}
            onChange={(e) => setDraft({ ...draft, participantId: e.target.value })}
          />
          {errors.address !== undefined && <p className="rvr-pb-error rvr-pb-span">{errors.address}</p>}
          {errors.root !== undefined && <p role="alert" className="rvr-pb-error rvr-pb-span">{errors.root}</p>}
          <span className="rvr-pb-span rvr-pb-checks">
            <label>
              <input type="checkbox" className="rvr-checkbox" disabled aria-description={NOT_AVAILABLE} />
              Send Video
            </label>
            <label>
              <input type="checkbox" className="rvr-checkbox" disabled aria-description={NOT_AVAILABLE} />
              Receive Video
            </label>
          </span>
          <label htmlFor={ids.conf}>Conference ID</label>
          <input id={ids.conf} className="rvr-pb-input" disabled aria-description={NOT_AVAILABLE} />
          <label htmlFor={ids.pass}>Password</label>
          <input id={ids.pass} className="rvr-pb-input" type="password" disabled aria-description={NOT_AVAILABLE} />
          {editing && (
            <span className="rvr-pb-span rvr-pb-edit-actions">
              <button type="button" className="rvr-button" onClick={cancel}>
                Cancel
              </button>
              <button type="submit" className="rvr-button">
                Save
              </button>
            </span>
          )}
        </fieldset>
      </form>
      <div className="rvr-pb-bottom">
        <DefaultButtonRing>
          <button
            type="button"
            className="rvr-button rvr-pb-call"
            aria-label={selected ? `Call ${selected.name}` : 'Call'}
            disabled={editing || selected === null}
            onClick={() => selected && onCall(selected)}
          >
            Call
          </button>
        </DefaultButtonRing>
        <button type="button" className="rvr-button" aria-label="Close" disabled={onClose === undefined} onClick={onClose}>
          Close
        </button>
        <button type="button" className="rvr-button" aria-label="Help" disabled aria-description={NOT_AVAILABLE}>
          Help
        </button>
      </div>
    </div>
  );
}
