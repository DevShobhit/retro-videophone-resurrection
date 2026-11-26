import { VU_SEGMENTS, levelToSegments } from '@rvr/core/desktop';
import { useCallback, useEffect, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { vuSprite } from '../audio/level';
import { useSettingsStore } from '../stores/settingsStore';
import { useTalkStore } from '../stores/talkStore';
import { PixelSprite } from '../ui/PixelSprite';
import { MIC_SPRITE, SPEAKER_SPRITE } from '../ui/sprites';
import './AudioPanel.css';
import { DbSlider } from './DbSlider';

export interface AudioPanelProps {
  /** Microphone RMS level 0 to 1. The app refreshes it at least 10 times per second (Requirement 5.1). */
  inputLevel: number;
  /** Playback RMS level 0 to 1. */
  outputLevel: number;
}

const NOT_AVAILABLE = 'Not available in this version';

function Vu({ label, level }: { label: string; level: number }): ReactElement {
  const lit = levelToSegments(level);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={VU_SEGMENTS}
      aria-valuenow={lit}
      className="rvr-vu"
    >
      <PixelSprite sprite={vuSprite(lit)} />
    </div>
  );
}

/** Classic Audio window: speaker and microphone gain, VU meters, Talk and PTT (Requirement 5, 29.32 to 29.36). */
export function AudioPanel({ inputLevel, outputLevel }: AudioPanelProps): ReactElement {
  const muted = useSettingsStore((s) => s.muted);
  const outputGainDb = useSettingsStore((s) => s.outputGainDb);
  const micGainDb = useSettingsStore((s) => s.micGainDb);
  const pttMode = useSettingsStore((s) => s.pttMode);
  const setMuted = useSettingsStore((s) => s.setMuted);
  const setOutputGainDb = useSettingsStore((s) => s.setOutputGainDb);
  const setMicGainDb = useSettingsStore((s) => s.setMicGainDb);
  const setPttMode = useSettingsStore((s) => s.setPttMode);
  const held = useTalkStore((s) => s.held);
  const speakerMuted = useTalkStore((s) => s.speakerMuted);
  const setHeld = useTalkStore((s) => s.setHeld);
  const setSpeakerMuted = useTalkStore((s) => s.setSpeakerMuted);

  const release = useCallback(() => setHeld(false), [setHeld]);
  // A lost pointer or a blurred window must never leave the microphone open.
  useEffect(() => {
    window.addEventListener('blur', release);
    window.addEventListener('pointerup', release);
    return () => {
      window.removeEventListener('blur', release);
      window.removeEventListener('pointerup', release);
      release();
    };
  }, [release]);

  const onDown = (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setHeld(true);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) setHeld(true);
    }
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      release();
    }
  };

  return (
    <div className="rvr-audio" role="group" aria-label="Audio controls">
      <div className="rvr-audio-mutes">
        <button
          type="button"
          className="rvr-button rvr-audio-mute"
          aria-pressed={speakerMuted}
          aria-label="Mute speaker"
          onClick={() => setSpeakerMuted(!speakerMuted)}
        >
          <PixelSprite sprite={SPEAKER_SPRITE} />
        </button>
        <button
          type="button"
          className="rvr-button rvr-audio-mute"
          aria-pressed={muted}
          aria-label="Mute microphone"
          onClick={() => setMuted(!muted)}
        >
          <PixelSprite sprite={MIC_SPRITE} />
        </button>
      </div>
      <div className="rvr-audio-body">
        <DbSlider label="Speaker volume" value={outputGainDb} onChange={setOutputGainDb} />
        <div className="rvr-audio-meters">
          <Vu label="Output level" level={speakerMuted ? 0 : outputLevel} />
          <Vu label="Input level" level={muted ? 0 : inputLevel} />
        </div>
        <DbSlider label="Microphone gain" value={micGainDb} onChange={setMicGainDb} />
      </div>
      <button
        type="button"
        className="rvr-button rvr-audio-talk"
        aria-pressed={held}
        aria-label={pttMode ? 'Push to Talk' : 'Talk'}
        onPointerDown={onDown}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onBlur={release}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
      >
        <span className="rvr-button-label">{pttMode ? 'Push to Talk' : 'Talk'}</span>
      </button>
      <div className="rvr-audio-tabs">
        <button
          type="button"
          className="rvr-button rvr-audio-tab"
          aria-pressed={pttMode}
          aria-label="PTT"
          onClick={() => setPttMode(!pttMode)}
        >
          PTT
        </button>
        <button
          type="button"
          className="rvr-button rvr-audio-tab"
          disabled
          aria-label="Lurkers"
          aria-description={NOT_AVAILABLE}
        >
          Lurkers
        </button>
        <button
          type="button"
          className="rvr-button rvr-audio-next"
          disabled
          aria-label="Next"
          aria-description={NOT_AVAILABLE}
        >
          &gt;
        </button>
      </div>
    </div>
  );
}
