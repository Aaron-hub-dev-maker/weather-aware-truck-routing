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
  const [nonce, setNonce] = useState(0); // re-runs a search for the same text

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
        if ((e as Error).name !== "AbortError") {
          setError("Place search is unavailable right now. Try again in a moment.");
          setResults([]); // never offer suggestions for an older query
          setOpen(false);
          pendingEnter.current = false;
        }
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [text, nonce]);

  const choose = (p: Place) => {
    onChange(p);
    setText(p.label);
    setOpen(false);
    typed.current = false;
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!open && results.length && typed.current) {
      // the list was closed (Esc, or focus came back): these reopen or pick
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        choose(results[active >= 0 ? active : 0]);
        return;
      }
    }
    if (e.key === "Enter" && !results.length && typed.current && text.trim().length >= 2) {
      e.preventDefault();
      pendingEnter.current = true; // pick the top result as soon as it arrives
      if (!loading) setNonce((n) => n + 1); // nothing in flight for this text: search again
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
  const unresolved = !focused && !value && text.trim().length > 0 && !loading;
  return (
    <div className={`place place-${dot}`}>
      <label htmlFor={id} className="label">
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
          setResults([]); // the old suggestions belong to the old text
          setOpen(false);
          setError(null);
          if (value) onChange(null);
        }}
        onKeyDown={onKey}
        onFocus={() => {
          setFocused(true);
          if (results.length && typed.current) setOpen(true);
          // phones: lift the field to the top so its suggestions aren't under
          // the on-screen keyboard
          if (window.matchMedia?.("(hover: none) and (max-width: 900px)").matches)
            window.setTimeout(() => inputRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 50);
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
      {loading && <span className="spinner" aria-hidden />}
      {error && <p className="field-msg is-error">{error}</p>}
      {unresolved && !error && (
        <p id={`${id}-hint`} className="field-msg">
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
        <div className="suggestions suggestions-empty">No places found</div>
      )}
    </div>
  );
}
