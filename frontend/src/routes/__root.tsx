import { useEffect, useState } from "react";
import {
  Link,
  Outlet,
  createRootRouteWithContext,
  useRouteContext,
  useRouterState,
} from "@tanstack/react-router";
import {
  BrandMarkIcon,
  CompassIcon,
  DownloadIcon,
  FilmIcon,
  LockIcon,
  SearchIcon,
  SettingsIcon,
  TvIcon,
} from "../components/Icons";
import { NotFoundView } from "../components/NotFoundView";
import { TopbarSearch } from "../components/TopbarSearch";
import type { RouterContext } from "../router";

function RootLayout() {
  const { lock } = useRouteContext({ from: "__root__" });
  const { pathname, searchStr } = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      searchStr: s.location.searchStr,
    }),
  });
  const [scrolled, setScrolled] = useState(false);
  const [mobileSearch, setMobileSearch] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setMobileSearch(false);
  }, [pathname, searchStr]);

  const discoverParams = new URLSearchParams(searchStr);
  const overHero =
    (pathname === "/" &&
      !discoverParams.get("q") &&
      !discoverParams.get("feed") &&
      !discoverParams.get("page")) ||
    pathname.startsWith("/movie/") ||
    /^\/series\/[^/]+/.test(pathname);

  const isDiscover = pathname === "/";
  const isMovies = pathname === "/movies" || pathname.startsWith("/movie/") || pathname.startsWith("/sources/");
  const isSeries = pathname === "/series" || pathname.startsWith("/series/");
  const isDownloads = pathname === "/downloads" || pathname.startsWith("/watch/");
  const isSettings = pathname === "/settings";

  return (
    <>
      <header
        className={`kino-topbar ${overHero && !scrolled && !mobileSearch ? "is-transparent" : ""}`}
      >
        <div className="kino-topbar-inner">
          <Link className="kino-brand" to="/" aria-label="Bigflix home">
            <span className="kino-brand-mark">
              <BrandMarkIcon size={15} />
            </span>
            <span>Bigflix</span>
          </Link>

          <nav className="kino-nav" aria-label="Main navigation">
            <Link to="/" aria-current={isDiscover ? "page" : undefined}>
              Discover
            </Link>
            <Link to="/movies" aria-current={isMovies ? "page" : undefined}>
              Movies
            </Link>
            <Link to="/series" aria-current={isSeries ? "page" : undefined}>
              TV Series
            </Link>
            <Link to="/downloads" aria-current={isDownloads ? "page" : undefined}>
              Downloads
            </Link>
          </nav>

          <div className="kino-actions">
            <TopbarSearch className="kino-search-desktop" />
            <button
              type="button"
              className="ds-btn ds-btn-ghost ds-btn-icon kino-search-toggle"
              onClick={() => setMobileSearch((v) => !v)}
              aria-label="Search"
              aria-expanded={mobileSearch}
              title="Search"
            >
              <SearchIcon size={18} />
            </button>
            <Link
              className="ds-btn ds-btn-ghost ds-btn-icon"
              to="/settings"
              aria-label="Settings"
              aria-current={isSettings ? "page" : undefined}
              title="Settings"
            >
              <SettingsIcon size={18} />
            </Link>
            <button
              type="button"
              className="ds-btn ds-btn-ghost ds-btn-icon"
              onClick={lock}
              aria-label="Lock session"
              title="Lock session"
            >
              <LockIcon size={18} />
            </button>
          </div>
        </div>
        {mobileSearch && (
          <div className="kino-search-mobile">
            <TopbarSearch autoFocus onDone={() => setMobileSearch(false)} />
          </div>
        )}
      </header>

      <main className={`kino-main ${overHero ? "has-hero" : ""}`}>
        <Outlet />
      </main>

      <footer className="kino-footer">
        <div className="kino-footer-inner">
          <div className="kino-footer-brand">
            <span className="kino-brand-mark">
              <BrandMarkIcon size={13} />
            </span>
            <span>Bigflix</span>
          </div>
          <nav className="kino-footer-links" aria-label="Footer">
            <Link to="/">Discover</Link>
            <Link to="/movies">Movies</Link>
            <Link to="/series">TV Series</Link>
            <Link to="/downloads">Downloads</Link>
            <Link to="/settings">Settings</Link>
          </nav>
          <p className="kino-footer-note">
            Metadata and images from{" "}
            <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer">
              TMDB
            </a>
            . This product uses the TMDB API but is not endorsed or certified by TMDB.
          </p>
        </div>
      </footer>

      <nav className="kino-dock" aria-label="Mobile navigation">
        <Link to="/" aria-current={isDiscover ? "page" : undefined}>
          <CompassIcon size={20} />
          <span>Discover</span>
        </Link>
        <Link to="/movies" aria-current={isMovies ? "page" : undefined}>
          <FilmIcon size={20} />
          <span>Movies</span>
        </Link>
        <Link to="/series" aria-current={isSeries ? "page" : undefined}>
          <TvIcon size={20} />
          <span>Series</span>
        </Link>
        <Link to="/downloads" aria-current={isDownloads ? "page" : undefined}>
          <DownloadIcon size={20} />
          <span>Downloads</span>
        </Link>
      </nav>
    </>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: NotFoundView,
});
