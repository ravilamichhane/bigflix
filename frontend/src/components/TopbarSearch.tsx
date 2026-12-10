import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouterState } from "@tanstack/react-router";
import { navigateTo } from "../router";
import { CloseIcon, SearchIcon } from "./Icons";

interface TopbarSearchProps {
  className?: string;
  autoFocus?: boolean;
  onDone?: () => void;
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function TopbarSearch({ className = "", autoFocus = false, onDone }: TopbarSearchProps) {
  const { pathname, searchStr } = useRouterState({
    select: (s) => ({ pathname: s.location.pathname, searchStr: s.location.searchStr }),
  });
  const currentQuery = pathname === "/" ? new URLSearchParams(searchStr).get("q") || "" : "";
  const [value, setValue] = useState(currentQuery);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(currentQuery);
  }, [currentQuery]);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      const input = inputRef.current;
      if (!input || input.offsetParent === null) return;
      e.preventDefault();
      input.focus();
      input.select();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    const q = value.trim();
    navigateTo(q ? `/?q=${encodeURIComponent(q)}` : "/");
    inputRef.current?.blur();
    onDone?.();
  }

  return (
    <form className={`kino-search ${className}`.trim()} role="search" onSubmit={submit}>
      <SearchIcon size={16} className="kino-search-icon" />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.currentTarget.blur();
            onDone?.();
          }
        }}
        placeholder="Search titles or IMDb ID"
        aria-label="Search movies and TV series"
        maxLength={200}
        enterKeyHint="search"
      />
      {value ? (
        <button
          type="button"
          className="kino-search-clear"
          aria-label="Clear search"
          onClick={() => {
            setValue("");
            inputRef.current?.focus();
          }}
        >
          <CloseIcon size={12} />
        </button>
      ) : (
        <kbd className="kino-search-kbd" aria-hidden="true">
          /
        </kbd>
      )}
    </form>
  );
}
