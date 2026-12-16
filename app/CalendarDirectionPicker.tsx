import type { CSSProperties, ReactNode } from "react";
import { CALENDAR_DIRECTION_OPTIONS, calendarOptionAt, isCalendarDirection, type CalendarDirection, type CalendarOption } from "./calendar-direction";

const symbolPaths: Record<CalendarOption, ReactNode> = {
  aurora: <><circle cx="16" cy="16" r="6" /><path d="M16 3v4m0 18v4M3 16h4m18 0h4M7 7l3 3m12 12 3 3M7 25l3-3m12-12 3-3" /></>,
  sunna: <><path d="M26 20a11 11 0 0 1-14-14 11 11 0 1 0 14 14Z" /><path d="m22 4 1.15 3.85L27 9l-3.85 1.15L22 14l-1.15-3.85L17 9l3.85-1.15Z" /></>,
  tao: <><circle cx="16" cy="16" r="12" /><path d="M16 4a6 6 0 0 0 0 12 6 6 0 0 1 0 12" /><circle cx="16" cy="10" r="1" fill="currentColor" /><circle cx="16" cy="22" r="1" fill="currentColor" /></>,
  buddhist: <><circle cx="16" cy="16" r="12" /><circle cx="16" cy="16" r="3" /><path d="M16 4v9m0 6v9M4 16h9m6 0h9M7.5 7.5l6.3 6.3m4.4 4.4 6.3 6.3m0-17-6.3 6.3m-4.4 4.4-6.3 6.3" /></>,
  catholic: <path d="M16 4v24M7 12h18" />,
  orthodox: <path d="M16 3v26M12 8h8M6 13h20M10 22l12 5" />,
};

function DirectionSymbol({ direction }: { direction: CalendarOption }) {
  return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {symbolPaths[direction]}
  </svg>;
}

type CalendarDirectionPickerProps = {
  label: string;
  descriptions: Record<CalendarDirection, string>;
  names: Record<CalendarOption, string>;
  unavailable: string;
  previous: string;
  next: string;
  step: number;
  onStepChange: (update: (step: number) => number) => void;
};

const count = CALENDAR_DIRECTION_OPTIONS.length;
const degreesPerOption = 360 / count;

export function CalendarDirectionPicker({ label, descriptions, names, unavailable, previous, next, step, onStepChange }: CalendarDirectionPickerProps) {
  const direction = calendarOptionAt(step);
  const rotateTo = (index: number) => onStepChange(current => {
    const currentIndex = CALENDAR_DIRECTION_OPTIONS.indexOf(calendarOptionAt(current));
    const forward = (index - currentIndex + count) % count;
    return current + (forward > count / 2 ? forward - count : forward);
  });

  return <fieldset className="calendar-direction-picker" data-direction={direction} data-no-translate>
    <legend>{label}</legend>
    <div className="calendar-direction-control">
      <button type="button" className="calendar-direction-arrow" aria-label={previous} onClick={() => onStepChange(current => current - 1)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
      </button>
      <div className="calendar-direction-wheel" aria-hidden="true">
        <div className="calendar-direction-rotor" style={{ "--direction-rotation": -step * degreesPerOption + "deg" } as CSSProperties}>
          {CALENDAR_DIRECTION_OPTIONS.map((option, index) => <span key={option} data-active={option === direction}
            className="calendar-direction-slot" style={{ "--direction-slot": index * degreesPerOption + "deg" } as CSSProperties}>
            <DirectionSymbol direction={option} />
          </span>)}
        </div>
        <span className="calendar-direction-emblem"><DirectionSymbol direction={direction} /></span>
      </div>
      <button type="button" className="calendar-direction-arrow" aria-label={next} onClick={() => onStepChange(current => current + 1)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
      </button>
    </div>
    <div className="calendar-direction-options">
      {CALENDAR_DIRECTION_OPTIONS.map((option, index) => <label key={option} data-available={isCalendarDirection(option)}>
        <input type="radio" name="calendar_direction" value={option} checked={direction === option}
          onChange={() => rotateTo(index)} />
        <span><DirectionSymbol direction={option} /><bdi>{names[option]}</bdi></span>
      </label>)}
    </div>
    <p id="calendar-direction-description" aria-live="polite">
      <strong className="calendar-direction-current"><bdi>{names[direction]}</bdi></strong>
      {isCalendarDirection(direction) ? descriptions[direction] : unavailable}
    </p>
  </fieldset>;
}
