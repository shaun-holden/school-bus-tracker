import { KeepAwake } from '@capacitor-community/keep-awake';

// Q383a: keep the driver's screen from locking while on duty (the location
// timer only runs while the driver screen is open). Native: the plugin's
// idle-timer / window flag; web: the Screen Wake Lock API, where supported.
// Never throws: a failure is one warning with no data.
export async function setKeepAwake(on: boolean): Promise<void> {
  try {
    const { isSupported } = await KeepAwake.isSupported();
    if (!isSupported) return;
    if (on) await KeepAwake.keepAwake();
    else await KeepAwake.allowSleep();
  } catch {
    console.warn("Keep awake failed");
  }
}
