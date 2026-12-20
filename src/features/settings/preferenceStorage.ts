import { persistDeviceState, type DevicePreferencePatch } from "../setup/deviceState";

/** Durable preferences enter the shared device-state queue before touching local storage. */
export async function persistPreference(key: DevicePreferencePatch["key"], value: string | null, durable: boolean): Promise<void> {
  if (durable) return persistDeviceState({ key, value });
  if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
}
