import { useEffect, useRef, type ReactElement } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';
import type { PendingAlert } from '../session/caller-id';
import { useCallerIdStore } from '../stores/callerIdStore';

export interface CallerIdDialogProps {
  /** Ringing alerts, oldest first. Defaults to the caller-id store. */
  alerts?: readonly PendingAlert[];
}

/**
 * Shows the oldest ringing alert with Accept and Decline (Requirement 3). An alert that
 * leaves the list in state Missed raises a `sonner` toast. Closing the dialog declines.
 */
export function CallerIdDialog({ alerts: alertsProp }: CallerIdDialogProps): ReactElement | null {
  const storeAlerts = useCallerIdStore((s) => s.alerts);
  const alerts = alertsProp ?? storeAlerts;
  const previous = useRef<readonly PendingAlert[]>([]);

  useEffect(() => {
    for (const a of previous.current) {
      if (!alerts.includes(a) && a.state === 'Missed') {
        toast.warning(`Missed call from ${a.displayName}`);
      }
    }
    previous.current = alerts;
  }, [alerts]);

  const current = alerts[0];
  const accepted = useRef<PendingAlert | null>(null);
  if (current === undefined) return null;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        // Accept also closes the dialog; it must not turn into a decline.
        if (!open && accepted.current !== current) current.decline();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Incoming call</AlertDialogTitle>
          <AlertDialogDescription>{current.displayName} is calling.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Decline</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              accepted.current = current;
              void current.accept();
            }}
          >
            Accept
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
