import { signRequest, signTicket, verifyRequest } from "../realtime/src/hmac.js";
import type { Logger } from "./http.ts";

export const DEFAULT_REALTIME_URL = "https://realtime.fieldline.dawit.lol";
export const SIGNATURE_HEADER = "X-Fieldline-Signature";
const REVOKE_TIMEOUT_MS = 5_000;

export type RoomRole = "viewer" | "commenter" | "editor";
export type RoomRevoke = { userId: string } | { deleted: true } | { all: true };

/** The API's side of docs/realtime.md: room tickets, signed write-back requests and room revocation. */
export type Realtime = {
  /** null when ROOM_TICKET_SECRET is not configured, so live collaboration is off. */
  ticket: ((claims: { board: string; sub: string; name: string; role: RoomRole }) => Promise<string>) | null;
  verify: (header: string | undefined, request: { method: string; path: string; body: string }) => Promise<boolean>;
  /** Fire and forget: never delays or fails the API response; failures are only logged. */
  revoke: (boardId: string, body: RoomRevoke, requestId: string) => void;
};

export type RealtimeOptions = {
  ticketSecret?: string | undefined;
  writebackSecret?: string | undefined;
  baseUrl?: string | undefined;
  log: Logger;
  fetch?: typeof fetch;
  /** Keeps the function alive for background work after the response (Vercel's waitUntil). */
  defer?: (work: Promise<unknown>) => void;
};

const usable = (secret: string | undefined): string | null => (secret && secret.length >= 32 ? secret : null);

export function createRealtime(options: RealtimeOptions): Realtime {
  const ticketSecret = usable(options.ticketSecret);
  const writebackSecret = usable(options.writebackSecret);
  const baseUrl = new URL(options.baseUrl || DEFAULT_REALTIME_URL).origin;
  const send = options.fetch ?? fetch;
  const defer = options.defer ?? ((work: Promise<unknown>) => void work);

  async function revokeNow(boardId: string, body: RoomRevoke, requestId: string): Promise<void> {
    if (!writebackSecret) return;
    const path = `/internal/rooms/${encodeURIComponent(boardId)}/revoke`;
    const text = JSON.stringify(body);
    try {
      const signature = await signRequest(writebackSecret, { method: "POST", path, body: text });
      const res = await send(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [SIGNATURE_HEADER]: signature },
        body: text,
        signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
      });
      if (!res.ok) options.log({ event: "realtime.revoke_failed", requestId, boardId, status: res.status });
    } catch (error) {
      options.log({ event: "realtime.revoke_failed", requestId, boardId, name: error instanceof Error ? error.name : "unknown" });
    }
  }

  return {
    ticket: ticketSecret ? (claims) => signTicket(ticketSecret, claims) : null,
    async verify(header, request) {
      if (!writebackSecret || !header) return false;
      return verifyRequest(writebackSecret, header, request);
    },
    revoke(boardId, body, requestId) {
      defer(revokeNow(boardId, body, requestId));
    },
  };
}
