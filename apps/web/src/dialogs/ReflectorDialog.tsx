import type { ReactElement } from 'react';
import { PixelSprite } from '../ui/PixelSprite';
import { DefaultButtonRing } from '../ui/DefaultButtonRing';
import { spriteFor } from '../ui/sprites';
import { useSettingsStore } from '../stores/settingsStore';
import { useReflectorStore } from '../stores/reflectorStore';
import { reflectorStore } from '../stores/reflectorStore';
import { MacModalDialog } from './MacModalDialog';
export interface ReflectorDialogProps {
  /** Message to show. Defaults to the reflector store; the dialog renders nothing when it is null. */
  message?: string | null;
  onClose?: () => void;
}
const DESCRIPTION_ID = 'rvr-reflector-message';
/** Mac modal "Reflector Message": document icon, the refusal text and a default OK button. */
export function ReflectorDialog(props: ReflectorDialogProps): ReactElement | null {
  const theme = useSettingsStore((s) => s.theme);
  const stored = useReflectorStore((s) => s.message);
  const message = props.message === undefined ? stored : props.message;
  if (message === null) return null;
  const close = props.onClose ?? (() => reflectorStore.getState().dismiss());
  return (
    <MacModalDialog
      title="Reflector Message"
      role="alertdialog"
      descriptionId={DESCRIPTION_ID}
      onEscape={close}
      onEnter={close}
      initialFocus={() => document.getElementById('rvr-reflector-ok')}
    >
      <div className="rvr-reflector-row">
        <PixelSprite sprite={spriteFor('document', theme)} className="rvr-reflector-icon" />
        <p id={DESCRIPTION_ID} className="rvr-reflector-text">
          {message}
        </p>
      </div>
      <div className="rvr-modal-buttons">
        <DefaultButtonRing>
          <button id="rvr-reflector-ok" type="button" className="rvr-button rvr-button-ok" onClick={close}>
            <span className="rvr-button-label">OK</span>
          </button>
        </DefaultButtonRing>
      </div>
    </MacModalDialog>
  );
}
