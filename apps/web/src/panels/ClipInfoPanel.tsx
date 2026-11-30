import type { ReactElement } from 'react';
import type { DemoClipEntry } from '../demo/clips';
import { useClipStore } from '../stores/clipStore';
import './clip-info.css';
function ClipSection({ role, clip }: { role: 'Local' | 'Remote'; clip: DemoClipEntry | null }): ReactElement {
  if (clip === null) {
    return (
      <section className="rvr-clipinfo-section" aria-label={`${role} clip`}>
        <h3 className="rvr-clipinfo-role">{role} window</h3>
        <p>Test pattern (no clip playing)</p>
      </section>
    );
  }
  return (
    <section className="rvr-clipinfo-section" aria-label={`${role} clip`}>
      <h3 className="rvr-clipinfo-role">{role} window</h3>
      <p className="rvr-clipinfo-title">{clip.title}</p>
      <p>License: {clip.license}</p>
      <p>{clip.attribution_text}</p>
      <p>Source: {clip.source_url}</p>
    </section>
  );
}
/** "Demo Clip Info": title, licence, attribution and source of the clips that are playing (Requirement 30.16). */
export function ClipInfoPanel(): ReactElement {
  const playing = useClipStore((s) => s.playing);
  return (
    <div className="rvr-panel rvr-clipinfo" role="region" aria-label="Demo Clip Info">
      <ClipSection role="Remote" clip={playing.remote} />
      <ClipSection role="Local" clip={playing.local} />
    </div>
  );
}
