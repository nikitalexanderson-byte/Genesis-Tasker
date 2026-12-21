import { CALENDAR_EDITION_STAR } from "./calendar-edition-star";

export function OrthodoxMark({ className = "" }: { className?: string }) {
  return <svg className={`orthodox-mark ${className}`} viewBox="0 0 100 100" width="32" height="32"
    aria-hidden="true" focusable="false">
    <path fill="currentColor" fillRule="evenodd"
      d={`${CALENDAR_EDITION_STAR} M46 23H54V32H64V38H54V46H72V53H54V64L65 69L62 75L54 71V81H46V67L33 61L36 55L46 60V53H28V46H46V38H36V32H46Z`} />
  </svg>;
}
