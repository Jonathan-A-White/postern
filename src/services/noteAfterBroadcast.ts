// src/services/noteAfterBroadcast.ts — the phone's own note of a transaction or record that has
// already gone out (mw-06ggew.98). It is out whatever the phone's database says, so a refused note
// is logged and never fails the action: told as failed, he would pay or send again. Imports nothing,
// so anything may import it without a cycle through chain.ts.

/** Waits for `write`, as the next spend reads what it left, and drops only its failure. */
export async function noteAfterBroadcast(write: Promise<unknown>, what: string): Promise<void> {
  try {
    await write;
  } catch (err) {
    console.warn(`Could not keep ${what} on this phone:`, err);
  }
}
