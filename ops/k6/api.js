import { check } from "k6";
import http from "k6/http";
import { Counter } from "k6/metrics";

/**
 * API load test. Local only: start ops/k6/serve-test-app.ts first, then
 *   k6 run ops/k6/api.js                              (BASE_URL defaults to http://127.0.0.1:4181)
 *   k6 run -e BASE_URL=http://127.0.0.1:4182 -e SCALE=0.4 -e DURATION=30s ops/k6/api.js
 * Refuses production and any non-local host. Results and how to read them: docs/operations.md.
 */

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:4181").replace(/\/$/, "");
const ORIGIN = __ENV.ORIGIN || "https://fieldline.test";
const host = BASE_URL.replace(/^https?:\/\//, "").split(/[/:]/)[0];
if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) {
  throw new Error(`Refusing to load-test ${host}: this script only runs against a local server.`);
}

const DURATION = __ENV.DURATION || "60s";
const SCALE = Number(__ENV.SCALE || 1);
const rate = (perSecond) => Math.max(1, Math.round(perSecond * SCALE));
const signinStatus = { 401: new Counter("signin_401"), 429: new Counter("signin_429"), other: new Counter("signin_other") };

export const options = {
  scenarios: {
    health: { executor: "constant-arrival-rate", exec: "health", rate: rate(20), timeUnit: "1s", duration: DURATION, preAllocatedVUs: 10, maxVUs: 40 },
    count: { executor: "constant-arrival-rate", exec: "count", rate: rate(10), timeUnit: "1s", duration: DURATION, preAllocatedVUs: 10, maxVUs: 40 },
    shareView: { executor: "constant-arrival-rate", exec: "shareView", rate: rate(5), timeUnit: "1s", duration: DURATION, preAllocatedVUs: 5, maxVUs: 20 },
    signinFailure: { executor: "constant-arrival-rate", exec: "signinFailure", rate: rate(2), timeUnit: "1s", duration: DURATION, preAllocatedVUs: 2, maxVUs: 10 },
  },
  thresholds: {
    checks: ["rate==1"],
    "http_req_duration{scenario:health}": ["p(95)<500"],
    // Reported, not enforced: locally these measure the distance to Neon, not the app (docs/operations.md).
    "http_req_duration{scenario:count}": ["p(95)<600000"],
    "http_req_duration{scenario:shareView}": ["p(95)<600000"],
    "http_req_duration{scenario:signinFailure}": ["p(95)<600000"],
    signin_429: ["count>0"],
    signin_other: ["count==0"],
  },
};

const json = (ip) => ({ headers: { Origin: ORIGIN, "Content-Type": "application/json", "X-Forwarded-For": ip }, responseCallback: http.expectedStatuses(200, 204, 401, 404, 429) });
const spreadIp = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
const EVENTS = ["page_view", "editor_open", "signup", "share_created"];
const PAGES = ["/", "/app", "/pricing", "/features", "/templates/flowchart"];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** A fresh address per run, so a second run within the 10-minute window still sees the first 401s. */
export function setup() {
  return { signinIp: `203.0.113.${Math.floor(Math.random() * 250) + 1}` };
}

export function health() {
  const res = http.get(`${BASE_URL}/api/health`);
  check(res, { "health 200": (r) => r.status === 200 && r.json("ok") === true });
}

export function count() {
  const res = http.post(`${BASE_URL}/api/count`, JSON.stringify({ event: pick(EVENTS), page: pick(PAGES) }), json(spreadIp()));
  check(res, { "count 204": (r) => r.status === 204 });
}

export function shareView() {
  const token = Array.from({ length: 43 }, () => pick("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".split(""))).join("");
  const res = http.post(`${BASE_URL}/api/shares/view`, JSON.stringify({ token }), json(spreadIp()));
  check(res, { "unknown share 404": (r) => r.status === 404 && r.json("error.code") === "not_found" });
}

/** One IP guessing passwords: the first 20 get 401, then the per-IP limit must answer 429. */
export function signinFailure(data) {
  const res = http.post(`${BASE_URL}/api/auth/signin`, JSON.stringify({ username: `nobody_${Math.floor(Math.random() * 1e6)}`, password: "wrong password for load test" }), json(data.signinIp));
  (signinStatus[res.status] ?? signinStatus.other).add(1);
  check(res, { "signin 401 or 429": (r) => r.status === 401 || r.status === 429 });
}
