import { useEffect, useId, useRef, useState } from "react";
import { geocode } from "../lib/api";
import type { Place } from "../lib/types";

interface Props {
  label: string;
  value: Place | null;
  onChange: (p: Place | null) => void;
  placeholder?: string;
  dot: "origin" | "destination";
}

/** Accessible autocomplete (WAI-ARIA combobox): debounced, cancellable,
 * keyboard navigable (↑ ↓ Enter Esc). */
export function PlaceInput({ label, value, onChange, placeholder, dot }: Props) {
  const id = useId();
  const [text, setText] = useState(value?.label ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typed = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingEnter = useRef(false); // Enter pressed before results arrived
  const [focused, setFocused] = useState(false);

  // reflect external changes (swap, shared link, presets)
  useEffect(() => {
    if (value) {
      setText(value.label);
      typed.current = false;
    } else if (!typed.current) {
      setText(""); // cleared from outside (e.g. swap into an empty slot)
    }
  }, [value]);

  useEffect(() => {
    if (!typed.current) return;
    const q = text.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await geocode(q, ctrl.signal);
        setResults(r);
        setError(null);
        if (pendingEnter.current && r.length) {
          pendingEnter.current = false;
          choose(r[0]);
          return;
        }
        // only open if the user is still in this field
        setOpen(document.activeElement === inputRef.current);
        setActive(r.length ? 0 : -1);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError("Search unavailable");
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [text]);

  const choose = (p: Place) => {
    onChange(p);
    setText(p.label);
    setOpen(false);
    typed.current = false;
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (!open || !results.length) && typed.current && text.trim().length >= 2) {
      e.preventDefault();
      pendingEnter.current = true; // pick the top result as soon as it arrives
      return;
    }
    if (!open || !results.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + results.length) % results.length);
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      choose(results[active]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const listId = `${id}-list`;
  // text typed but no place chosen, and the user has moved on
  const unresolved = !focused && !value && text.trim().length > 0 && !pendingEnter.current && !loading;
  return (
    <div className="relative">
      <label htmlFor={id} className="field-label">
        <span className={`dot dot-${dot}`} aria-hidden /> {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        className="field"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          typed.current = true;
          pendingEnter.current = false;
          setText(e.target.value);
          if (value) onChange(null);
        }}
        onKeyDown={onKey}
        onFocus={() => {
          setFocused(true);
          if (results.length && typed.current) setOpen(true);
        }}
        aria-invalid={unresolved || undefined}
        aria-describedby={unresolved ? `${id}-hint` : undefined}
        onBlur={() => {
          // keep a pending Enter: the user asked for the top result even if they
          // tab away before it arrives
          setFocused(false);
          setTimeout(() => setOpen(false), 120);
        }}
      />
      {loading && <span className="spinner absolute right-3 top-[34px]" aria-hidden />}
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
      {unresolved && !error && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-amber-300">
          Choose a place from the suggestions.
        </p>
      )}
      {open && results.length > 0 && (
        <ul id={listId} role="listbox" className="suggestions">
          {results.map((r, i) => (
            <li
              key={`${r.label}-${i}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "is-active" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(r);
              }}
              onMouseEnter={() => setActive(i)}
            >
              {r.label}
            </li>
          ))}
        </ul>
      )}
      {open && !loading && typed.current && text.trim().length >= 2 && results.length === 0 && (
        <div className="suggestions px-3 py-2 text-sm text-slate-400">No places found</div>
      )}
    </div>
  );
}
