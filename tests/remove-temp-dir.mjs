import { rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

// Windows can briefly keep a fixture busy after its last handle closes.
// Bun's rmSync ignores maxRetries, so retry only that failure for up to 5 s.
export async function removeTempDir(dir) {
  for (let tries = 0; ; tries++) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (process.platform !== "win32" || error.code !== "EBUSY" || tries === 50) throw error;
      await sleep(100);
    }
  }
}
