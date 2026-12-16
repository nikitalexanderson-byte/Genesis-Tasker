import { useSyncExternalStore } from "react";

type DeviceClockSnapshot = { now: Date; timezone: string };

let deviceClockSnapshot: DeviceClockSnapshot | null = null;
let deviceClockTimeout: number | null = null;
const deviceClockSubscribers = new Set<() => void>();

function updateDeviceClockSnapshot() {
  deviceClockSnapshot = {
    now: new Date(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  };
  deviceClockSubscribers.forEach((subscriber) => subscriber());
}

function scheduleDeviceClockTick() {
  const delay = Math.max(16, 1000 - (Date.now() % 1000));
  deviceClockTimeout = window.setTimeout(() => {
    updateDeviceClockSnapshot();
    scheduleDeviceClockTick();
  }, delay);
}

function subscribeDeviceClock(subscriber: () => void) {
  deviceClockSubscribers.add(subscriber);
  if (deviceClockSubscribers.size === 1) {
    updateDeviceClockSnapshot();
    scheduleDeviceClockTick();
    window.addEventListener("focus", updateDeviceClockSnapshot);
    document.addEventListener("visibilitychange", updateDeviceClockSnapshot);
  }

  return () => {
    deviceClockSubscribers.delete(subscriber);
    if (deviceClockSubscribers.size === 0) {
      if (deviceClockTimeout !== null) window.clearTimeout(deviceClockTimeout);
      deviceClockTimeout = null;
      window.removeEventListener("focus", updateDeviceClockSnapshot);
      document.removeEventListener("visibilitychange", updateDeviceClockSnapshot);
    }
  };
}

function getDeviceClockSnapshot() {
  return deviceClockSnapshot;
}

function getServerDeviceClockSnapshot() {
  return null;
}

export function useDeviceClock() {
  return useSyncExternalStore(subscribeDeviceClock, getDeviceClockSnapshot, getServerDeviceClockSnapshot);
}
