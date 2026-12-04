import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_CONNECT } from '../menus/menuModel';
import { dispatchMenuAction } from '../menus/menuActions';
import { dialogStore } from '../stores/dialogStore';
import { ConnectDialog, CONNECT_ERROR } from './ConnectDialog';
beforeEach(() => dialogStore.setState({ connectOpen: false }));
afterEach(() => {
  cleanup();
  dialogStore.setState({ connectOpen: false });
});
function open(onConnect = vi.fn()) {
  render(<ConnectDialog onConnect={onConnect} />);
  act(() => dispatchMenuAction(ACTION_CONNECT, { hangUp: () => undefined }));
  return onConnect;
}
const field = () => screen.getByRole('textbox', { name: /participant id/i });
describe('ConnectDialog', () => {
  it('renders nothing until File > Connect... opens it, then focuses the field', async () => {
    const { container } = render(<ConnectDialog onConnect={vi.fn()} />);
    expect(container.firstChild).toBeNull();
    act(() => dispatchMenuAction(ACTION_CONNECT, { hangUp: () => undefined }));
    expect(await screen.findByRole('dialog', { name: 'Connect' })).toBeTruthy();
    expect(document.activeElement).toBe(field());
  });
  it('Enter connects with the parsed id and closes', () => {
    const onConnect = open();
    fireEvent.change(field(), { target: { value: '  alice-1  ' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onConnect).toHaveBeenCalledWith({ name: 'alice-1', participantId: 'alice-1' });
    expect(dialogStore.getState().connectOpen).toBe(false);
  });
  it('the Connect button connects', () => {
    const onConnect = open();
    fireEvent.change(field(), { target: { value: 'bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });
  it('Escape and Cancel close without calling', () => {
    const onConnect = open();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(dialogStore.getState().connectOpen).toBe(false);
    act(() => dialogStore.getState().openConnect());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(dialogStore.getState().connectOpen).toBe(false);
    expect(onConnect).not.toHaveBeenCalled();
  });
  it('uses the term Participant ID in the label and the error message', () => {
    open();
    expect(screen.getByLabelText('Participant ID of the other person:')).toBe(field());
    expect(CONNECT_ERROR).toBe(
      'Enter a valid Participant ID: 1 to 64 letters, digits, dots, colons, dashes or underscores.',
    );
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('Participant ID');
  });
  it('invalid ids keep the dialog open with an accessible error', () => {
    const onConnect = open();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe(CONNECT_ERROR);
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
    fireEvent.change(field(), { target: { value: 'has space' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(onConnect).not.toHaveBeenCalled();
    expect(dialogStore.getState().connectOpen).toBe(true);
  });
  it('traps Tab between field and buttons', () => {
    open();
    const connect = screen.getByRole('button', { name: 'Connect' });
    connect.focus();
    fireEvent.keyDown(connect, { key: 'Tab' });
    expect(document.activeElement).toBe(field());
    fireEvent.keyDown(field(), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(connect);
  });
  it('passes through any valid id unchanged (property)', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9._:-]{1,64}$/), (id) => {
        const onConnect = vi.fn();
        const { unmount } = render(<ConnectDialog onConnect={onConnect} />);
        act(() => dialogStore.setState({ connectOpen: true }));
        fireEvent.change(field(), { target: { value: id } });
        fireEvent.keyDown(field(), { key: 'Enter' });
        expect(onConnect).toHaveBeenCalledWith({ name: id, participantId: id });
        unmount();
      }),
      { numRuns: 100 },
    );
  });
});
