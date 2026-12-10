import { useEffect, useState } from "react";
import { client, errMessage } from "../api";
import type { CatalogItem } from "../gen/bigflix/v1/bigflix_pb";
import type { NavigateFn } from "../types";
import { InfoIcon, PlayIcon, TvIcon } from "./Icons";
import { Button } from "./ui";

interface DiscoverHeroProps {
  items: CatalogItem[];
  navigate: NavigateFn;
}

const ROTATE_MS = 9000;

function detailHref(item: CatalogItem): string {
  return item.mediaType === "tv" ? `/series/${item.tmdbId}` : `/movie/${item.tmdbId}`;
}

export function DiscoverHero({ items, navigate }: DiscoverHeroProps) {
  const slides = items.filter((i) => i.backdrop && i.tmdbId > 0).slice(0, 5);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");

  const count = slides.length;
  const active = count ? slides[index % count] : null;

  useEffect(() => {
    setIndex(0);
  }, [count]);

  useEffect(() => {
    if (paused || count < 2) return;
    const t = window.setInterval(() => setIndex((i) => (i + 1) % count), ROTATE_MS);
    return () => window.clearInterval(t);
  }, [paused, count]);

  useEffect(() => {
    setError("");
  }, [index]);

  if (!active) return null;

  async function play(item: CatalogItem) {
    if (item.mediaType === "tv") {
      navigate(detailHref(item));
      return;
    }
    setStarting(true);
    setError("");
    try {
      const res = await client.startPlayback({ mediaType: "movie", tmdbId: item.tmdbId, keep: false });
      if (res.download?.hash) {
        navigate(`/watch/${res.download.hash}`);
        return;
      }
      navigate(detailHref(item));
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setStarting(false);
    }
  }

  const isTv = active.mediaType === "tv";

  return (
    <section
      className="hero"
      aria-roledescription="carousel"
      aria-label="Featured titles"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="hero-media" aria-hidden="true">
        {slides.map((s, i) => (
          <img
            key={`${s.mediaType}-${s.tmdbId}`}
            src={s.backdrop}
            alt=""
            referrerPolicy="no-referrer"
            className={i === index % count ? "is-active" : ""}
            loading={i === 0 ? "eager" : "lazy"}
          />
        ))}
      </div>
      <div className="hero-scrim" aria-hidden="true" />

      <div className="hero-content" key={`${active.mediaType}-${active.tmdbId}`}>
        <span className="hero-eyebrow">
          {isTv ? "Featured series" : "Featured movie"}
        </span>
        <h1 className="hero-title">{active.title}</h1>
        <div className="hero-meta">
          {active.rating > 0 && <span className="hero-rating mono">★ {active.rating.toFixed(1)}</span>}
          {!!active.year && <span className="mono">{active.year}</span>}
          {active.runtime > 0 && <span className="mono">{active.runtime}m</span>}
          {active.genres.slice(0, 3).map((g) => (
            <span key={g}>{g}</span>
          ))}
        </div>
        {active.overview && <p className="hero-overview">{active.overview}</p>}
        <div className="hero-actions">
          <Button disabled={starting} onClick={() => void play(active)}>
            {isTv ? <TvIcon size={16} /> : <PlayIcon size={16} />}
            {isTv ? "View episodes" : starting ? "Finding best source…" : "Play"}
          </Button>
          <Button variant="secondary" className="hero-btn-glass" onClick={() => navigate(detailHref(active))}>
            <InfoIcon size={16} /> More info
          </Button>
        </div>
        {error && (
          <p className="hero-error" role="alert">
            {error}
          </p>
        )}
      </div>

      {count > 1 && (
        <div className="hero-dots" role="tablist" aria-label="Choose featured title">
          {slides.map((s, i) => (
            <button
              key={`${s.mediaType}-${s.tmdbId}`}
              type="button"
              role="tab"
              aria-selected={i === index % count}
              aria-label={s.title}
              className={i === index % count ? "is-active" : ""}
              onClick={() => setIndex(i)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
