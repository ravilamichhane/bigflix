/**
 * TV / 10-foot mode.
 *
 * Detects smart-TV browsers (webOS, Tizen, Android TV, Fire TV, Chromecast,
 * Bravia, Vidaa, Hisense, Philips, Roku-style UAs) and lets people override
 * the guess from Settings or with `?tv=1` / `?tv=0` in the URL. When active,
 * `html.tv` scales the UI for viewing from the sofa and the spatial
 * navigation in `spatialNav.ts` lets a D-pad remote move focus.
 */
import { useEffect, useState } from "react";

export type TvPreference = "auto" | "on" | "off";

const PREF_KEY = "bigflix_tv_mode";
const TV_UA =
  /\b(smart-?tv|smarttv|web0s|webos|netcast|tizen|android ?tv|googletv|google tv|aft[a-z0-9]{1,4}\b|crkey|bravia|vidaa|hisense|philipstv|nettv|roku|hbbtv|viera|aquos|tvos|xbox)\b/i;

let listeners: Array<(tv: boolean) => void> = [];

export function detectTvUserAgent(ua = navigator.userAgent): boolean {
  return TV_UA.test(ua);
}

export function getTvPreference(): TvPreference {
  try {
    const v = localStorage.getItem(PREF_KEY);
    if (v === "on" || v === "off") return v;
  } catch {
    // ignore
  }
  return "auto";
}

export function isTvMode(): boolean {
  const pref = getTvPreference();
  if (pref === "on") return true;
  if (pref === "off") return false;
  return detectTvUserAgent();
}

function apply() {
  const tv = isTvMode();
  document.documentElement.classList.toggle("tv", tv);
  for (const l of listeners) l(tv);
}

export function setTvPreference(pref: TvPreference) {
  try {
    if (pref === "auto") localStorage.removeItem(PREF_KEY);
    else localStorage.setItem(PREF_KEY, pref);
  } catch {
    // ignore
  }
  apply();
}

export function onTvModeChange(listener: (tv: boolean) => void): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}

/** Call once at startup, before the first render. */
export function initTvMode() {
  try {
    const param = new URLSearchParams(window.location.search).get("tv");
    if (param === "1" || param === "on") setTvPreference("on");
    else if (param === "0" || param === "off") setTvPreference("off");
    else if (param === "auto") setTvPreference("auto");
  } catch {
    // ignore
  }
  apply();
}

/* ------------------------------------------------------------------------ */
/* Remote-control key helpers                                               */
/* ------------------------------------------------------------------------ */

// Legacy keyCodes sent by TV platforms that do not populate `event.key`.
const KEYCODE_MAP: Record<number, string> = {
  461: "Back", // webOS
  10009: "Back", // Tizen
  8: "Backspace",
  415: "MediaPlay",
  19: "MediaPause",
  10252: "MediaPlayPause",
  179: "MediaPlayPause",
  412: "MediaRewind",
  417: "MediaFastForward",
  413: "MediaStop",
  176: "MediaTrackNext",
  177: "MediaTrackPrevious",
};

/** Normalises remote keys into `event.key` style names. */
export function remoteKey(e: KeyboardEvent): string {
  const k = e.key;
  if (k && k !== "Unidentified") {
    if (k === "GoBack" || k === "BrowserBack" || k === "XF86Back") return "Back";
    if (k === "XF86PlayBack") return "MediaPlayPause";
    return k;
  }
  return KEYCODE_MAP[e.keyCode] || k;
}

export function isBackKey(e: KeyboardEvent): boolean {
  const k = remoteKey(e);
  if (k === "Back") return true;
  if (!isTvMode()) return false;
  return k === "Backspace" || k === "Escape";
}

/* React binding */

export function useTvMode(): boolean {
  const [tv, setTv] = useState(isTvMode);
  useEffect(() => onTvModeChange(setTv), []);
  return tv;
}
