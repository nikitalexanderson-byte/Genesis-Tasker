import type { ReactNode } from "react";
import { SunnaMark } from "./SunnaMark";
import { CALENDAR_DIRECTION_OPTIONS, isCalendarDirection, type CalendarDirection, type CalendarOption } from "./calendar-direction";

const symbolPaths: Record<Exclude<CalendarOption, "sunna">, ReactNode> = {
  aurora: <><circle cx="16" cy="16" r="6" /><path d="M16 3v4m0 18v4M3 16h4m18 0h4M7 7l3 3m12 12 3 3M7 25l3-3m12-12 3-3" /></>,
  tao: <><circle cx="16" cy="16" r="12" /><path d="M16 4a6 6 0 0 0 0 12 6 6 0 0 1 0 12" /><circle cx="16" cy="10" r="1" fill="currentColor" /><circle cx="16" cy="22" r="1" fill="currentColor" /></>,
  buddhist: <><circle cx="16" cy="16" r="12" /><circle cx="16" cy="16" r="3" /><path d="M16 4v9m0 6v9M4 16h9m6 0h9M7.5 7.5l6.3 6.3m4.4 4.4 6.3 6.3m0-17-6.3 6.3m-4.4 4.4-6.3 6.3" /></>,
  catholic: <path d="M16 4v24M7 12h18" />,
  orthodox: <path d="M16 3v26M12 8h8M6 13h20M10 22l12 5" />,
};

function DirectionSymbol({ direction }: { direction: CalendarOption }) {
  if (direction === "sunna") return <SunnaMark />;
  return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {symbolPaths[direction]}
  </svg>;
}

type CalendarDirectionPickerProps = {
  label: string;
  descriptions: Record<CalendarDirection, string>;
  names: Record<CalendarOption, string>;
  unavailable: string;
  direction: CalendarOption;
  onChange: (choice: CalendarOption) => void;
};

export function CalendarDirectionPicker({ label, descriptions, names, unavailable, direction, onChange }: CalendarDirectionPickerProps) {
  return <fieldset className="calendar-direction-picker" data-direction={direction} data-no-translate>
    <legend>{label}</legend>
    <div className="calendar-direction-options">
      {CALENDAR_DIRECTION_OPTIONS.map(option => <label key={option} data-available={isCalendarDirection(option)}>
        <input type="radio" name="calendar_direction" value={option} checked={direction === option}
          onFocus={event => event.currentTarget.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" })}
          onChange={() => onChange(option)} />
        <span><DirectionSymbol direction={option} /><bdi>{names[option]}</bdi></span>
      </label>)}
    </div>
    <p id="calendar-direction-description" aria-live="polite">
      {isCalendarDirection(direction) ? descriptions[direction] : unavailable}
    </p>
  </fieldset>;
}
