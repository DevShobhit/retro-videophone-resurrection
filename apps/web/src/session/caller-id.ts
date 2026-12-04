import type { SignalMessage } from '@rvr/contracts/signaling';
import type { Clock } from '@rvr/core/clock';
import type { PhoneBook } from '../phone-book/idb-store';

/** Unanswered Caller_ID_Alerts are declined after this long (Requirement 3.5). */
export const CALLER_ID_TIMEOUT_MS = 30_000;

export type PendingAlertState = 'Ringing' | 'Accepted' | 'Declined' | 'Missed';

export interface PendingAlert {
  readonly sessionId: string;
  readonly fromParticipant: string;
  /** Name shown in the alert. */
  readonly displayName: string;
  readonly state: PendingAlertState;
  /** Answers the offer. No effect once the alert has been settled. */
  accept(): Promise<void>;
  /** Sends DECLINE. No effect once the alert has been settled. */
  decline(): void;
}

export interface CallerIdUi {
  /** Called synchronously from `onIncomingOffer`, well inside the 500 ms target. */
  showCallerIdAlert(name: string, alert: PendingAlert): void;
  /** Called when the alert ends by accept, decline, timeout or caller cancel. */
  dismissCallerIdAlert?(alert: PendingAlert): void;
}

export interface CallerIdAudio {
  playHalloweenAlert(): void;
}

export interface CallerIdSignaling {
  send(msg: SignalMessage): void;
}

/**
 * The answerer side of the SessionManager. 13.1's manager has no such hook yet.
 * `answerOffer` creates a Session in `Connecting` (it was `Ringing` while the alert
 * was open), applies the offer (`JSON.parse(offer.payload)` is the session description),
 * sends ANSWER, and handles ICE for `offer.sessionId`.
 */
export interface CallerIdAnswerer {
  answerOffer(offer: SignalMessage): Promise<void>;
}

export interface CallerIdDeps {
  selfId: string;
  signaling: CallerIdSignaling;
  clock: Clock;
  phoneBook: Pick<PhoneBook, 'findByParticipantId' | 'recordMissedCall'>;
  ui: CallerIdUi;
  audio: CallerIdAudio;
  answerer: CallerIdAnswerer;
}

export interface CallerId {
  onIncomingOffer(msg: SignalMessage): PendingAlert | null;
  /** The caller hung up before an answer: closes the alert without a missed call. */
  onCallerCancelled(sessionId: string): void;
  /** Alerts currently ringing. */
  pending(): readonly PendingAlert[];
}

/** Phone_Book name when the address matches an entry, else the announced name, else the address. */
export function resolveDisplayName(
  address: string,
  announcedName: string | null | undefined,
  phoneBook: Pick<PhoneBook, 'findByParticipantId'>,
): string {
  const entry = phoneBook.findByParticipantId(address);
  if (entry !== undefined) return entry.name;
  return announcedName !== undefined && announcedName !== null && announcedName !== ''
    ? announcedName
    : address;
}

export function createCallerId(deps: CallerIdDeps): CallerId {
  const { clock, signaling } = deps;
  const open = new Map<string, { alert: PendingAlert; settle(s: PendingAlertState): boolean }>();

  const sendDecline = (offer: SignalMessage): void => {
    signaling.send({
      type: 'DECLINE',
      sessionId: offer.sessionId,
      fromParticipant: deps.selfId,
      toParticipant: offer.fromParticipant,
      payload: '',
    });
  };

  return {
    onIncomingOffer(msg) {
      if (msg.type !== 'OFFER' || msg.toParticipant !== deps.selfId) return null;
      if (open.has(msg.sessionId)) return null;
      const name = resolveDisplayName(msg.fromParticipant, msg.displayName, deps.phoneBook);
      let state: PendingAlertState = 'Ringing';
      let timer: number | null = null;

      const settle = (next: PendingAlertState): boolean => {
        if (state !== 'Ringing') return false;
        state = next;
        if (timer !== null) clock.cancel(timer);
        timer = null;
        open.delete(msg.sessionId);
        deps.ui.dismissCallerIdAlert?.(alert);
        return true;
      };

      const alert: PendingAlert = {
        sessionId: msg.sessionId,
        fromParticipant: msg.fromParticipant,
        displayName: name,
        get state() {
          return state;
        },
        async accept() {
          if (settle('Accepted')) await deps.answerer.answerOffer(msg);
        },
        decline() {
          if (settle('Declined')) sendDecline(msg);
        },
      };
      open.set(msg.sessionId, { alert, settle });

      deps.ui.showCallerIdAlert(name, alert);
      deps.audio.playHalloweenAlert();
      timer = clock.schedule(CALLER_ID_TIMEOUT_MS, () => {
        timer = null;
        if (!settle('Missed')) return;
        sendDecline(msg);
        void deps.phoneBook.recordMissedCall(msg.fromParticipant, clock.now()).catch(() => {
          // Persistence failure must not break signaling.
        });
      });
      return alert;
    },
    onCallerCancelled(sessionId) {
      open.get(sessionId)?.settle('Declined');
    },
    pending() {
      return [...open.values()].map((e) => e.alert);
    },
  };
}
