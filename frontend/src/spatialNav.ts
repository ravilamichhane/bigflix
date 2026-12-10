/**
 * Lightweight spatial navigation for D-pad remotes and arrow keys.
 *
 * Arrow keys move focus to the nearest focusable element in that direction.
 * It is always on once something is focused with the keyboard, and in TV mode
 * it also picks a starting element when nothing is focused yet. Regions can
 * opt out with `data-nav="native"` (they handle arrows themselves, like the
 * video player) and can trap focus with `data-nav-scope` (dialogs, menus).
 */
import { isBackKey, isTvMode, remoteKey } from "./tv";

type Dir = "left" | "right" | "up" | "down";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const DIRS: Record<string, Dir> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

function isVisible(el: HTMLElement): boolean {
  if (el.closest("[inert], [hidden]")) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) {
    // opacity 0 is used for hidden hover affordances (row arrows)
    return false;
  }
  return true;
}

export function focusableIn(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getAttribute("tabindex") !== "-1" && isVisible(el),
  );
}

function scopeFor(el: Element | null): ParentNode {
  const openDialog = document.querySelector("dialog[open]");
  if (openDialog) return openDialog;
  const scope = el?.closest("[data-nav-scope]");
  return scope || document;
}

/** Finds the best candidate in `dir` from `from` among `candidates`. */
export function findNext(from: DOMRect, dir: Dir, candidates: HTMLElement[], self?: Element | null) {
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === self || el.contains(self as Node)) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    let primary: number;
    let overlap: number;
    let secondary: number;
    if (dir === "right" || dir === "left") {
      primary = dir === "right" ? r.left - from.right : from.left - r.right;
      if (primary < -from.width / 2) continue;
      if (dir === "right" ? cx <= fx + 1 : cx >= fx - 1) continue;
      overlap = Math.min(from.bottom, r.bottom) - Math.max(from.top, r.top);
      secondary = Math.abs(cy - fy);
    } else {
      primary = dir === "down" ? r.top - from.bottom : from.top - r.bottom;
      if (primary < -from.height / 2) continue;
      if (dir === "down" ? cy <= fy + 1 : cy >= fy - 1) continue;
      overlap = Math.min(from.right, r.right) - Math.max(from.left, r.left);
      // Prefer the element whose left edge lines up (columns, rows of cards).
      secondary = Math.min(Math.abs(cx - fx), Math.abs(r.left - from.left));
    }
    primary = Math.max(0, primary);
    const aligned = overlap > 0;
    // Distance along the travel direction dominates, so Up/Down lands on the
    // nearest row; alignment breaks ties within that row.
    const score = primary * 2 + secondary * (aligned ? 0.3 : 1) + (aligned ? 0 : 40);
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

export function focusElement(el: HTMLElement) {
  el.focus({ preventScroll: true });
  const tv = isTvMode();
  el.scrollIntoView({
    block: tv ? "center" : "nearest",
    inline: "nearest",
    behavior: "smooth",
  });
  // Rows: keep the focused card fully inside its horizontal track.
  const track = el.closest<HTMLElement>(".row-track, .cw-rail, .feed-scroll");
  if (track) {
    const tr = track.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const pad = 24;
    if (er.left < tr.left + pad) track.scrollBy({ left: er.left - tr.left - pad, behavior: "smooth" });
    else if (er.right > tr.right - pad)
      track.scrollBy({ left: er.right - tr.right + pad, behavior: "smooth" });
  }
}

function isTextEntry(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(
    el.type,
  );
}

function firstTarget(): HTMLElement | null {
  const preferred = document.querySelector<HTMLElement>(
    "[data-autofocus], .hero-actions .ds-btn-primary, .detail-cta-row .ds-btn-primary, .kino-main " +
      FOCUSABLE.split(", ").join(", .kino-main "),
  );
  if (preferred && isVisible(preferred)) return preferred;
  return focusableIn(document)[0] || null;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const active = document.activeElement as HTMLElement | null;

  // Remote "Back" outside the player: go back a page (TV mode only for Escape/Backspace).
  if (isBackKey(e)) {
    if (active?.closest('[data-nav="native"]')) return;
    if (document.querySelector("dialog[open]")) return;
    if (isTextEntry(active) && remoteKey(e) !== "Back") return;
    if (isTextEntry(active)) {
      active.blur();
      e.preventDefault();
      return;
    }
    if (window.history.length > 1 && window.location.pathname !== "/") {
      e.preventDefault();
      window.history.back();
    }
    return;
  }

  const dir = DIRS[remoteKey(e)];
  if (!dir || e.shiftKey) return;
  if (active?.closest('[data-nav="native"]')) return;

  const nothingFocused = !active || active === document.body || active === document.documentElement;
  if (nothingFocused) {
    if (!isTvMode()) return; // keep normal page scrolling on desktop
    const first = firstTarget();
    if (first) {
      e.preventDefault();
      focusElement(first);
    }
    return;
  }

  if (active instanceof HTMLSelectElement) return; // native option picking
  if (active instanceof HTMLInputElement && active.type === "range") return;
  if (isTextEntry(active)) {
    // Let the caret move inside text; leave the field at its edges.
    if (dir === "left" || dir === "right") {
      const pos = active.selectionStart ?? 0;
      const end = active.selectionEnd ?? 0;
      const len = active.value.length;
      if (dir === "left" && (pos > 0 || end > 0)) return;
      if (dir === "right" && (pos < len || end < len)) return;
    }
  }

  const candidates = focusableIn(scopeFor(active));
  const next = findNext(active.getBoundingClientRect(), dir, candidates, active);
  if (next) {
    e.preventDefault();
    focusElement(next);
  } else if (isTvMode()) {
    // At an edge: swallow the key so the page doesn't jump.
    e.preventDefault();
  }
}

let installed = false;

export function installSpatialNav() {
  if (installed) return;
  installed = true;
  window.addEventListener("keydown", onKeyDown);
}
