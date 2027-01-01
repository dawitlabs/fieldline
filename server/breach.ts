import { createHash } from "node:crypto";

export type BreachResult = "breached" | "clean" | "unavailable";
export type BreachCheck = (password: string) => Promise<BreachResult>;

/** Have I Been Pwned range API: only the first five hex characters of the SHA-1 leave the server. */
export function hibpCheck(fetchImpl: typeof fetch = fetch): BreachCheck {
  return async (password) => {
    const digest = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);
    try {
      const response = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
        headers: { "Add-Padding": "true", "User-Agent": "Fieldline password check" },
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) return "unavailable";
      const body = await response.text();
      for (const line of body.split(/\r?\n/)) {
        const [hashSuffix, count] = line.trim().split(":");
        if (hashSuffix === suffix && Number(count) > 0) return "breached";
      }
      return "clean";
    } catch {
      return "unavailable";
    }
  };
}
