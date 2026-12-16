import type { CalendarDirection } from "./calendar-direction";

const names = { aurora: "Genesis.Aurora", sunna: "Genesis.Sunna" } as const;

function DirectionSymbol({ direction }: { direction: CalendarDirection }) {
  return direction === "aurora"
    ? <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <circle cx="16" cy="16" r="6" />
        <path strokeLinecap="round" d="M16 3v4m0 18v4M3 16h4m18 0h4M7 7l3 3m12 12 3 3M7 25l3-3m12-12 3-3" />
      </svg>
    : <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M26 20a11 11 0 0 1-14-14 11 11 0 1 0 14 14Z" />
        <path strokeLinejoin="round" d="m22 4 1.15 3.85L27 9l-3.85 1.15L22 14l-1.15-3.85L17 9l3.85-1.15Z" />
      </svg>;
}

type CalendarDirectionPickerProps = {
  label: string;
  descriptions: Record<CalendarDirection, string>;
  direction: CalendarDirection;
  onChange: (direction: CalendarDirection) => void;
};

export function CalendarDirectionPicker({ label, descriptions, direction, onChange }: CalendarDirectionPickerProps) {
  const option = (value: CalendarDirection) => <label>
    <input type="radio" name="calendar_direction" value={value} checked={direction === value}
      onChange={() => onChange(value)} />
    <span><DirectionSymbol direction={value} /><bdi>{names[value]}</bdi></span>
  </label>;

  return <fieldset className="calendar-direction-picker" data-direction={direction} data-no-translate>
    <legend>{label}</legend>
    <div className="calendar-direction-options">
      {option("aurora")}
      <div className="calendar-direction-wheel" aria-hidden="true">
        <div className="calendar-direction-rotor">
          <span className="calendar-direction-face"><DirectionSymbol direction="aurora" /></span>
          <span className="calendar-direction-face calendar-direction-face-sunna"><DirectionSymbol direction="sunna" /></span>
        </div>
      </div>
      {option("sunna")}
    </div>
    <p id="calendar-direction-description" aria-live="polite">
      <strong className="calendar-direction-current"><bdi>{names[direction]}</bdi></strong>
      {descriptions[direction]}
    </p>
  </fieldset>;
}
