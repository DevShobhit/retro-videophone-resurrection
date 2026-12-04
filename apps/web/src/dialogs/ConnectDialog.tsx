import { useId, useState, type ReactElement } from 'react';
import { parsePeerId } from '@rvr/core/desktop';
import { DefaultButtonRing } from '../ui/DefaultButtonRing';
import { dialogStore, useDialogStore } from '../stores/dialogStore';
import { MacModalDialog } from './MacModalDialog';
import '../styles/mac-controls.css';
export const CONNECT_ERROR = 'Enter a valid Participant ID: 1 to 64 letters, digits, dots, colons, dashes or underscores.';
export interface ConnectDialogProps {
  /** Starts the call. Same path as the Phone Book call action. */
  onConnect(contact: { name: string; participantId: string }): void;
}
/** Mac modal "Connect": Participant ID field, default Connect button and Cancel (File > Connect...). */
export function ConnectDialog(props: ConnectDialogProps): ReactElement | null {
  const open = useDialogStore((s) => s.connectOpen);
  if (!open) return null;
  return <ConnectForm onConnect={props.onConnect} />;
}
function ConnectForm({ onConnect }: ConnectDialogProps): ReactElement {
  const fieldId = useId();
  const errorId = useId();
  const descId = useId();
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  const close = (): void => dialogStore.getState().closeConnect();
  const connect = (): void => {
    const id = parsePeerId(value);
    if (id === null) {
      setInvalid(true);
      return;
    }
    close();
    onConnect({ name: id, participantId: id });
  };
  return (
    <MacModalDialog
      title="Connect"
      descriptionId={descId}
      onEscape={close}
      onEnter={connect}
      initialFocus={() => document.getElementById(fieldId)}
    >
      <label htmlFor={fieldId} id={descId} className="rvr-connect-label">
        Participant ID of the other person:
      </label>
      <input
        id={fieldId}
        type="text"
        className="rvr-text-field"
        value={value}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setInvalid(false);
        }}
      />
      <p id={errorId} role="alert" className="rvr-connect-error">
        {invalid ? CONNECT_ERROR : ''}
      </p>
      <div className="rvr-modal-buttons rvr-connect-buttons">
        <button type="button" className="rvr-button rvr-button-ok" onClick={close}>
          <span className="rvr-button-label">Cancel</span>
        </button>
        <DefaultButtonRing>
          <button type="button" className="rvr-button rvr-button-ok" onClick={connect}>
            <span className="rvr-button-label">Connect</span>
          </button>
        </DefaultButtonRing>
      </div>
    </MacModalDialog>
  );
}
