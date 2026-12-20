// These identifiers describe local state; they are never authentication credentials.
export const LOCAL_SIGN_OUT_KEY = "genesis-local-sign-out-v1";
const LOGIN_ID_KEY = "genesis-local-login-id-v1";
const CALENDAR_SESSION_KEY = "genesis-calendar-session-v1";
const PRIVATE_PREFIXES = [
  "genesis-backup-safety-v1:", "genesis-backup-held-v1:", "genesis-data-generation-v1:", "genesis-backup-history-v1:",
  "genesis-calendar-v2:", "genesis-workspace-device-key-v2:",
  "genesis-workspace-device-id-v1:", "genesis-workspace-sync-state-v1:",
  "genesis-pending-mutations-v2", "genesis-shared-offline-v1:", "genesis.shared-views.draft.", "genesis.shared-bulk.",
  "genesis.shared-push.",
  "genesis.advice-push.",
  "genesis.notification-panel.v1:",
  "genesis-shared-work-drafts-v1:",
  "genesis.habit-reminder.",
  "genesis-moon-reminders-v1:", "genesis-moon-reminders-sent-v1:",
  "genesis-stoicheion-draws-v2:", "genesis-shared-place-v1:", "genesis-affairs-area-v1:",
  "genesis-stoicheion-workspace-v1:",
  "genesis-sunna-bookmarks-v1:", "genesis-sunna-madhhab-v1:", "genesis-sunna-reader-v1:",
  "genesis-aurora-workspace-v1:",
  "genesis-hidden-invitations:", "genesis-comment-notices:", "genesis-project-import:", "genesis-today-ad:",
];
const PRIVATE_KEYS = [CALENDAR_SESSION_KEY, "genesis-shared-editor-draft-signal-v1", "genesis-last-user-v2", "genesis-calendar-v1", "genesis-habit-notification-metrics-v1", "genesis-habit-notifications-delivered-v1", "genesis-solar-place-v1"];

function decodeStoredRecord(marker: string | null): Record<string, unknown> | null {
  if (marker === null) return null;
  try {
    const value: unknown = JSON.parse(marker);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export function retainedCalendarOwner(marker: string | null): string | null {
  const owner = decodeStoredRecord(marker)?.calendarOwner;
  return typeof owner === "string" && owner.length > 0 ? owner : null;
}

export function markLocalSignOut(storage: Storage, calendarOwner?: string) {
  const loginId = storage.getItem(LOGIN_ID_KEY) || "";
  if (calendarOwner && !loginId) throw new Error("CALENDAR_SESSION_NOT_CONFIRMED");
  storage.setItem(LOCAL_SIGN_OUT_KEY, JSON.stringify({ loginId, confirmed: !calendarOwner && Boolean(loginId), calendarOwner }));
}

// Before explicit re-login, learn the old cookie ID without accepting its user.
export function prepareLocalSignIn(storage: Storage, currentLoginId: string) {
  const marker = storage.getItem(LOCAL_SIGN_OUT_KEY);
  // A direction change must keep rejecting the original session even after revocation.
  if (marker !== null && !retainedCalendarOwner(marker)) {
    storage.setItem(LOCAL_SIGN_OUT_KEY, JSON.stringify({ loginId: currentLoginId, confirmed: true }));
  }
}

export function hasLocalSignOut(storage: Storage) {
  return storage.getItem(LOCAL_SIGN_OUT_KEY) !== null;
}

export function privateDeviceAccessBlocked() {
  if (typeof window === "undefined") return false;
  try { return hasLocalSignOut(window.localStorage); } catch { return true; }
}

export function acceptAuthenticatedLogin(storage: Storage, loginId: string, userId?: string) {
  const marker = storage.getItem(LOCAL_SIGN_OUT_KEY);
  if (marker !== null) {
    const blocked = decodeStoredRecord(marker);
    if (!blocked || !loginId || loginId === blocked.loginId) return false;
    const owner = retainedCalendarOwner(marker);
    // Older builds must stay signed out while an owner-specific handoff is pending.
    if (owner ? owner !== userId || !blocked.loginId : blocked.confirmed !== true) return false;
    // Only a different server-issued login can reopen a locally signed-out device.
    storage.removeItem(LOCAL_SIGN_OUT_KEY);
  }
  if (loginId && storage.getItem(LOGIN_ID_KEY) !== loginId) storage.setItem(LOGIN_ID_KEY, loginId);
  return true;
}

/** A cached receipt controls offline presentation only. Online authority remains the server session. */
import { isCalendarDirection, type CalendarDirection } from "./calendar-direction.ts";

export function rememberCalendarSession(storage: Storage, userId: string, loginId: string, direction: CalendarDirection) {
  if (loginId && storage.getItem(LOGIN_ID_KEY) === loginId && !hasLocalSignOut(storage)) {
    storage.setItem(CALENDAR_SESSION_KEY, JSON.stringify({ userId, loginId, direction }));
  }
}

export function offlineCalendarSession(storage: Storage, userId: string): CalendarDirection | null {
  if (hasLocalSignOut(storage)) return null;
  const receipt = decodeStoredRecord(storage.getItem(CALENDAR_SESSION_KEY));
  if (!receipt || !receipt.loginId || receipt.loginId !== storage.getItem(LOGIN_ID_KEY) || receipt.userId !== userId) return null;
  return isCalendarDirection(receipt.direction) ? receipt.direction : null;
}

export function clearPrivateDeviceStorage(storage: Storage) {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (key && (PRIVATE_KEYS.includes(key) || PRIVATE_PREFIXES.some((prefix) => key.startsWith(prefix)))) {
      storage.removeItem(key);
    }
  }
  storage.removeItem(LOGIN_ID_KEY);
}
