import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadTemplateFromDisk(cwd = process.cwd()): string {
  return readFileSync(resolve(cwd, "emails/churn.txt"), "utf8");
}
