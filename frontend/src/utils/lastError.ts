/** The most recent crash, kept on this device so it can still be copied after the screen is gone. */
const KEY = 'last-error';

export function saveLastError(report: string) {
  try {
    localStorage.setItem(KEY, `time: ${new Date().toISOString()}\n${report}`);
  } catch {
    // only a convenience
  }
}

export function readLastError(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearLastError() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // only a convenience
  }
}
