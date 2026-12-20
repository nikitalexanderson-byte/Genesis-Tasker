// Only signed-in editions resolve to a session mode. Orthodox has a public preview.
export const CALENDAR_DIRECTION_PATHS = {
  aurora: "/aurora",
  sunna: "/sunna",
  tasker: "/tasker",
  orthodox: "/orthodox",
  tao: "/tao",
  buddhist: "/buddhist",
  catholic: "/catholic",
} as const;

export type CalendarDirection = "aurora" | "sunna" | "tasker";
export const CALENDAR_DIRECTION_OPTIONS = ["tasker", "aurora", "sunna", "tao", "buddhist", "catholic", "orthodox"] as const;
export type CalendarOption = typeof CALENDAR_DIRECTION_OPTIONS[number];

export const CALENDAR_DIRECTION_NAMES = {
  aurora: "Genesis.Aurora",
  sunna: "Genesis.Sunna",
  tasker: "Genesis Tasker",
  tao: "Genesis.Taoism",
  buddhist: "Genesis.Bodhi",
  catholic: "Genesis.Catholic",
  orthodox: "Genesis.Othodox",
} satisfies Record<CalendarOption, string>;

export function isCalendarDirection(value: unknown): value is CalendarDirection {
  return value === "aurora" || value === "sunna" || value === "tasker";
}

export function calendarDirectionFromPath(pathname: string, base = ""): CalendarDirection | null {
  const relative = pathname.replace(/\/$/, "");
  const prefix = base.replace(/\/$/, "");
  if (relative === prefix + CALENDAR_DIRECTION_PATHS.aurora) return "aurora";
  if (relative === prefix + CALENDAR_DIRECTION_PATHS.sunna) return "sunna";
  if (relative === prefix + CALENDAR_DIRECTION_PATHS.tasker) return "tasker";
  return null;
}

export type CalendarDirectionSession = Readonly<{
  calendarDirection: CalendarDirection | null;
  sunnaAvailable: boolean;
}>;
