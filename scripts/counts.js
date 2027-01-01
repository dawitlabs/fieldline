import pg from "pg";

/**
 * Prints the anonymous daily counts, or with --errors the most frequent client errors, from the
 * database at DATABASE_URL_UNPOOLED (else DATABASE_URL). Read-only.
 *   pnpm counts              last 14 days
 *   pnpm counts --days 30
 *   pnpm counts --errors     top client errors of the last 7 days
 */
const EVENTS = ["page_view", "editor_open", "signup", "share_created"];

const args = process.argv.slice(2);
const daysArg = args.indexOf("--days");
const days = daysArg >= 0 ? Number(args[daysArg + 1]) : args.includes("--errors") ? 7 : 14;
if (!Number.isInteger(days) || days < 1 || days > 366) {
  console.error("--days must be a whole number from 1 to 366.");
  process.exit(1);
}
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL_UNPOOLED or DATABASE_URL (for example with --env-file=.env.local).");
  process.exit(1);
}

const table = (header, rows) => {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join("  ");
  console.log([line(header), ...rows.map(line)].join("\n"));
};

const client = new pg.Client({ connectionString: url.replace(/([?&]sslmode=)(require|prefer|verify-ca)\b/, "$1verify-full") });
await client.connect();
try {
  if (args.includes("--errors")) {
    const { rows } = await client.query(
      `select sum(count)::int as total, max(day)::text as last_day, release, page, message
       from client_error where day > (now() at time zone 'utc')::date - $1::int
       group by fingerprint, release, page, message order by total desc limit 25`,
      [days],
    );
    console.log(`Client errors, last ${days} days (UTC)\n`);
    if (!rows.length) console.log("None.");
    else table(["total", "last seen", "release", "page", "message"], rows.map((r) => [r.total, r.last_day, r.release, r.page, r.message.slice(0, 100)]));
  } else {
    const { rows } = await client.query(
      `select day::text as day, event, page, count from daily_count
       where day > (now() at time zone 'utc')::date - $1::int order by day desc`,
      [days],
    );
    const byDay = new Map();
    const byPage = new Map();
    for (const r of rows) {
      const totals = byDay.get(r.day) ?? Object.fromEntries(EVENTS.map((e) => [e, 0]));
      totals[r.event] = (totals[r.event] ?? 0) + r.count;
      byDay.set(r.day, totals);
      if (r.event === "page_view") byPage.set(r.page, (byPage.get(r.page) ?? 0) + r.count);
    }
    console.log(`Daily totals, last ${days} days (UTC)\n`);
    if (!byDay.size) console.log("No counts yet.");
    else table(["day", ...EVENTS], [...byDay].map(([day, totals]) => [day, ...EVENTS.map((e) => totals[e])]));
    console.log(`\nPage views by page, last ${days} days\n`);
    if (!byPage.size) console.log("No page views yet.");
    else table(["page", "views"], [...byPage].sort((a, b) => b[1] - a[1]));
  }
} finally {
  await client.end();
}
