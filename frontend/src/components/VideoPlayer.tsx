import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { client, errMessage, mediaUrl } from "../api";
import type {
  DownloadStatus,
  EmbeddedAudioTrack,
  ProbeMediaResponse,
} from "../gen/bigflix/v1/bigflix_pb";
import {
  cueContainerStyle,
  cueLineStyle,
  loadSubtitleStyle,
  parseCueLines,
  saveSubtitleStyle,
  type SubtitleStyle,
} from "../subtitleStyle";
import { isBackKey, remoteKey, useTvMode } from "../tv";
import { findNext, focusableIn } from "../spatialNav";
import type { WebkitVideoElement } from "../types";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ExitFullscreenIcon,
  FullscreenIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SkipNextIcon,
  SlidersIcon,
  SubtitlesIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from "./Icons";
import { SubtitleDialog } from "./SubtitleDialog";
import { Button } from "./ui";

interface VideoPlayerProps {
  hash: string;
  fileIndex?: number;
  latest: DownloadStatus | null;
  retrySignal?: number;
  onCodecNoteChange?: (note: string) => void;
  onNearEnd?: (nearEnd: boolean) => void;
  /** Shown over the video in fullscreen / TV mode. */
  title?: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  onNext?: () => void;
  nextLabel?: string;
  onPrev?: () => void;
  /** Show the "Up next" card inside the player (near the end of an episode). */
  upNext?: { code: string; name: string; busy?: boolean } | null;
  onOpenSources?: () => void;
  /** Fill the whole viewport (TV mode). */
  immersive?: boolean;
}

type QualityMode = "auto" | "original" | "2160" | "1440" | "1080" | "720" | "480";

interface QualityOption {
  id: QualityMode;
  label: string;
  tag?: string;
  hint?: string;
}

const RATES = [0.75, 1, 1.25, 1.5, 2];

function tierFromDimensions(w: number, h: number): number {
  if (w > 2560 || h > 1440) return 2160;
  if (w > 1920 || h > 1080) return 1440;
  if (w > 1280 || h > 720) return 1080;
  if (w > 854 || h > 480) return 720;
  if (h > 0) return 480;
  return 0;
}

function tierFromFilename(latest: DownloadStatus | null): number {
  if (!latest) return 0;
  const activeName =
    latest.files.find((f) => f.index === latest.fileIndex)?.name || latest.title || "";
  if (/\b(2160p|4k|uhd)\b/i.test(activeName)) return 2160;
  if (/\b1440p\b/i.test(activeName)) return 1440;
  if (/\b1080p\b/i.test(activeName)) return 1080;
  if (/\b720p\b/i.test(activeName)) return 720;
  if (/\b480p\b/i.test(activeName)) return 480;
  return 0;
}

function tierBadge(tier: number): string {
  if (tier >= 2160) return "4K";
  if (tier >= 1440) return "1440p";
  if (tier >= 1080) return "1080p";
  if (tier >= 720) return "720p";
  if (tier > 0) return `${tier}p`;
  return "";
}

function buttonLabelForQuality(q: QualityMode, detectedTier: number): string {
  if (q === "auto") return detectedTier ? `Auto · ${tierBadge(detectedTier)}` : "Auto";
  if (q === "original") return detectedTier ? `Original · ${tierBadge(detectedTier)}` : "Original";
  if (q === "2160") return "2160p 4K";
  return `${q}p`;
}

function shortAudioLabel(track: EmbeddedAudioTrack | undefined): string {
  if (!track) return "Audio";
  const base = track.label.split(" — ")[0].split(" (")[0].trim();
  if (!base) return "Audio";
  return base.length > 16 ? `${base.slice(0, 15)}…` : base;
}

function audioTrackHint(track: EmbeddedAudioTrack): string {
  const parts: string[] = [];
  if (track.codec) parts.push(track.codec.toUpperCase());
  if (track.channels >= 8) parts.push("7.1");
  else if (track.channels >= 6) parts.push("5.1");
  else if (track.channels === 2) parts.push("Stereo");
  else if (track.channels === 1) parts.push("Mono");
  if (track.isDefault) parts.push("Default");
  return parts.join(" · ");
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function VideoPlayer({
  hash,
  fileIndex,
  latest,
  retrySignal = 0,
  onCodecNoteChange,
  onNearEnd,
  title,
  subtitle,
  onBack,
  backLabel = "Back",
  onNext,
  nextLabel,
  onPrev,
  upNext = null,
  onOpenSources,
  immersive = false,
}: VideoPlayerProps) {
  const tv = useTvMode();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<WebkitVideoElement | null>(null);
  const scrubRef = useRef<HTMLDivElement | null>(null);
  const subBtnRef = useRef<HTMLButtonElement | null>(null);
  const qualityMenuRef = useRef<HTMLDivElement | null>(null);
  const audioMenuRef = useRef<HTMLDivElement | null>(null);

  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [fatalError, setFatalError] = useState("");
  const [statusText, setStatusText] = useState("Preparing…");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEndTime, setBufferedEndTime] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [quality, setQuality] = useState<QualityMode>("original");
  const [qualityOpen, setQualityOpen] = useState(false);
  const [audioTracks, setAudioTracks] = useState<EmbeddedAudioTrack[]>([]);
  const [audioStream, setAudioStream] = useState<number | null>(null);
  const [audioOpen, setAudioOpen] = useState(false);
  const [sourceDims, setSourceDims] = useState<{ w: number; h: number } | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [subOpenSignal, setSubOpenSignal] = useState(0);
  const [subActive, setSubActive] = useState(false);
  const [activeCues, setActiveCues] = useState<string[]>([]);
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(() => loadSubtitleStyle());
  const [seekFeedback, setSeekFeedback] = useState<{
    label: string;
    side: "left" | "right" | "center";
  } | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [scrubFocused, setScrubFocused] = useState(false);

  // Mutable engine refs
  const latestRef = useRef<DownloadStatus | null>(null);
  const readyRef = useRef(false);
  const startedRef = useRef(false);
  const wantPlayRef = useRef(false);
  const qualityRef = useRef<QualityMode>("original");
  const qualityOpenRef = useRef(false);
  const audioTracksRef = useRef<EmbeddedAudioTrack[]>([]);
  const audioStreamRef = useRef<number | null>(null);
  const audioOpenRef = useRef(false);
  const savedPositionRef = useRef(0);
  const restoredRef = useRef(false);
  const targetTimeRef = useRef(0);
  const internalSeekRef = useRef(false);
  const scrubbingRef = useRef(false);
  const probePromiseRef = useRef<Promise<ProbeMediaResponse> | null>(null);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const feedbackTimerRef = useRef<number | undefined>(undefined);
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: -1, y: -1 });
  const lastTapRef = useRef<{ time: number; side: "left" | "right" | "center" }>({
    time: 0,
    side: "center",
  });

  const engineRef = useRef({
    remux: null as "copy" | "compat" | null,
    compatMaxH: 0,
    info: null as ProbeMediaResponse | null,
    mediaSource: null as MediaSource | null,
    objectUrl: "",
    buffer: null as SourceBuffer | null,
    session: 0,
    abort: null as AbortController | null,
    streaming: false,
    streamFrom: 0,
    directRetries: 0,
    retryTimer: undefined as number | undefined,
    seekTimer: undefined as number | undefined,
    disposed: false,
  });

  useEffect(() => {
    latestRef.current = latest;
  }, [latest]);

  useEffect(() => {
    qualityOpenRef.current = qualityOpen;
  }, [qualityOpen]);

  useEffect(() => {
    audioOpenRef.current = audioOpen;
  }, [audioOpen]);

  const handleStyleChange = useCallback((next: SubtitleStyle) => {
    setSubtitleStyle(next);
    saveSubtitleStyle(next);
  }, []);

  const showControls = useCallback((keepOpen = false) => {
    setControlsVisible(true);
    if (hideTimerRef.current !== undefined) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
    if (!keepOpen) {
      const container = containerRef.current;
      const keyboardFocus =
        !!container &&
        container.contains(document.activeElement) &&
        document.activeElement !== container;
      const delay = keyboardFocus
        ? 6000
        : document.fullscreenElement || container?.classList.contains("kp-immersive")
          ? 3000
          : 3500;
      hideTimerRef.current = window.setTimeout(() => {
        if (
          wantPlayRef.current &&
          !scrubbingRef.current &&
          !qualityOpenRef.current &&
          !audioOpenRef.current &&
          !document.querySelector("dialog[open]")
        ) {
          setControlsVisible(false);
          const c = containerRef.current;
          // Hidden controls must not keep focus, or the next arrow press would
          // move between invisible buttons instead of seeking.
          if (c && c.contains(document.activeElement) && document.activeElement !== c) {
            c.focus({ preventScroll: true });
          }
        }
      }, delay);
    }
  }, []);

  const flashSeek = useCallback((label: string, side: "left" | "right" | "center") => {
    setSeekFeedback({ label, side });
    if (feedbackTimerRef.current !== undefined) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setSeekFeedback(null);
    }, 650);
  }, []);

  // Detected highest source resolution tier (probe dims > video metadata > filename hint)
  const detectedTier = useMemo(() => {
    if (sourceDims) {
      const t = tierFromDimensions(sourceDims.w, sourceDims.h);
      if (t > 0) return t;
    }
    return tierFromFilename(latest);
  }, [sourceDims, latest]);

  // Dynamic resolution dropdown list matching the movie's actual resolution
  const qualityOptions = useMemo<QualityOption[]>(() => {
    const maxTier = detectedTier || 2160;
    const opts: QualityOption[] = [
      {
        id: "original",
        label: "Original",
        tag: detectedTier ? tierBadge(detectedTier) : undefined,
        hint: "Untouched source stream",
      },
      {
        id: "auto",
        label: "Auto",
        tag: detectedTier ? tierBadge(detectedTier) : undefined,
        hint: "Auto-steps down on freeze",
      },
    ];
    if (maxTier >= 2160) {
      opts.push({ id: "2160", label: "2160p", tag: "4K", hint: "H.264 Ultra HD" });
    }
    if (maxTier >= 1440) {
      opts.push({ id: "1440", label: "1440p", tag: "QHD", hint: "H.264 High" });
    }
    if (maxTier >= 1080) {
      opts.push({ id: "1080", label: "1080p", tag: "HD", hint: "Smooth Full HD" });
    }
    if (maxTier >= 720) {
      opts.push({ id: "720", label: "720p", tag: "HD", hint: "Fast streaming" });
    }
    opts.push({ id: "480", label: "480p", hint: "Data saver" });
    return opts;
  }, [detectedTier]);

  // Close quality/audio menus when clicking outside or pressing Escape
  useEffect(() => {
    if (!qualityOpen && !audioOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const node = e.target as Node;
      const inQuality = Boolean(qualityMenuRef.current?.contains(node));
      const inAudio = Boolean(audioMenuRef.current?.contains(node));
      if (!inQuality && !inAudio) {
        setQualityOpen(false);
        setAudioOpen(false);
        showControls(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isBackKey(e)) {
        e.preventDefault();
        const trigger = (qualityOpenRef.current ? qualityMenuRef : audioMenuRef).current?.querySelector<HTMLElement>(
          ".kp-pill-btn",
        );
        setQualityOpen(false);
        setAudioOpen(false);
        showControls(false);
        trigger?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [qualityOpen, audioOpen, showControls]);

  useEffect(() => {
    if (!latest) return;
    if (!startedRef.current) {
      savedPositionRef.current = latest.position || 0;
    }
    const isReady =
      latest.playable && (latest.state === "downloading" || latest.state === "complete");
    readyRef.current = isReady;
    setReady(isReady);

    if (!startedRef.current) {
      onCodecNoteChange?.(
        latest.size > 0n && !latest.playable
          ? "FFmpeg is required to play this container in the browser."
          : !latest.direct
            ? "Remuxing on the fly for browser playback."
            : "Direct browser playback.",
      );
      if (latest.state === "metadata") {
        setStatusText("Finding peers & metadata…");
      } else if (latest.state === "paused") {
        setStatusText("Download paused");
      } else if (latest.state === "select-file") {
        setStatusText("Select a video below");
      } else if (latest.error) {
        setStatusText(latest.error);
      } else if (isReady) {
        setStatusText("Ready");
      } else {
        setStatusText("Waiting for video…");
      }
    }

    // Background probe (gives exact resolution + embedded audio tracks)
    if (isReady && !probePromiseRef.current) {
      const p = client
        .probeMedia({ hash, fileIndex })
        .then((res) => {
          if (res.width > 0 && res.height > 0) {
            setSourceDims({ w: res.width, h: res.height });
          }
          if (res.audioTracks.length > 0) {
            audioTracksRef.current = res.audioTracks;
            setAudioTracks(res.audioTracks);
          }
          return res;
        })
        .catch((e) => {
          probePromiseRef.current = null;
          throw e;
        });
      probePromiseRef.current = p;
      p.catch(() => {});
    }
  }, [latest, hash, fileIndex, onCodecNoteChange]);

  const attemptPlay = useCallback(async () => {
    const video = videoRef.current;
    if (!video || engineRef.current.disposed) return;
    try {
      await video.play();
      setNeedsTap(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setNeedsTap(true);
        setBuffering(false);
        setStatusText("Tap play to start");
        showControls(true);
      }
    }
  }, [showControls]);

  const saveProgress = useCallback(() => {
    const video = videoRef.current;
    if (!video || !startedRef.current) return;
    const pos = video.currentTime;
    if (!Number.isFinite(pos) || pos <= 0) return;
    const dur =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : engineRef.current.info?.duration || 0;
    void client
      .updateDownload({ hash, action: "progress", position: pos, duration: dur })
      .catch(() => {});
  }, [hash]);

  const probe = useCallback((): Promise<ProbeMediaResponse> => {
    if (!probePromiseRef.current) {
      probePromiseRef.current = client
        .probeMedia({ hash, fileIndex })
        .then((res) => {
          if (res.width > 0 && res.height > 0) {
            setSourceDims({ w: res.width, h: res.height });
          }
          if (res.audioTracks.length > 0) {
            audioTracksRef.current = res.audioTracks;
            setAudioTracks(res.audioTracks);
          }
          return res;
        })
        .catch((e) => {
          probePromiseRef.current = null;
          throw e;
        });
    }
    return probePromiseRef.current;
  }, [hash, fileIndex]);

  const startPlaybackRef = useRef<
    (
      fromOverride?: number,
      qualityOverride?: QualityMode,
      audioOverride?: number | null,
    ) => Promise<void>
  >(async () => {});

  // External retry trigger from WatchPage panel
  useEffect(() => {
    if (retrySignal > 0 && readyRef.current) {
      const pos = videoRef.current?.currentTime || savedPositionRef.current;
      void startPlaybackRef.current(pos);
    }
  }, [retrySignal]);

  useEffect(() => {
    const rawVideo = videoRef.current;
    if (!rawVideo) return;
    const video: WebkitVideoElement = rawVideo;
    setVideoEl(video);

    const eng = engineRef.current;
    eng.disposed = false;
    eng.remux = null;
    eng.compatMaxH = 0;
    eng.info = null;
    eng.mediaSource = null;
    eng.buffer = null;
    eng.session = 0;
    eng.abort = null;
    eng.streaming = false;
    eng.streamFrom = 0;
    eng.directRetries = 0;

    probePromiseRef.current = null;
    startedRef.current = false;
    wantPlayRef.current = false;
    qualityRef.current = "original";
    audioTracksRef.current = [];
    audioStreamRef.current = null;
    restoredRef.current = false;
    targetTimeRef.current = 0;
    setQuality("original");
    setQualityOpen(false);
    setAudioTracks([]);
    setAudioStream(null);
    setAudioOpen(false);
    setSourceDims(null);
    setActiveCues([]);
    setStarted(false);
    setPlaying(false);
    setBuffering(false);
    setNeedsTap(false);
    setFatalError("");
    setCurrentTime(0);
    setDuration(0);
    setBufferedEndTime(0);

    const directMediaPath =
      fileIndex !== undefined ? `/media/${hash}?file=${fileIndex}` : `/media/${hash}`;
    const remuxFileParam = fileIndex !== undefined ? `&file=${fileIndex}` : "";
    onNearEnd?.(false);

    const MS = window.ManagedMediaSource || window.MediaSource;
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

    const mime = (mode: "copy" | "compat") =>
      `video/mp4; codecs="${mode === "copy" ? eng.info?.codecs || "" : "avc1.640033"}${
        eng.info?.audio || (eng.info?.audioTracks?.length ?? 0) > 0 ? ", mp4a.40.2" : ""
      }"`;

    function bufferLimits(): { aheadLimit: number; keepBehind: number } {
      if (eng.remux === "compat") {
        // Keep a leaner 14s ahead buffer when transcoding so the server doesn't
        // burn CPU encoding 30s bursts on every seek or resolution switch.
        return { aheadLimit: 14, keepBehind: 8 };
      }
      const isHighRes =
        (eng.info?.height ?? 0) > 1080 || (eng.info?.width ?? 0) > 1920;
      return isHighRes
        ? { aheadLimit: 18, keepBehind: 8 }
        : { aheadLimit: 30, keepBehind: 15 };
    }

    const idle = () =>
      new Promise<void>((resolve) => {
        if (!eng.buffer || !eng.buffer.updating) {
          resolve();
          return;
        }
        eng.buffer.addEventListener("updateend", () => resolve(), { once: true });
      });

    function rangeAt(t: number): [number, number] | undefined {
      const ranges = eng.buffer?.buffered;
      for (let i = 0; ranges && i < ranges.length; i++) {
        if (ranges.start(i) <= t + 0.35 && ranges.end(i) >= t) {
          return [ranges.start(i), ranges.end(i)];
        }
      }
      return undefined;
    }

    function bufferedEnd(): number {
      const current = rangeAt(video.currentTime)?.[1] ?? rangeAt(eng.streamFrom)?.[1];
      if (current !== undefined) return current;
      if (eng.buffer?.buffered.length) {
        return eng.buffer.buffered.end(eng.buffer.buffered.length - 1);
      }
      return Math.max(video.currentTime, eng.streamFrom);
    }

    function updateBufferedUI() {
      const ranges = video.buffered;
      if (!ranges.length) return;
      const t = video.currentTime;
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) <= t + 0.5 && ranges.end(i) >= t) {
          setBufferedEndTime(ranges.end(i));
          return;
        }
      }
      setBufferedEndTime(ranges.end(ranges.length - 1));
    }

    async function evict(keepBehind?: number) {
      if (!eng.buffer || !eng.mediaSource || eng.mediaSource.readyState !== "open") return;
      const behind = keepBehind ?? bufferLimits().keepBehind;
      const keep = video.currentTime - behind;
      if (eng.buffer.buffered.length && eng.buffer.buffered.start(0) < keep) {
        await idle();
        if (eng.disposed || !eng.buffer || eng.mediaSource.readyState !== "open") return;
        try {
          eng.buffer.remove(0, keep);
          await idle();
          eng.streamFrom = Math.max(eng.streamFrom, keep);
        } catch {
          // Ignore eviction race on close.
        }
      }
    }

    async function appendBytes(data: Uint8Array<ArrayBuffer>, id: number): Promise<boolean> {
      const { keepBehind } = bufferLimits();
      if (
        eng.buffer?.buffered.length &&
        video.currentTime - eng.buffer.buffered.start(0) > keepBehind + 4
      ) {
        await evict(keepBehind);
      }

      for (let attempt = 0; ; attempt++) {
        await idle();
        if (id !== eng.session || eng.disposed || !eng.buffer) return false;
        if (!eng.mediaSource || eng.mediaSource.readyState !== "open") return false;
        try {
          eng.buffer.appendBuffer(data);
          await idle();
          updateBufferedUI();
          return true;
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "QuotaExceededError") {
            throw error;
          }
          await evict(attempt === 0 ? 4 : 1);
          await sleep(attempt >= 2 ? 500 : 150);
        }
      }
    }

    function revokeCurrentUrl() {
      if (eng.objectUrl) {
        URL.revokeObjectURL(eng.objectUrl);
        eng.objectUrl = "";
      }
    }

    function useCompat(maxH = 1080, reason?: string) {
      if (!eng.info || eng.disposed) return;
      eng.remux = "compat";
      eng.compatMaxH = maxH;
      const label = maxH >= 2160 ? "2160p 4K" : maxH > 0 ? `${maxH}p` : "H.264";
      onCodecNoteChange?.(reason || `H.264 stream (${label}) for stable browser playback.`);
      setStatusText(`Switching to ${label}…`);
      setBuffering(true);
      restoredRef.current = false;
      const pos = video.currentTime || savedPositionRef.current;
      savedPositionRef.current = pos;
      openRemux(pos);
      if (wantPlayRef.current) void attemptPlay();
    }

    async function switchDirectToCompat(maxH: number, reason: string) {
      if (eng.disposed || !MS) return;
      const pos = video.currentTime || savedPositionRef.current;
      savedPositionRef.current = pos;
      setBuffering(true);
      setStatusText(`Switching to ${maxH}p…`);
      try {
        eng.info = await probe();
      } catch {
        restoredRef.current = false;
        video.src = mediaUrl(directMediaPath);
        video.load();
        if (wantPlayRef.current) void attemptPlay();
        return;
      }
      if (eng.disposed || !eng.info) return;
      useCompat(maxH, reason);
    }

    async function stream(from: number, resume = false) {
      const id = ++eng.session;
      eng.abort?.abort();
      eng.abort = new AbortController();
      eng.streaming = true;
      eng.streamFrom = from;
      if (!resume) targetTimeRef.current = from;

      try {
        await idle();
        if (id !== eng.session || eng.disposed || !eng.mediaSource || !eng.buffer) return;
        if (eng.mediaSource.readyState === "open") {
          try {
            eng.buffer.abort();
          } catch {
            // Ignore abort if buffer already closed.
          }
        }
        const maxhParam =
          eng.remux === "compat" && eng.compatMaxH > 0 ? `&maxh=${eng.compatMaxH}` : "";
        const audioParam =
          audioStreamRef.current !== null ? `&a=${audioStreamRef.current}` : "";
        const response = await fetch(
          mediaUrl(
            `/media/${hash}/remux?mode=${eng.remux}&t=${from.toFixed(3)}${maxhParam}${audioParam}${remuxFileParam}`,
          ),
          { signal: eng.abort.signal },
        );
        if (!response.ok || !response.body) {
          throw new Error((await response.text()) || "Stream request failed");
        }
        await idle();
        if (id !== eng.session || eng.disposed || !eng.mediaSource || !eng.buffer) return;
        if (!resume && eng.buffer.buffered.length) {
          try {
            eng.buffer.remove(0, eng.mediaSource.duration || Infinity);
            await idle();
          } catch {
            // Ignore remove race.
          }
        }
        if (id !== eng.session || eng.disposed || !eng.mediaSource || !eng.buffer) return;

        eng.streamFrom = Number(response.headers.get("X-Stream-Start")) || 0;
        eng.buffer.timestampOffset = eng.streamFrom;

        const reader = response.body.getReader();
        let appended = 0;
        let aligned = resume;
        let pending: Uint8Array[] = [];
        let pendingBytes = 0;

        const flushPending = async (): Promise<boolean> => {
          if (pendingBytes === 0) return true;
          const merged =
            pending.length === 1
              ? new Uint8Array(pending[0])
              : concatChunks(pending, pendingBytes);
          pending = [];
          pendingBytes = 0;
          if (!(await appendBytes(merged, id))) return false;
          appended += merged.byteLength;

          if (!aligned && eng.buffer && eng.buffer.buffered.length > 0) {
            const bStart = eng.buffer.buffered.start(0);
            const bEnd = eng.buffer.buffered.end(0);
            const desired = Math.max(targetTimeRef.current, bStart + 0.02);
            if (
              video.currentTime < bStart ||
              (Math.abs(video.currentTime - desired) > 0.35 && desired <= bEnd)
            ) {
              internalSeekRef.current = true;
              video.currentTime = Math.min(desired, bEnd);
            }
            aligned = true;
          }

          if (wantPlayRef.current && video.paused && !video.ended && video.readyState >= 2) {
            void attemptPlay();
          }
          return true;
        };

        for (;;) {
          const { aheadLimit } = bufferLimits();
          while (id === eng.session && !eng.disposed) {
            const range = rangeAt(video.currentTime);
            if (!range || range[1] - video.currentTime < aheadLimit) break;
            if (!(await flushPending())) {
              reader.cancel().catch(() => {});
              return;
            }
            await evict();
            await sleep(450);
          }

          if (id !== eng.session || eng.disposed) {
            reader.cancel().catch(() => {});
            return;
          }

          const { value, done } = await reader.read();
          if (id !== eng.session || eng.disposed) {
            reader.cancel().catch(() => {});
            return;
          }
          if (done) {
            await flushPending();
            break;
          }

          if (value && value.byteLength > 0) {
            pending.push(value);
            pendingBytes += value.byteLength;

            const range = rangeAt(video.currentTime);
            const ahead = range ? range[1] - video.currentTime : 0;
            const threshold = ahead < 3 ? 0 : 512 * 1024;

            if (pendingBytes >= threshold) {
              if (!(await flushPending())) {
                reader.cancel().catch(() => {});
                return;
              }
            }

            if (
              eng.remux === "copy" &&
              appended >= 8 << 20 &&
              (!eng.buffer?.buffered.length || video.readyState < 2)
            ) {
              reader.cancel().catch(() => {});
              useCompat(1080);
              return;
            }
          }
        }

        await idle();
        if (id !== eng.session || eng.disposed || !eng.info || !eng.mediaSource) return;
        const end = bufferedEnd();
        if (end < eng.info.duration - 3) {
          await sleep(800);
          if (id === eng.session && !eng.disposed) void stream(end, true);
          return;
        }
        if (eng.mediaSource.readyState === "open") {
          try {
            eng.mediaSource.endOfStream();
          } catch {
            // Ignore if already ended.
          }
        }
      } catch (error) {
        if (
          id !== eng.session ||
          eng.disposed ||
          (error instanceof Error && error.name === "AbortError")
        ) {
          return;
        }
        if (eng.remux === "copy" && (!eng.buffer || !eng.buffer.buffered.length)) {
          useCompat(1080);
          return;
        }
        setStatusText("Reconnecting…");
        setBuffering(true);
        await sleep(2000);
        if (id === eng.session && !eng.disposed) {
          void stream(bufferedEnd(), true);
        }
      } finally {
        if (id === eng.session) eng.streaming = false;
      }
    }

    function openRemux(from: number) {
      if (!MS || !eng.info) return;
      eng.session++;
      eng.abort?.abort();
      revokeCurrentUrl();

      const ms = new MS();
      eng.mediaSource = ms;
      eng.buffer = null;
      video.disableRemotePlayback = true;
      const url = URL.createObjectURL(ms);
      eng.objectUrl = url;

      ms.addEventListener(
        "sourceopen",
        () => {
          if (eng.disposed || eng.mediaSource !== ms || !eng.remux || !eng.info) return;
          try {
            eng.buffer = ms.addSourceBuffer(mime(eng.remux));
            if (Number.isFinite(eng.info.duration) && eng.info.duration > 0) {
              ms.duration = eng.info.duration;
              setDuration(eng.info.duration);
            }
            void stream(from);
          } catch {
            if (eng.remux === "copy") useCompat(1080);
          }
        },
        { once: true },
      );

      video.src = url;
      video.load();
    }

    async function startPlayback(
      fromOverride?: number,
      qualityOverride?: QualityMode,
      audioOverride?: number | null,
    ) {
      const current = latestRef.current;
      if (!readyRef.current || !current || eng.disposed) return;

      const activeQuality = qualityOverride ?? qualityRef.current;
      const numericTier =
        activeQuality === "auto" || activeQuality === "original" ? 0 : Number(activeQuality);
      const activeAudio =
        audioOverride !== undefined ? audioOverride : audioStreamRef.current;
      const defaultStreamIdx = audioTracksRef.current[0]?.streamIndex ?? null;
      const nonDefaultAudio =
        activeAudio !== null &&
        audioTracksRef.current.length > 1 &&
        activeAudio !== defaultStreamIdx;

      wantPlayRef.current = true;
      startedRef.current = true;
      setStarted(true);
      setFatalError("");
      setNeedsTap(false);
      setBuffering(true);
      restoredRef.current = false;
      eng.directRetries = 0;

      if (fromOverride !== undefined && Number.isFinite(fromOverride)) {
        savedPositionRef.current = fromOverride;
      }

      // Direct playback when container is browser-native, Auto/Original is selected,
      // AND the default audio track is active (switching embedded audio uses low-CPU remux copy)
      if (current.direct && numericTier === 0 && !nonDefaultAudio) {
        eng.remux = null;
        eng.compatMaxH = 0;
        eng.session++;
        eng.abort?.abort();
        revokeCurrentUrl();
        onCodecNoteChange?.("Direct browser playback.");
        setStatusText("Buffering…");
        video.src = mediaUrl(directMediaPath);
        video.load();
        await attemptPlay();
        return;
      }

      setStatusText("Reading header…");
      try {
        eng.info = await probe();
      } catch (error) {
        if (eng.disposed) return;
        if (current.direct) {
          eng.remux = null;
          eng.compatMaxH = 0;
          video.src = mediaUrl(directMediaPath);
          video.load();
          await attemptPlay();
          return;
        }
        startedRef.current = false;
        wantPlayRef.current = false;
        setStarted(false);
        setBuffering(false);
        setFatalError(
          errMessage(error).slice(0, 180) || "Not enough data yet — try again in a moment.",
        );
        return;
      }
      if (eng.disposed || !eng.info) return;

      if (eng.info.width > 0 && eng.info.height > 0) {
        setSourceDims({ w: eng.info.width, h: eng.info.height });
      }
      const label = `${eng.info.video.toUpperCase()} ${eng.info.width}×${eng.info.height}`;
      const audioParam = activeAudio !== null ? `&a=${activeAudio}` : "";
      const activeAudioTrack =
        audioTracksRef.current.find((t) => t.streamIndex === activeAudio) ??
        audioTracksRef.current[0];
      const audioNote =
        activeAudioTrack && audioTracksRef.current.length > 1
          ? ` · Audio: ${shortAudioLabel(activeAudioTrack)}`
          : "";

      if (!MS) {
        eng.remux = "compat";
        eng.compatMaxH = numericTier || 1080;
        restoredRef.current = true;
        onCodecNoteChange?.(`${label}${audioNote} · converted on the fly`);
        video.src = mediaUrl(
          `/media/${hash}/remux?mode=compat&maxh=${eng.compatMaxH}${audioParam}${remuxFileParam}`,
        );
        video.load();
        await attemptPlay();
        return;
      }

      if (numericTier > 0) {
        eng.remux = "compat";
        eng.compatMaxH = numericTier;
      } else {
        eng.compatMaxH = activeQuality === "original" ? 2160 : 1080;
        eng.remux = MS.isTypeSupported(mime("copy")) ? "copy" : "compat";
      }

      onCodecNoteChange?.(
        eng.remux === "copy"
          ? `${label} · original quality${audioNote}`
          : `H.264 stream (≤${eng.compatMaxH}p) from ${label}${audioNote}.`,
      );
      const from =
        savedPositionRef.current > 0 && savedPositionRef.current < eng.info.duration - 5
          ? savedPositionRef.current
          : 0;
      setStatusText("Buffering…");
      openRemux(from);
      await attemptPlay();
    }

    startPlaybackRef.current = startPlayback;

    // Smart Freeze & Stall Watchdog
    let lastObservedTime = -1;
    let stalledSince = 0;
    let stallRecoveries = 0;
    let lastTotalFrames = 0;
    let lastDroppedFrames = 0;
    let dropCheckAt = Date.now();

    const watchdog = window.setInterval(() => {
      if (eng.disposed || !startedRef.current || !wantPlayRef.current || video.ended) {
        stalledSince = 0;
        return;
      }
      if (scrubbingRef.current) return;

      const now = Date.now();
      const t = video.currentTime;

      if (!video.paused && lastObservedTime >= 0 && Math.abs(t - lastObservedTime) >= 0.05) {
        lastObservedTime = t;
        stalledSince = 0;
        if (stallRecoveries > 0 && video.readyState >= 3) stallRecoveries = 0;

        // Only auto-downgrade on frame drops when user selected "Auto"
        if (
          qualityRef.current === "auto" &&
          now - dropCheckAt >= 4000 &&
          typeof video.getVideoPlaybackQuality === "function"
        ) {
          const q = video.getVideoPlaybackQuality();
          const dTotal = q.totalVideoFrames - lastTotalFrames;
          const dDrop = q.droppedVideoFrames - lastDroppedFrames;
          lastTotalFrames = q.totalVideoFrames;
          lastDroppedFrames = q.droppedVideoFrames;
          dropCheckAt = now;

          const isHighResOriginal =
            (eng.remux === "copy" &&
              ((eng.info?.height ?? 0) > 1080 || (eng.info?.width ?? 0) > 1920)) ||
            (!eng.remux && (video.videoHeight > 1080 || video.videoWidth > 1920));

          if (isHighResOriginal && dTotal >= 45 && dDrop / dTotal > 0.45 && MS) {
            if (eng.remux === "copy") {
              useCompat(1080, "High resolution was dropping frames · switched to smooth 1080p.");
            } else {
              void switchDirectToCompat(
                1080,
                "High resolution was dropping frames · switched to smooth 1080p.",
              );
            }
          }
        }
        return;
      }

      lastObservedTime = t;
      if (!stalledSince) {
        stalledSince = now;
        return;
      }

      const stalledMs = now - stalledSince;

      if (stalledMs >= 1200) {
        if (eng.buffer && eng.buffer.buffered.length > 0 && video.readyState < 3) {
          const inRange = rangeAt(t);
          if (!inRange) {
            for (let i = 0; i < eng.buffer.buffered.length; i++) {
              const s = eng.buffer.buffered.start(i);
              if (s > t && s - t <= 2.5) {
                internalSeekRef.current = true;
                video.currentTime = s + 0.03;
                stalledSince = now;
                return;
              }
            }
          }
        }

        if (video.paused && video.readyState >= 3 && !video.error) {
          void attemptPlay();
          return;
        }
      }

      if (stalledMs >= 4500) {
        stalledSince = now;
        stallRecoveries++;
        setBuffering(true);

        if (eng.remux === "copy") {
          const hasDataHere = Boolean(rangeAt(t));
          if (qualityRef.current === "auto" && (hasDataHere || stallRecoveries >= 2)) {
            useCompat(1080, "High-resolution stream froze · switched to smooth 1080p H.264.");
          } else {
            setStatusText("Recovering stream…");
            void stream(t);
          }
        } else if (eng.remux === "compat") {
          if (
            qualityRef.current === "auto" &&
            stallRecoveries >= 2 &&
            eng.compatMaxH > 720 &&
            ((eng.info?.height ?? 0) > 1080 || (eng.info?.width ?? 0) > 1920)
          ) {
            useCompat(720, "Stepped down to 720p for uninterrupted playback.");
          } else {
            setStatusText("Recovering stream…");
            void stream(t);
          }
        } else {
          const isHighResDirect = video.videoHeight > 1080 || video.videoWidth > 1920;
          if (qualityRef.current === "auto" && stallRecoveries >= 2 && isHighResDirect && MS) {
            void switchDirectToCompat(
              1080,
              "High-resolution direct playback froze · switched to smooth 1080p.",
            );
          } else {
            setStatusText("Recovering playback…");
            savedPositionRef.current = t;
            restoredRef.current = false;
            video.src = mediaUrl(directMediaPath);
            video.load();
            void attemptPlay();
          }
        }
      }
    }, 500);

    const onLoadedMeta = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
      }
      if (video.videoWidth > 0 && video.videoHeight > 0 && !eng.remux) {
        setSourceDims({ w: video.videoWidth, h: video.videoHeight });
      }
      if (
        !restoredRef.current &&
        !eng.remux &&
        savedPositionRef.current > 0 &&
        savedPositionRef.current < video.duration - 5
      ) {
        internalSeekRef.current = true;
        video.currentTime = savedPositionRef.current;
      }
      restoredRef.current = true;
    };

    const onCanPlay = () => {
      setBuffering(false);
      updateBufferedUI();
      if (wantPlayRef.current && video.paused && !video.ended) {
        void attemptPlay();
      }
    };

    const onPlaying = () => {
      setPlaying(true);
      setBuffering(false);
      setNeedsTap(false);
      setFatalError("");
      eng.directRetries = 0;
      setStatusText("Playing");
      showControls(false);
    };

    const onPause = () => {
      setPlaying(false);
      if (!video.ended) {
        setStatusText("Paused");
        showControls(true);
      }
      saveProgress();
    };

    const onWaiting = () => {
      if (startedRef.current) {
        setBuffering(true);
        setStatusText("Buffering…");
      }
    };

    const onEnded = () => {
      wantPlayRef.current = false;
      setPlaying(false);
      setBuffering(false);
      setStatusText("Finished");
      showControls(true);
      saveProgress();
      onNearEnd?.(true);
    };

    const onSeeking = () => {
      if (internalSeekRef.current) {
        internalSeekRef.current = false;
        return;
      }
      stalledSince = 0;
      setBuffering(true);
      setStatusText("Seeking…");
      if (!eng.remux || !eng.buffer || !MS) return;
      const t = video.currentTime;
      targetTimeRef.current = t;
      if (rangeAt(t)) {
        setBuffering(false);
        return;
      }
      const head = rangeAt(t) || rangeAt(eng.streamFrom) || [eng.streamFrom, bufferedEnd()];
      if (eng.streaming && t >= head[0] - 0.5 && t <= head[1] + 5) return;
      if (eng.seekTimer !== undefined) window.clearTimeout(eng.seekTimer);
      eng.seekTimer = window.setTimeout(() => {
        if (!eng.disposed) void stream(video.currentTime);
      }, 100);
    };

    const onSeeked = () => {
      updateBufferedUI();
      if (video.readyState >= 3) setBuffering(false);
      if (wantPlayRef.current && video.paused && !video.ended) {
        void attemptPlay();
      }
    };

    let lastSave = 0;
    let notifiedNearEnd = false;
    const onTimeUpdate = () => {
      if (!scrubbingRef.current) setCurrentTime(video.currentTime);
      updateBufferedUI();
      const totalDur =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : eng.info?.duration || 0;
      if (!notifiedNearEnd && totalDur > 90 && video.currentTime / totalDur >= 0.92) {
        notifiedNearEnd = true;
        onNearEnd?.(true);
      }
      if (Date.now() - lastSave > 10000) {
        lastSave = Date.now();
        saveProgress();
      }
    };

    const onProgress = () => updateBufferedUI();

    const onVolumeChange = () => {
      setVolume(video.volume);
      setMuted(video.muted);
    };

    const onError = () => {
      if (eng.disposed) return;
      if (eng.remux === "copy" && MS && [3, 4].includes(video.error?.code || 0)) {
        useCompat(qualityRef.current === "original" ? 2160 : 1080);
        return;
      }
      if (!eng.remux && startedRef.current && eng.directRetries < 5) {
        eng.directRetries++;
        savedPositionRef.current = video.currentTime || savedPositionRef.current;
        if (eng.directRetries >= 2 && [3, 4].includes(video.error?.code || 0) && MS) {
          void switchDirectToCompat(
            1080,
            "Codec incompatible with direct play · switched to smooth 1080p.",
          );
          return;
        }
        setBuffering(true);
        setStatusText(`Waiting for pieces · retry ${eng.directRetries}/5`);
        if (eng.retryTimer !== undefined) window.clearTimeout(eng.retryTimer);
        eng.retryTimer = window.setTimeout(() => {
          if (eng.disposed || !wantPlayRef.current) return;
          restoredRef.current = false;
          video.src = mediaUrl(directMediaPath);
          video.load();
          void attemptPlay();
        }, eng.directRetries * 1500);
        return;
      }

      startedRef.current = false;
      wantPlayRef.current = false;
      setStarted(false);
      setPlaying(false);
      setBuffering(false);
      setFatalError(
        video.error?.code === 4
          ? "Source unavailable or unsupported codec. Try picking a different resolution or retrying."
          : "Playback interrupted. Check peers and retry.",
      );
      showControls(true);
    };

    const onFsChange = () => {
      const webkitFs = Boolean(video.webkitDisplayingFullscreen);
      const fs = Boolean(document.fullscreenElement || webkitFs);
      setNativeFullscreen(webkitFs);
      setIsFullscreen(fs);
      if (fs && wantPlayRef.current) {
        showControls(false);
      }
    };

    video.addEventListener("loadedmetadata", onLoadedMeta);
    video.addEventListener("loadeddata", onCanPlay);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("canplaythrough", onCanPlay);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("ended", onEnded);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("progress", onProgress);
    video.addEventListener("volumechange", onVolumeChange);
    video.addEventListener("error", onError);
    document.addEventListener("fullscreenchange", onFsChange);
    video.addEventListener("webkitbeginfullscreen", onFsChange as EventListener);
    video.addEventListener("webkitendfullscreen", onFsChange as EventListener);

    return () => {
      eng.disposed = true;
      eng.session++;
      window.clearInterval(watchdog);
      if (eng.seekTimer !== undefined) window.clearTimeout(eng.seekTimer);
      if (eng.retryTimer !== undefined) window.clearTimeout(eng.retryTimer);
      if (hideTimerRef.current !== undefined) window.clearTimeout(hideTimerRef.current);
      if (feedbackTimerRef.current !== undefined) window.clearTimeout(feedbackTimerRef.current);
      eng.abort?.abort();
      saveProgress();
      revokeCurrentUrl();
      video.removeEventListener("loadedmetadata", onLoadedMeta);
      video.removeEventListener("loadeddata", onCanPlay);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("canplaythrough", onCanPlay);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("progress", onProgress);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("error", onError);
      document.removeEventListener("fullscreenchange", onFsChange);
      video.removeEventListener("webkitbeginfullscreen", onFsChange as EventListener);
      video.removeEventListener("webkitendfullscreen", onFsChange as EventListener);
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [attemptPlay, fileIndex, hash, onCodecNoteChange, onNearEnd, probe, saveProgress, showControls]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !readyRef.current) return;
    if (!startedRef.current || fatalError) {
      void startPlaybackRef.current();
      return;
    }
    if (video.paused || video.ended) {
      wantPlayRef.current = true;
      setNeedsTap(false);
      void attemptPlay();
      showControls(false);
    } else {
      wantPlayRef.current = false;
      video.pause();
      showControls(true);
    }
  }, [attemptPlay, fatalError, showControls]);

  const seekBy = useCallback(
    (delta: number, side: "left" | "right" | "center" = "center") => {
      const video = videoRef.current;
      if (!video || !startedRef.current) return;
      const dur = duration || video.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      const next = Math.max(0, Math.min(dur, video.currentTime + delta));
      video.currentTime = next;
      setCurrentTime(next);
      flashSeek(delta > 0 ? `+${delta}s` : `${delta}s`, side);
      showControls(false);
    },
    [duration, flashSeek, showControls],
  );

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    showControls(false);
  }, [showControls]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;

    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (container.requestFullscreen) {
      void container.requestFullscreen().catch(() => {
        if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
      });
    } else if (video.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    }
    showControls(false);
  }, [showControls]);

  const cycleRate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const idx = RATES.indexOf(rate);
    const next = RATES[(idx + 1) % RATES.length];
    video.playbackRate = next;
    setRate(next);
    showControls(false);
  }, [rate, showControls]);

  const selectQuality = useCallback(
    (next: QualityMode) => {
      qualityRef.current = next;
      setQuality(next);
      setQualityOpen(false);
      showControls(false);
      if (startedRef.current) {
        const pos = videoRef.current?.currentTime || savedPositionRef.current;
        void startPlaybackRef.current(pos, next);
      }
    },
    [showControls],
  );

  const selectAudioTrack = useCallback(
    (streamIndex: number) => {
      const currentEffective =
        audioStreamRef.current ?? audioTracksRef.current[0]?.streamIndex ?? null;
      setAudioOpen(false);
      showControls(false);
      if (currentEffective === streamIndex) {
        return;
      }
      audioStreamRef.current = streamIndex;
      setAudioStream(streamIndex);
      if (startedRef.current) {
        const pos = videoRef.current?.currentTime || savedPositionRef.current;
        void startPlaybackRef.current(pos, qualityRef.current, streamIndex);
      }
    },
    [showControls],
  );

  const handleRetry = useCallback(() => {
    const video = videoRef.current;
    const pos = video?.currentTime || savedPositionRef.current;
    void startPlaybackRef.current(pos);
  }, []);

  // Keyboard, remote control and D-pad handling.
  //
  // - Controls hidden / nothing focused: Left/Right seek, Enter/OK toggles play,
  //   Up/Down reveal the controls (TV) or change volume (desktop).
  // - A control focused: arrows move focus between controls; on the timeline
  //   Left/Right seek instead.
  // - Media keys (play/pause/rewind/fast-forward/next/previous) work anywhere.
  // - Back: close menu → hide controls → leave fullscreen → leave the player.
  const navStateRef = useRef({ onBack, onNext, onPrev, tv, immersive });
  navStateRef.current = { onBack, onNext, onPrev, tv, immersive };

  useEffect(() => {
    function focusControl(el: HTMLElement | null | undefined) {
      if (!el) return;
      el.focus({ preventScroll: true });
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (document.querySelector("dialog[open]")) return;
      const container = containerRef.current;
      if (!container) return;
      const nav = navStateRef.current;
      const target = event.target as HTMLElement | null;
      const onBody = !target || target === document.body || target === document.documentElement;
      const inside = !!target && container.contains(target);
      if (!onBody && !inside && target?.closest("input, textarea, select, [contenteditable]")) return;

      const key = remoteKey(event);
      const lower = key.length === 1 ? key.toLowerCase() : key;
      const video = videoRef.current;
      const menuOpen = qualityOpenRef.current || audioOpenRef.current;
      const focused = inside && target !== container ? target : null;
      const handled = () => {
        event.preventDefault();
        event.stopPropagation();
      };

      // Media keys from remotes and keyboards.
      switch (key) {
        case "MediaPlayPause":
          handled();
          togglePlay();
          return;
        case "MediaPlay":
          handled();
          if (!video || video.paused) togglePlay();
          return;
        case "MediaPause":
        case "MediaStop":
          handled();
          if (video && !video.paused) togglePlay();
          return;
        case "MediaRewind":
          handled();
          seekBy(-30, "left");
          return;
        case "MediaFastForward":
          handled();
          seekBy(30, "right");
          return;
        case "MediaTrackNext":
          if (nav.onNext) {
            handled();
            nav.onNext();
          }
          return;
        case "MediaTrackPrevious":
          if (nav.onPrev) {
            handled();
            nav.onPrev();
          }
          return;
      }

      // Back / Escape.
      if (isBackKey(event) || key === "Escape") {
        if (!onBody && !inside) return;
        if (menuOpen) return; // the menu's own handler closes it
        if (focused) {
          // First Back steps out of the controls (and hides them while playing).
          handled();
          if (playing) setControlsVisible(false);
          container.focus({ preventScroll: true });
          return;
        }
        if (document.fullscreenElement) {
          if (key !== "Escape") {
            handled();
            void document.exitFullscreen().catch(() => {});
          }
          return;
        }
        if (nav.onBack && (nav.tv || nav.immersive)) {
          handled();
          nav.onBack();
        }
        return;
      }

      if (!onBody && !inside) {
        // Focus is elsewhere on the page: only the letter shortcuts apply.
        if (!["k", "j", "l", "m", "f", "c"].includes(lower)) return;
      }

      const dirKey = key.startsWith("Arrow") ? key : "";
      if (dirKey) {
        if (menuOpen) return; // menus handle their own arrows
        const isScrub = !!focused && focused === scrubRef.current;
        const isRange = focused instanceof HTMLInputElement && focused.type === "range";
        const step = event.repeat ? 30 : 10;

        if (isScrub && (dirKey === "ArrowLeft" || dirKey === "ArrowRight")) {
          handled();
          seekBy(dirKey === "ArrowLeft" ? -step : step, dirKey === "ArrowLeft" ? "left" : "right");
          showControls(false);
          return;
        }
        if (isRange && (dirKey === "ArrowLeft" || dirKey === "ArrowRight")) {
          showControls(false);
          return; // native slider step
        }

        if (focused) {
          handled();
          showControls(false);
          const dir =
            dirKey === "ArrowLeft"
              ? "left"
              : dirKey === "ArrowRight"
                ? "right"
                : dirKey === "ArrowUp"
                  ? "up"
                  : "down";
          const candidates = focusableIn(container).filter((el) => !el.closest(".kp-menu"));
          focusControl(findNext(focused.getBoundingClientRect(), dir, candidates, focused));
          return;
        }

        // Nothing in the player is focused.
        handled();
        if (dirKey === "ArrowLeft" || dirKey === "ArrowRight") {
          seekBy(dirKey === "ArrowLeft" ? -step : step, dirKey === "ArrowLeft" ? "left" : "right");
          return;
        }
        if (nav.tv || nav.immersive) {
          showControls(false);
          focusControl(
            dirKey === "ArrowUp"
              ? container.querySelector<HTMLElement>(".kp-top .kp-pill-btn, .kp-top button")
              : scrubRef.current,
          );
          return;
        }
        if (video) {
          const next =
            dirKey === "ArrowUp"
              ? Math.min(1, video.volume + 0.05)
              : Math.max(0, video.volume - 0.05);
          video.volume = next;
          if (dirKey === "ArrowUp") video.muted = false;
          flashSeek(`Volume ${Math.round(next * 100)}%`, "center");
          showControls(false);
        }
        return;
      }

      if (key === "Enter" || lower === " " || lower === "k") {
        // Buttons and links handle Enter/Space themselves.
        if (focused && focused !== scrubRef.current && focused.closest("button, a, input")) {
          showControls(false);
          return;
        }
        if (key === "Enter" && !onBody && !inside) return;
        handled();
        if (event.repeat) return;
        togglePlay();
        return;
      }

      if (!["j", "l", "m", "f", "c"].includes(lower)) {
        // Any other key while watching just wakes the controls.
        if (inside || onBody) showControls(false);
        return;
      }
      handled();
      if (event.repeat && ["m", "f", "c"].includes(lower)) return;
      if (lower === "j") seekBy(-10, "left");
      else if (lower === "l") seekBy(10, "right");
      else if (lower === "m") toggleMute();
      else if (lower === "f") toggleFullscreen();
      else if (lower === "c") setSubOpenSignal((n) => n + 1);
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [flashSeek, playing, seekBy, showControls, toggleFullscreen, toggleMute, togglePlay]);

  // TV / immersive: put focus on the player so the remote drives it at once.
  useEffect(() => {
    if (!immersive && !tv) return;
    const c = containerRef.current;
    if (c && (document.activeElement === document.body || !document.activeElement)) {
      c.focus({ preventScroll: true });
    }
  }, [immersive, tv]);

  // Menus: focus the selected item on open; Up/Down/Home/End move inside.
  useEffect(() => {
    const ref = qualityOpen ? qualityMenuRef : audioOpen ? audioMenuRef : null;
    if (!ref) return;
    const menu = ref.current?.querySelector<HTMLElement>(".kp-menu");
    if (!menu) return;
    const items = () => Array.from(menu.querySelectorAll<HTMLElement>(".kp-menu-item"));
    const selected = menu.querySelector<HTMLElement>('.kp-menu-item[aria-checked="true"]') || items()[0];
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: "nearest" });
    const onMenuKey = (e: KeyboardEvent) => {
      const list = items();
      const idx = list.indexOf(document.activeElement as HTMLElement);
      let next = -1;
      if (e.key === "ArrowDown") next = (idx + 1) % list.length;
      else if (e.key === "ArrowUp") next = (idx - 1 + list.length) % list.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = list.length - 1;
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Tab") {
        e.preventDefault();
        return;
      }
      if (next >= 0) {
        e.preventDefault();
        list[next].focus({ preventScroll: true });
        list[next].scrollIntoView({ block: "nearest" });
      }
    };
    menu.addEventListener("keydown", onMenuKey);
    return () => menu.removeEventListener("keydown", onMenuKey);
  }, [qualityOpen, audioOpen]);

  const calcScrubTime = (clientX: number): number => {
    const el = scrubRef.current;
    if (!el || !duration) return 0;
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return pct * duration;
  };

  const onScrubDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!started || !duration) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    setScrubTime(calcScrubTime(e.clientX));
    showControls(true);
  };

  const onScrubMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    setScrubTime(calcScrubTime(e.clientX));
  };

  const onScrubUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    const t = calcScrubTime(e.clientX);
    setScrubTime(null);
    const video = videoRef.current;
    if (video && Number.isFinite(t)) {
      video.currentTime = t;
      setCurrentTime(t);
    }
    showControls(false);
  };

  const onSurfaceUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (qualityOpen || audioOpen) {
      setQualityOpen(false);
      setAudioOpen(false);
      showControls(false);
      return;
    }
    if (!ready) return;
    if (!started) {
      togglePlay();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const xRatio = (e.clientX - rect.left) / rect.width;
    const side: "left" | "right" | "center" =
      xRatio < 0.32 ? "left" : xRatio > 0.68 ? "right" : "center";

    if (e.pointerType !== "mouse") {
      const now = Date.now();
      if (
        side !== "center" &&
        lastTapRef.current.side === side &&
        now - lastTapRef.current.time < 320
      ) {
        seekBy(side === "left" ? -10 : 10, side);
        lastTapRef.current = { time: 0, side: "center" };
        return;
      }
      lastTapRef.current = { time: now, side };
      if (controlsVisible && playing) {
        setControlsVisible(false);
      } else {
        showControls(false);
      }
    } else {
      togglePlay();
    }
  };

  const uiOpen =
    controlsVisible ||
    qualityOpen ||
    audioOpen ||
    !playing ||
    !started ||
    buffering ||
    Boolean(fatalError);
  const displayTime = scrubTime ?? currentTime;
  const playedPct = duration > 0 ? Math.min(100, (displayTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEndTime / duration) * 100) : 0;
  const effectiveAudioStream = audioStream ?? audioTracks[0]?.streamIndex ?? null;
  const activeAudioTrack =
    audioTracks.find((t) => t.streamIndex === effectiveAudioStream) ?? audioTracks[0];

  return (
    <div
      ref={containerRef}
      className={`kp ${uiOpen ? "kp-ui-open" : ""} ${isFullscreen ? "kp-fs" : ""} ${
        immersive ? "kp-immersive" : ""
      } ${tv ? "kp-tv" : ""} ${title ? "has-title" : ""}`}
      data-nav="native"
      tabIndex={-1}
      aria-label={title ? `Player: ${title}` : "Video player"}
      onFocus={(e) => {
        if (e.target !== e.currentTarget) showControls(false);
      }}
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse") return;
        if (lastPointerRef.current.x === e.clientX && lastPointerRef.current.y === e.clientY) {
          return;
        }
        lastPointerRef.current = { x: e.clientX, y: e.clientY };
        showControls(false);
      }}
      onPointerLeave={(e) => {
        if (
          e.pointerType === "mouse" &&
          playing &&
          !scrubbingRef.current &&
          !qualityOpen &&
          !audioOpen
        ) {
          setControlsVisible(false);
        }
      }}
    >
      <video
        ref={videoRef}
        className="kp-video"
        playsInline
        preload="none"
        aria-label="Movie player"
      />

      {/* Custom Styled Subtitle Overlay */}
      {activeCues.length > 0 && !nativeFullscreen && (
        <div
          className="kp-subs"
          style={cueContainerStyle(subtitleStyle, uiOpen)}
          aria-live="off"
        >
          {activeCues.map((cueText, idx) =>
            parseCueLines(cueText).map((tokens, lineIdx) => (
              <div key={`${idx}-${lineIdx}`} className="kp-sub-line">
                <span style={cueLineStyle(subtitleStyle)}>
                  {tokens.map((tok, tIdx) => {
                    let node: React.ReactNode = tok.text;
                    if (tok.underline) node = <u>{node}</u>;
                    if (tok.italic) node = <em>{node}</em>;
                    if (tok.bold) node = <strong>{node}</strong>;
                    return <span key={tIdx}>{node}</span>;
                  })}
                </span>
              </div>
            )),
          )}
        </div>
      )}

      <div className="kp-surface" onPointerUp={onSurfaceUp} />
      <div className="kp-scrim" />

      {/* Top Overlay Bar: Status pill + Resolution Dropdown */}
      <div className="kp-top" onClick={(e) => e.stopPropagation()}>
        <div className="kp-top-left">
          {onBack && (
            <button
              type="button"
              className="kp-icon-btn kp-back"
              aria-label={backLabel}
              title={backLabel}
              onClick={() => {
                if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
                onBack();
              }}
            >
              <ArrowLeftIcon size={20} />
            </button>
          )}
          {title && (
            <div className="kp-title">
              <strong>{title}</strong>
              {subtitle && <span>{subtitle}</span>}
            </div>
          )}
          <span
            className={`kp-status-pill ${playing && !buffering && !fatalError ? "is-quiet" : ""}`}
            role="status"
            aria-live="polite"
          >
            <span className={`kp-status-dot ${playing && !buffering ? "live" : ""}`} />
            {statusText}
          </span>
        </div>

        <div className="kp-top-actions">
          {onOpenSources && (
            <button
              type="button"
              className="kp-pill-btn"
              aria-label="Switch source"
              title="Switch source"
              onClick={onOpenSources}
            >
              <SlidersIcon size={13} />
              <span className="kp-pill-label">Sources</span>
            </button>
          )}
          {audioTracks.length > 0 && (
            <div className="kp-dropdown" ref={audioMenuRef}>
              <button
                type="button"
                className="kp-pill-btn mono"
                aria-haspopup="menu"
                aria-expanded={audioOpen}
                aria-label="Audio track"
                onClick={() => {
                  setQualityOpen(false);
                  setAudioOpen((open) => {
                    const next = !open;
                    showControls(next);
                    return next;
                  });
                }}
              >
                <VolumeIcon size={13} />
                <span>{shortAudioLabel(activeAudioTrack)}</span>
                <ChevronDownIcon size={13} />
              </button>

              {audioOpen && (
                <div className="kp-menu" role="menu" aria-label="Select audio track">
                  {audioTracks.map((tr) => {
                    const selected = effectiveAudioStream === tr.streamIndex;
                    const hint = audioTrackHint(tr);
                    const tag =
                      tr.language && tr.language !== "und"
                        ? tr.language.toUpperCase()
                        : tr.codec.toUpperCase();
                    return (
                      <button
                        key={tr.streamIndex}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={`kp-menu-item ${selected ? "active" : ""}`}
                        onClick={() => selectAudioTrack(tr.streamIndex)}
                      >
                        <span className="kp-menu-check">
                          {selected && <CheckIcon size={13} />}
                        </span>
                        <span className="kp-menu-label">
                          <strong>{tr.label}</strong>
                          {hint && <small>{hint}</small>}
                        </span>
                        {tag && <span className="kp-menu-tag">{tag}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="kp-dropdown" ref={qualityMenuRef}>
            <button
              type="button"
              className="kp-pill-btn mono"
              aria-haspopup="menu"
              aria-expanded={qualityOpen}
              aria-label="Resolution"
              onClick={() => {
                setAudioOpen(false);
                setQualityOpen((open) => {
                  const next = !open;
                  showControls(next);
                  return next;
                });
              }}
            >
              <span>{buttonLabelForQuality(quality, detectedTier)}</span>
              <ChevronDownIcon size={13} />
            </button>

            {qualityOpen && (
              <div className="kp-menu" role="menu" aria-label="Select resolution">
                {qualityOptions.map((opt) => {
                  const selected = quality === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`kp-menu-item ${selected ? "active" : ""}`}
                      onClick={() => selectQuality(opt.id)}
                    >
                      <span className="kp-menu-check">
                        {selected && <CheckIcon size={13} />}
                      </span>
                      <span className="kp-menu-label">
                        <strong>{opt.label}</strong>
                        {opt.hint && <small>{opt.hint}</small>}
                      </span>
                      {opt.tag && <span className="kp-menu-tag">{opt.tag}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Center Transport Controls */}
      <div className="kp-center">
        {!ready && !started ? (
          <div className="kp-loading-pill">
            <span className="kp-spinner" />
            <span>{statusText}</span>
          </div>
        ) : fatalError ? (
          <div className="kp-error" onClick={(e) => e.stopPropagation()}>
            <p>{fatalError}</p>
            <Button size="sm" onClick={handleRetry}>
              <RefreshIcon size={14} /> Retry
            </Button>
          </div>
        ) : !started || needsTap ? (
          <div className="kp-transport always" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="kp-play-hero"
              aria-label="Play movie"
              onClick={togglePlay}
            >
              <PlayIcon size={28} style={{ marginLeft: 3 }} />
            </button>
          </div>
        ) : (
          <div
            className={`kp-transport ${buffering ? "always" : ""}`}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="kp-skip-hero"
              aria-label="Back 10 seconds"
              onClick={() => seekBy(-10, "left")}
            >
              <SkipBackIcon size={20} />
            </button>

            {buffering ? (
              <div className="kp-buffering-ring" aria-label="Buffering">
                <span className="kp-spinner kp-spinner-lg" />
              </div>
            ) : (
              <button
                type="button"
                className="kp-play-hero"
                aria-label={playing ? "Pause" : "Play"}
                onClick={togglePlay}
              >
                {playing ? (
                  <PauseIcon size={26} />
                ) : (
                  <PlayIcon size={28} style={{ marginLeft: 3 }} />
                )}
              </button>
            )}

            <button
              type="button"
              className="kp-skip-hero"
              aria-label="Forward 10 seconds"
              onClick={() => seekBy(10, "right")}
            >
              <SkipForwardIcon size={20} />
            </button>
          </div>
        )}
      </div>

      {seekFeedback && (
        <div className={`kp-seek-badge ${seekFeedback.side}`}>{seekFeedback.label}</div>
      )}

      {/* Bottom Scrubber & Action Row */}
      <div className="kp-bottom" onClick={(e) => e.stopPropagation()}>
        <div className="kp-timeline">
          <span className="kp-time-now">{formatClock(displayTime)}</span>
          <div
            ref={scrubRef}
            className={`kp-scrub ${scrubTime !== null ? "active" : ""}`}
            role="slider"
            aria-label="Seek timeline"
            aria-valuemin={0}
            aria-valuemax={Math.floor(duration)}
            aria-valuenow={Math.floor(displayTime)}
            aria-valuetext={`${formatClock(displayTime)} of ${formatClock(duration)}`}
            tabIndex={0}
            onPointerDown={onScrubDown}
            onPointerMove={(e) => {
              onScrubMove(e);
              if (e.pointerType === "mouse" && duration > 0) setHoverTime(calcScrubTime(e.clientX));
            }}
            onPointerLeave={() => setHoverTime(null)}
            onPointerUp={onScrubUp}
            onPointerCancel={onScrubUp}
            onFocus={() => setScrubFocused(true)}
            onBlur={() => setScrubFocused(false)}
          >
            <div className="kp-scrub-rail">
              <div className="kp-scrub-buf" style={{ width: `${bufferedPct}%` }} />
              {hoverTime !== null && scrubTime === null && (
                <div
                  className="kp-scrub-hover"
                  style={{ width: `${duration > 0 ? Math.min(100, (hoverTime / duration) * 100) : 0}%` }}
                />
              )}
              <div className="kp-scrub-fill" style={{ width: `${playedPct}%` }} />
              <div className="kp-scrub-knob" style={{ left: `${playedPct}%` }} />
            </div>
            {(scrubTime !== null || hoverTime !== null || scrubFocused) && duration > 0 && (
              <div
                className="kp-scrub-tip"
                style={{
                  left: `${
                    scrubTime === null && hoverTime !== null
                      ? Math.min(100, (hoverTime / duration) * 100)
                      : playedPct
                  }%`,
                }}
              >
                {formatClock(scrubTime ?? hoverTime ?? displayTime)}
              </div>
            )}
          </div>
          <span className="kp-time-left">
            {duration > 0 ? `-${formatClock(Math.max(0, duration - displayTime))}` : "0:00"}
          </span>
        </div>

        <div className="kp-row">
          <div className="kp-row-left">
            <button
              type="button"
              className="kp-btn kp-desktop-only"
              disabled={!ready}
              aria-label={playing ? "Pause" : "Play"}
              onClick={togglePlay}
            >
              {playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
            </button>
            <button
              type="button"
              className="kp-btn kp-desktop-only"
              disabled={!started}
              aria-label="Back 10 seconds"
              title="Back 10s (J)"
              onClick={() => seekBy(-10, "left")}
            >
              <SkipBackIcon size={18} />
            </button>
            <button
              type="button"
              className="kp-btn kp-desktop-only"
              disabled={!started}
              aria-label="Forward 10 seconds"
              title="Forward 10s (L)"
              onClick={() => seekBy(10, "right")}
            >
              <SkipForwardIcon size={18} />
            </button>

            <div className="kp-vol">
              <button
                type="button"
                className="kp-btn"
                aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                onClick={toggleMute}
              >
                {muted || volume === 0 ? (
                  <VolumeMuteIcon size={17} />
                ) : (
                  <VolumeIcon size={17} />
                )}
              </button>
              <input
                type="range"
                className="kp-vol-range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (videoRef.current) {
                    videoRef.current.volume = v;
                    videoRef.current.muted = v === 0;
                  }
                }}
              />
            </div>

          </div>

          <div className="kp-row-right">
            {onNext && (
              <button
                type="button"
                className="kp-btn kp-next"
                aria-label={nextLabel ? `Next episode, ${nextLabel}` : "Next episode"}
                title="Next episode"
                onClick={onNext}
              >
                <SkipNextIcon size={16} />
                <span>{nextLabel ? `Next · ${nextLabel}` : "Next episode"}</span>
              </button>
            )}
            <button
              type="button"
              className="kp-btn kp-rate"
              aria-label={`Speed ${rate}x`}
              title="Playback speed"
              onClick={cycleRate}
            >
              {rate}×
            </button>
            <button
              ref={subBtnRef}
              type="button"
              className={`kp-btn ${subActive ? "active" : ""}`}
              aria-label="Subtitles & appearance"
              title="Subtitles & appearance (C)"
              onClick={() => setSubOpenSignal((n) => n + 1)}
            >
              <SubtitlesIcon size={18} />
            </button>
            <button
              type="button"
              className="kp-btn"
              aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              title="Fullscreen (F)"
              onClick={toggleFullscreen}
            >
              {isFullscreen ? (
                <ExitFullscreenIcon size={17} />
              ) : (
                <FullscreenIcon size={17} />
              )}
            </button>
          </div>
        </div>
      </div>

      {upNext && onNext && (
        <div className="kp-upnext" onClick={(e) => e.stopPropagation()}>
          <div className="kp-upnext-copy">
            <span>Up next · {upNext.code}</span>
            <strong>{upNext.name}</strong>
          </div>
          <button
            type="button"
            className="kp-upnext-btn"
            disabled={upNext.busy}
            onClick={onNext}
          >
            <PlayIcon size={15} />
            {upNext.busy ? "Starting…" : "Play now"}
          </button>
        </div>
      )}

      <SubtitleDialog
        hash={hash}
        fileIndex={fileIndex ?? (latest && latest.fileIndex >= 0 ? latest.fileIndex : undefined)}
        isComplete={latest?.state === "complete"}
        video={videoEl}
        openSignal={subOpenSignal}
        nativeFullscreen={nativeFullscreen}
        subtitleStyle={subtitleStyle}
        onStyleChange={handleStyleChange}
        onCuesChange={setActiveCues}
        onCloseFocus={() => subBtnRef.current?.focus()}
        onActiveChange={setSubActive}
      />
    </div>
  );
}
