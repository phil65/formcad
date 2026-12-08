/**
 * Collects garbage and lets the pending finalizers run. Solids another test dropped without
 * `dispose()` are counted down by a FinalizationRegistry when they are collected; in an async
 * test that can happen while it awaits, so a leak check taking `liveSolidCount()` before
 * settling sees the count drop. Call it right before taking the baseline.
 */
export async function settleGc(): Promise<void> {
  for (let i = 0; i < 2; i++) {
    Bun.gc(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
