import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { createAppStore } from './app-store';
import type { AppRuntime } from './compose';
import { useChatStore } from '../stores/chatStore';
import { demoStore } from '../stores/demoStore';
import { useTalkStore } from '../stores/talkStore';
import { dialogStore } from '../stores/dialogStore';
import { fireEvent } from '@testing-library/react';
function stubRuntime() {
  const calls: string[] = [];
  const runtime = {
    store: createAppStore('real-me', true),
    signaling: {} as AppRuntime['signaling'],
    callerId: {} as AppRuntime['callerId'],
    whiteboardSync: {} as AppRuntime['whiteboardSync'],
    start: vi.fn(() => void calls.push('start')),
    stop: vi.fn(() => void calls.push('stop')),
    hangUp: vi.fn(),
    startCall: vi.fn(),
    transmitChat: vi.fn(),
    setCameraOn: vi.fn(),
    selectCamera: vi.fn(),
    now: () => 0,
    pipeline: () => null,
  } as unknown as AppRuntime;
  return { runtime, calls };
}
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  (HTMLCanvasElement.prototype as unknown as { captureStream: unknown }).captureStream = () => ({
    getTracks: () => [],
    getVideoTracks: () => [],
    getAudioTracks: () => [],
  });
  demoStore.setState({ enabled: false });
  useChatStore.getState().clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  demoStore.setState({ enabled: false });
});
describe('Demo Mode toggle in App', () => {
  it('starts Demo Mode with the speaker muted and restores the choice afterwards', async () => {
    const { runtime } = stubRuntime();
    useTalkStore.setState({ speakerMuted: false });
    render(<App runtime={runtime} />);
    act(() => demoStore.getState().setEnabled(true));
    await waitFor(() => expect(screen.getByTestId('demo-label')).toBeTruthy());
    expect(useTalkStore.getState().speakerMuted).toBe(true);
    act(() => demoStore.getState().setEnabled(false));
    expect(useTalkStore.getState().speakerMuted).toBe(false);
  });

  it('stops the real runtime, shows the Demo label and demo chat, then restores everything', async () => {
    useChatStore.getState().receive({
      id: 'real-1',
      sender: 'real',
      text: 'real message',
      timestamp: 1,
      visibility: { kind: 'Public' },
      status: 'Sent',
    });
    const { runtime, calls } = stubRuntime();
    render(<App runtime={runtime} />);
    expect(calls).toEqual(['start']);
    expect(screen.queryByTestId('demo-label')).toBeNull();
    act(() => demoStore.getState().setEnabled(true));
    expect(calls).toEqual(['start', 'stop']);
    expect(screen.getByTestId('demo-label').textContent).toBe('Demo');
    await waitFor(() => expect(useChatStore.getState().messages.some((m) => m.id.startsWith('demo-msg'))).toBe(true));
    expect(useChatStore.getState().messages.some((m) => m.id === 'real-1')).toBe(false);
    act(() => demoStore.getState().setEnabled(false));
    expect(calls).toEqual(['start', 'stop', 'start']);
    expect(screen.queryByTestId('demo-label')).toBeNull();
    expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['real-1']);
  });
  it('never starts the real runtime when Demo Mode is on from the start', () => {
    demoStore.setState({ enabled: true });
    const { runtime, calls } = stubRuntime();
    render(<App runtime={runtime} />);
    expect(calls).toEqual([]);
    expect(screen.getByTestId('demo-label')).toBeTruthy();
  });
  it('Connect calls the active runtime startCall with the parsed id', () => {
    const { runtime } = stubRuntime();
    render(<App runtime={runtime} />);
    act(() => dialogStore.getState().openConnect());
    fireEvent.change(screen.getByRole('textbox', { name: /participant id/i }), { target: { value: 'carol' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: /participant id/i }), { key: 'Enter' });
    expect(runtime.startCall).toHaveBeenCalledWith({ name: 'carol', participantId: 'carol' });
  });
  it('in Demo Mode Connect starts the simulated call without the real runtime', async () => {
    const { runtime } = stubRuntime();
    render(<App runtime={runtime} />);
    act(() => demoStore.getState().setEnabled(true));
    await waitFor(() => expect(screen.getByTestId('demo-label')).toBeTruthy());
    await waitFor(() => expect(useChatStore.getState().messages.length).toBeGreaterThan(0));
    act(() => dialogStore.getState().openConnect());
    fireEvent.change(screen.getByRole('textbox', { name: /participant id/i }), { target: { value: 'carol' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: /participant id/i }), { key: 'Enter' });
    expect(runtime.startCall).not.toHaveBeenCalled();
    expect(dialogStore.getState().connectOpen).toBe(false);
  });
});
