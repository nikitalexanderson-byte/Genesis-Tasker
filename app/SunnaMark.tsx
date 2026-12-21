import { CALENDAR_EDITION_STAR } from "./calendar-edition-star";

export function SunnaMark({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
    <path fill="currentColor" fillRule="evenodd" d={`${CALENDAR_EDITION_STAR} M52 22A28 28 0 1 0 73 66A24 24 0 0 1 52 22Z M63 31 66 40 76 40 68 46 71 55 63 50 55 55 58 46 50 40 60 40Z`} />
  </svg>;
}
