import { createHash } from "node:crypto";

/**
 * Used for the consistency check.
 */
export function simpleHash<T>(obj: T): string {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}
