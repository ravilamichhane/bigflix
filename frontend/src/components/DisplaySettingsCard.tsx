import { useState } from "react";
import { detectTvUserAgent, getTvPreference, setTvPreference, type TvPreference } from "../tv";
import { Badge } from "./ui";

const OPTIONS: { id: TvPreference; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "on", label: "TV" },
  { id: "off", label: "Desktop" },
];

export function DisplaySettingsCard() {
  const [pref, setPref] = useState<TvPreference>(getTvPreference);
  const detected = detectTvUserAgent();

  return (
    <article className="ds-card settings-card">
      <div className="settings-card-head">
        <h2>Display</h2>
        <Badge tone={detected ? "accent" : "neutral"}>{detected ? "TV detected" : "Computer / phone"}</Badge>
      </div>
      <p className="muted">
        TV mode enlarges text and controls for viewing from across the room, opens the player
        full screen, and lets a remote&apos;s arrow, OK, Back and media keys drive everything.
      </p>
      <div className="ds-seg" role="radiogroup" aria-label="Display mode">
        {OPTIONS.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={pref === o.id}
            className={`ds-seg-item ${pref === o.id ? "active" : ""}`}
            onClick={() => {
              setPref(o.id);
              setTvPreference(o.id);
            }}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 12 }}>
        Tip: open Bigflix with <code>?tv=1</code> on a TV browser to switch it on from the address bar.
      </p>
    </article>
  );
}
