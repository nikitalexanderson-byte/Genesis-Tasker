import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ExperimentalIcon } from "./ExperimentalIcon";
import { SunnaMark } from "./SunnaMark";
import { OrthodoxMark } from "./OrthodoxMark";
import { CALENDAR_DIRECTION_OPTIONS, isCalendarDirection, type CalendarDirection, type CalendarOption } from "./calendar-direction";
import motionCopy from "./calendar-direction-motion-copy.json";
import type { Language } from "./i18n";

const reducedMotion = "(prefers-reduced-motion: reduce)";
const motionAllowed = () => !window.matchMedia(reducedMotion).matches;
const initialMotion = () => false;
function observeMotion(listener: () => void) {
  const media = window.matchMedia(reducedMotion);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

const symbolPaths: Record<Exclude<CalendarOption, "sunna" | "orthodox">, ReactNode> = {
  aurora: <><circle cx="16" cy="16" r="6" /><path d="M16 3v4m0 18v4M3 16h4m18 0h4M7 7l3 3m12 12 3 3M7 25l3-3m12-12 3-3" /></>,
  tasker: <><rect x="5" y="7" width="22" height="21" rx="3" /><path d="M10 4v6m12-6v6M5 14h22m-16 5h1m4 0h1m4 0h1m-11 4h1m4 0h1m4 0h1" /></>,
  tao: <><circle cx="16" cy="16" r="12" /><path d="M16 4a6 6 0 0 0 0 12 6 6 0 0 1 0 12" /><circle cx="16" cy="10" r="1" fill="currentColor" /><circle cx="16" cy="22" r="1" fill="currentColor" /></>,
  buddhist: <><circle cx="16" cy="16" r="12" /><circle cx="16" cy="16" r="3" /><path d="M16 4v9m0 6v9M4 16h9m6 0h9M7.5 7.5l6.3 6.3m4.4 4.4 6.3 6.3m0-17-6.3 6.3m-4.4 4.4-6.3 6.3" /></>,
  catholic: <path d="M16 4v24M7 12h18" />,
};

function DirectionSymbol({ direction }: { direction: CalendarOption }) {
  if (direction === "sunna") return <SunnaMark />;
  if (direction === "orthodox") return <OrthodoxMark />;
  return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {symbolPaths[direction]}
  </svg>;
}

type CalendarDirectionPickerProps = {
  language: Language;
  label: string;
  descriptions: Record<CalendarDirection, string>;
  names: Record<CalendarOption, string>;
  unavailable: string;
  workspaceLink?: { href: string; label: string };
  direction: CalendarOption;
  onChange: (choice: CalendarOption) => void;
};

export function CalendarDirectionPicker({ language, label, descriptions, names, unavailable, workspaceLink, direction, onChange }: CalendarDirectionPickerProps) {
  const id = useId();
  const strip = useRef<HTMLDivElement>(null);
  const original = useRef<HTMLDivElement>(null);
  const motion = useSyncExternalStore(observeMotion, motionAllowed, initialMotion);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const playing = motion && !paused && !hovered && !focused;
  const motionLabel = motionCopy[language][paused ? 1 : 0];

  useEffect(() => {
    const viewport = strip.current;
    const cycle = original.current;
    if (!playing || !viewport || !cycle) return;
    const directionSign = getComputedStyle(viewport).direction === "rtl" ? -1 : 1;
    let width = cycle.getBoundingClientRect().width;
    let position = Math.abs(viewport.scrollLeft);
    let frame = 0;
    let last = 0;
    const observer = new ResizeObserver(() => { width = cycle.getBoundingClientRect().width; });
    observer.observe(cycle);
    const advance = (time: number) => {
      if (last && width > 0) {
        position = (position + Math.min(time - last, 48) * 0.028) % width;
        viewport.scrollLeft = position * directionSign;
      }
      last = time;
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [language, playing]);

  const renderChoices = (copy: boolean) => CALENDAR_DIRECTION_OPTIONS.map(option => {
    const radioId = `${id}-${option}`;
    return <label key={option} htmlFor={radioId} data-available={isCalendarDirection(option)} data-selected={direction === option}>
      {!copy ? <input id={radioId} type="radio" name="calendar_direction" value={option} aria-label={names[option]} checked={direction === option}
        onFocus={event => event.currentTarget.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" })}
        onChange={() => { setPaused(true); onChange(option); }} /> : null}
      <span><DirectionSymbol direction={option} /><bdi>{names[option]}</bdi></span>
    </label>;
  });

  return <fieldset className="calendar-direction-picker" data-direction={direction} data-motion-available={motion || undefined}
    data-direction-playing={playing} data-no-translate>
    <legend className="sr-only">{label}</legend>
    <div className="calendar-direction-bar">
      <div className="calendar-direction-options" ref={strip}
        onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
        onPointerDown={event => { if (event.pointerType === "touch") setPaused(true); }}
        onWheel={() => setPaused(true)}>
        <div className="calendar-direction-cycle" ref={original}>{renderChoices(false)}</div>
        <div className="calendar-direction-cycle calendar-direction-copy" aria-hidden="true">{renderChoices(true)}</div>
        <div className="calendar-direction-cycle calendar-direction-copy" aria-hidden="true">{renderChoices(true)}</div>
      </div>
      {motion ? <button className="calendar-direction-motion" type="button" aria-label={motionLabel}
        title={motionLabel} onClick={() => setPaused(value => !value)}>
        <ExperimentalIcon name={paused ? "play" : "pause"} />
      </button> : null}
    </div>
    <p id="calendar-direction-description" aria-live="polite">
      {workspaceLink ? <a href={workspaceLink.href}>{workspaceLink.label}</a> : isCalendarDirection(direction) ? descriptions[direction] : unavailable}
    </p>
  </fieldset>;
}
