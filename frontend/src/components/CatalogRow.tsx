import { useCallback, useEffect, useRef, useState } from "react";
import { client } from "../api";
import type { CatalogItem } from "../gen/bigflix/v1/bigflix_pb";
import type { NavigateFn } from "../types";
import { ChevronLeftIcon, ChevronRightIcon } from "./Icons";
import { CatalogCard } from "./MovieCard";

export interface CatalogRowRequest {
  mediaType: "all" | "movie" | "tv";
  feed: string;
  genre?: string;
  sort?: string;
}

interface CatalogRowProps {
  title: string;
  subtitle?: string;
  seeAllHref?: string;
  items?: CatalogItem[];
  request?: CatalogRowRequest;
  excludeTmdbId?: number;
  showTypeBadge?: boolean;
  navigate: NavigateFn;
}

export function CatalogRow({
  title,
  subtitle,
  seeAllHref,
  items: givenItems,
  request,
  excludeTmdbId = 0,
  showTypeBadge = false,
  navigate,
}: CatalogRowProps) {
  const [fetched, setFetched] = useState<CatalogItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const reqKey = request
    ? `${request.mediaType}|${request.feed}|${request.genre || ""}|${request.sort || ""}`
    : "";

  useEffect(() => {
    if (!request) return;
    let active = true;
    setFetched(null);
    setFailed(false);
    client
      .browseCatalog({
        mediaType: request.mediaType,
        feed: request.feed,
        genre: request.genre || "",
        sort: request.sort || "",
        query: "",
        page: 1,
      })
      .then((res) => {
        if (!active) return;
        if (res.errorMessage) setFailed(true);
        setFetched(res.items);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqKey]);

  const source = givenItems ?? fetched;
  const items = (source || []).filter((i) => !excludeTmdbId || i.tmdbId !== excludeTmdbId).slice(0, 20);
  const loading = !givenItems && !fetched && !failed;

  const updateArrows = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setCanPrev(el.scrollLeft > 4);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateArrows();
    const el = trackRef.current;
    if (!el) return;
    const ro = new ResizeObserver(updateArrows);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateArrows, items.length, loading]);

  function scrollByPage(dir: 1 | -1) {
    const el = trackRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  }

  if (!loading && items.length === 0) return null;

  return (
    <section className="row" aria-label={title}>
      <div className="row-head">
        <div className="row-title">
          <h2>{title}</h2>
          {subtitle && <span className="muted">{subtitle}</span>}
        </div>
        {seeAllHref && (
          <a
            className="row-see-all"
            href={seeAllHref}
            onClick={(e) => {
              e.preventDefault();
              navigate(seeAllHref);
            }}
          >
            See all <ChevronRightIcon size={14} />
          </a>
        )}
      </div>
      <div className="row-viewport">
        <button
          type="button"
          className="row-arrow is-prev"
          aria-label={`Scroll ${title} left`}
          onClick={() => scrollByPage(-1)}
          disabled={!canPrev}
          tabIndex={-1}
        >
          <ChevronLeftIcon size={22} />
        </button>
        <div className="row-track" ref={trackRef} onScroll={updateArrows}>
          {loading
            ? Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="poster-card row-item" aria-hidden="true">
                  <div className="skeleton-frame" />
                  <div className="poster-info">
                    <div className="skeleton-bar" />
                    <div className="skeleton-bar sm" />
                  </div>
                </div>
              ))
            : items.map((item) => (
                <div className="row-item" key={`${item.mediaType}-${item.tmdbId}-${item.ytsId}`}>
                  <CatalogCard item={item} showTypeBadge={showTypeBadge} navigate={navigate} />
                </div>
              ))}
        </div>
        <button
          type="button"
          className="row-arrow is-next"
          aria-label={`Scroll ${title} right`}
          onClick={() => scrollByPage(1)}
          disabled={!canNext}
          tabIndex={-1}
        >
          <ChevronRightIcon size={22} />
        </button>
      </div>
    </section>
  );
}

const MOVIE_ROW_GENRES = ["Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family", "Fantasy", "History", "Horror", "Mystery", "Romance", "Thriller", "War", "Western"];
const TV_ROW_GENRES = ["Animation", "Comedy", "Crime", "Documentary", "Drama", "Family", "Mystery", "War", "Western"];

/** Maps TMDB genre names (e.g. "Science Fiction", "Action & Adventure") to catalog filter names. */
export function pickRowGenre(genres: string[], mediaType: "movie" | "tv"): string {
  const allowed = mediaType === "tv" ? TV_ROW_GENRES : MOVIE_ROW_GENRES;
  for (const g of genres) {
    if (/science fiction|sci-fi/i.test(g)) return "Sci-Fi";
    if (/action/i.test(g)) return "Action";
    const hit = allowed.find((a) => a.toLowerCase() === g.toLowerCase());
    if (hit) return hit;
  }
  return "";
}
