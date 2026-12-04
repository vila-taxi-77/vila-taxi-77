import { randomInt } from "node:crypto";

/** Exactly four decimal characters, including leading zeros. Never reuse a retained reference. */
export function createBookingReference(used: Iterable<string>, choose: (max: number) => number = randomInt): string | null {
  const taken = new Set(used);
  const available: string[] = [];
  for (let number = 0; number < 10000; number++) {
    const reference = String(number).padStart(4, "0");
    if (!taken.has(reference)) available.push(reference);
  }
  return available.length ? available[choose(available.length)] : null;
}
