import { participantRows, type ParticipantInfo } from '@rvr/core/desktop';
import { useState, type KeyboardEvent, type ReactElement } from 'react';
import { hiddenStore } from '../stores/hiddenStore';
import { participantSelectionStore } from '../stores/participantSelectionStore';
import './participant-list.css';

export interface ParticipantListPanelProps {
  /** Connected participants. Real ones outside Demo Mode, demo ones in Demo Mode. */
  participants: ReadonlyArray<ParticipantInfo>;
  /** Overrides the hidden store (tests). Hidden participants move to the Hidden Users group. */
  hiddenIds?: ReadonlySet<string>;
}

/** Classic CU-SeeMe Participant List: Visible Users, Hidden Users and a count footer. */
export function ParticipantListPanel({ participants, hiddenIds }: ParticipantListPanelProps): ReactElement {
  const storeHidden = hiddenStore((s) => s.hidden);
  const model = participantRows(participants, hiddenIds ?? storeHidden);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const selected = participantSelectionStore((s) => s.selected);
  const setSelected = participantSelectionStore.getState().select;

  const toggle = (id: string): void =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const onRowKey = (e: KeyboardEvent<HTMLElement>, index: number, ids: string[]): void => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const target = ids[Math.min(ids.length - 1, Math.max(0, index + step))];
    if (target === undefined) return;
    setSelected(target);
    e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(target)}"]`)?.focus();
  };

  return (
    <div className="rvr-plist" role="region" aria-label="Participants">
      <div className="rvr-plist-body">
        {model.groups.map((g) => {
          const open = !collapsed.has(g.id);
          const ids = g.rows.map((r) => r.id);
          return (
            <div key={g.id} className="rvr-plist-group" data-group={g.id}>
              <button
                type="button"
                className="rvr-plist-head"
                aria-expanded={open}
                onClick={() => toggle(g.id)}
              >
                <span className="rvr-plist-tri" data-open={open} aria-hidden="true" />
                <span>{g.label}</span>
              </button>
              {open && g.rows.length > 0 && (
                <ul className="rvr-plist-rows" role="listbox" aria-label={g.label}>
                  {g.rows.map((r, i) => {
                    const isSel = selected === r.id;
                    const tab = isSel || (selected === null && i === 0);
                    return (
                      <li
                        key={r.id}
                        role="option"
                        aria-selected={isSel}
                        aria-label={`${r.name}${r.transmittingAudio ? ', speaking' : ''}`}
                        tabIndex={tab ? 0 : -1}
                        data-row-id={r.id}
                        data-alt={i % 2 === 1}
                        className="rvr-plist-row"
                        onClick={() => setSelected(r.id)}
                        onFocus={() => setSelected(r.id)}
                        onKeyDown={(e) => onRowKey(e, i, ids)}
                      >
                        <button
                          type="button"
                          className="rvr-plist-cell rvr-plist-video"
                          data-hidden={g.id === 'hidden'}
                          aria-label={`${g.id === 'hidden' ? 'Show' : 'Hide'} video of ${r.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            hiddenStore.getState().toggle(r.id);
                          }}
                        />
                        <span
                          className="rvr-plist-cell rvr-plist-speaker"
                          data-on={r.transmittingAudio}
                          aria-hidden="true"
                        />
                        <span className="rvr-plist-name">{r.name}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      <div className="rvr-plist-footer" role="status">
        {model.footer}
      </div>
    </div>
  );
}
