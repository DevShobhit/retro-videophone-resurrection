import { SLOT_FULL_MESSAGE } from '@rvr/core/desktop';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignalingClient } from '../session/signaling-client';
import { reflectorStore } from '../stores/reflectorStore';
import { ReflectorDialog } from '../dialogs/ReflectorDialog';
afterEach(() => {
  cleanup();
  reflectorStore.getState().dismiss();
});
describe('ReflectorDialog', () => {
  it('renders nothing while closed', () => {
    const { container } = render(<ReflectorDialog />);
    expect(container.firstChild).toBeNull();
  });
  it('is an alertdialog named and described, with OK focused', () => {
    reflectorStore.getState().show(SLOT_FULL_MESSAGE);
    render(<ReflectorDialog />);
    const dlg = screen.getByRole('alertdialog', { name: 'Reflector Message' });
    expect(document.getElementById(dlg.getAttribute('aria-describedby')!)?.textContent).toBe(SLOT_FULL_MESSAGE);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'OK' }));
  });
  it('closes on OK, Enter and Escape', () => {
    for (const act of [
      () => fireEvent.click(screen.getByRole('button', { name: 'OK' })),
      () => fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Enter' }),
      () => fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' }),
    ]) {
      reflectorStore.getState().show('x');
      render(<ReflectorDialog />);
      act();
      expect(reflectorStore.getState().message).toBeNull();
      cleanup();
    }
  });
  it('traps Tab on the only control', () => {
    reflectorStore.getState().show('x');
    render(<ReflectorDialog />);
    const ok = screen.getByRole('button', { name: 'OK' });
    fireEvent.keyDown(ok, { key: 'Tab' });
    expect(document.activeElement).toBe(ok);
    fireEvent.keyDown(ok, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(ok);
  });
  it('shows any message verbatim (property)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 80 }).filter((t) => t.trim() === t && t.length > 0), (m) => {
        const { container, unmount } = render(<ReflectorDialog message={m} onClose={() => undefined} />);
        expect(container.querySelector('.rvr-reflector-text')?.textContent).toBe(m);
        unmount();
      }),
      { numRuns: 100 },
    );
  });
});
describe('signaling 1008 wiring', () => {
  it('reports the close reason, or the fallback, on 1008 only', () => {
    const sockets: { onclose: ((e: { code: number; reason?: string }) => void) | null }[] = [];
    const clock = { now: () => 0, schedule: (_d: number, f: () => void) => { f(); return 1; }, cancel: () => undefined };
    const onRefusal = vi.fn();
    const c = createSignalingClient({
      url: 'wss://x',
      participantId: 'a',
      clock,
      onRefusal,
      createSocket: () => {
        const s = { onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} };
        sockets.push(s);
        return s as never;
      },
    } as never);
    c.connect();
    sockets[0]!.onclose!({ code: 1008, reason: 'Participant id already connected' });
    expect(onRefusal).toHaveBeenCalledWith('Participant id already connected');
    expect(c.status).toBe('failed');
    c.connect();
    sockets[1]!.onclose!({ code: 1006 });
    expect(onRefusal).toHaveBeenCalledTimes(1);
  });
});
