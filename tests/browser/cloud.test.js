import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addUser, createApiState, stubApi, unexpectedErrors } from "./api-stub.js";
import { addCloudBoard, createCloudState, editElsewhere, roomMessages, stubCloud } from "./cloud-stub.js";
import { APP, evidencePath, launch } from "./harness.js";

let server;
before(async () => {
  server = await (await import("./harness.js")).startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);
const REALTIME = /^wss:\/\/realtime\.fieldline\.dawit\.lol\//;

function doc(n, title = "Cloud board") {
  return { meta: { title, background: "#ffffff" }, elements: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, type: "rect", x: i * 160, y: 0, w: 120, h: 80, text: `Box ${i}` })), assets: [] };
}

async function until(fn, message, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out: ${message}`);
}

/** A signed-in browser with the account and cloud stubs, and a realtime socket that is refused at once. */
async function signedIn({ user = "ada", socket = "refuse", viewport } = {}) {
  const run = await launch(viewport ? { viewport, hasTouch: true } : {});
  const api = createApiState();
  for (const name of ["ada", "bo", "cy"]) addUser(api, name, "correct horse battery staple");
  const me = await stubApi(run.context, api, { signedInAs: user });
  const cloud = createCloudState();
  await stubCloud(run.context, cloud, me);
  const sockets = [];
  if (socket === "refuse") {
    await run.context.routeWebSocket(REALTIME, (ws) => {
      sockets.push(ws);
      ws.close({ code: 1011, reason: "unreachable" });
    });
  }
  // Firefox also runs init scripts on about:blank, where localStorage throws.
  await run.context.addInitScript((name) => location.protocol.startsWith("http") && localStorage.setItem("fieldline:prefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("fieldline:prefs") ?? "{}"), account: name, seenWelcome: true })), user);
  return { ...run, api, cloud, me, sockets };
}

async function openCloud(page, id) {
  const url = `${APP}?debug#/c/${id}`;
  if (page.url() === url) await page.reload();
  else await page.goto(url);
  await page.waitForFunction(() => window.fieldline?.board?.cloud && window.fieldline.editor, null, { timeout: 10_000 });
}

const puts = (cloud, id) => cloud.calls.filter((c) => c.method === "PUT" && c.path === `boards/${id}`);

describe("cloud boards", () => {
  it("Cloud tab: lists boards with roles, shows invitations and the unread badge, accepts one; signed out there is no tab", { timeout: 60_000 }, async () => {
    const { browser, page, cloud, api, errors } = await signedIn();
    try {
      const mine = addCloudBoard(cloud, { owner: "ada", title: "Payments", document: doc(2) });
      const theirs = addCloudBoard(cloud, { owner: "bo", title: "Roadmap", document: doc(3) });
      cloud.invitations.push({ id: "00000000-0000-4000-8000-000000000900", boardId: theirs.id, boardTitle: "Roadmap", invitee: "ada", role: "commenter", invitedBy: "bo", createdAt: new Date().toISOString(), state: "pending" });
      cloud.notifications.push({ id: "00000000-0000-4000-8000-000000000901", user: "ada", kind: "invitation", payload: { invitationId: "00000000-0000-4000-8000-000000000900", boardId: theirs.id, boardTitle: "Roadmap", role: "commenter", from: "bo" }, createdAt: new Date().toISOString(), readAt: null });
      await page.goto(`${APP}?debug#/library`);
      await page.locator(".cloud-badge", { hasText: "1" }).waitFor();
      assert.match(await page.locator('.library-tools a[href="#/account"]').getAttribute("aria-label"), /1 unread/);
      const localBefore = await ed(page, async () => (await window.fieldline.repo.listBoards()).length);
      await page.locator('.tabs [data-tab="cloud"]').click();
      await page.locator(".cloud-card", { hasText: "Payments" }).waitFor();
      assert.match(await page.locator(".cloud-card", { hasText: "Payments" }).textContent(), /Owner/);
      await page.locator(".cloud-invite-box", { hasText: "Roadmap" }).waitFor();
      await page.screenshot({ path: evidencePath("cloud-tab.png") });
      await page.locator(".cloud-invite-box button", { hasText: "Accept" }).click();
      await page.locator(".cloud-card", { hasText: "Roadmap" }).waitFor();
      assert.match(await page.locator(".cloud-card", { hasText: "Roadmap" }).textContent(), /Commenter · bo's/);
      assert.equal(cloud.boards.get(theirs.id).members.ada, "commenter");
      assert.equal(await page.locator(".cloud-card").count(), 2);
      assert.equal(await page.locator(`.cloud-card a[href="#/c/${mine.id}"]`).count(), 1);
      assert.equal(await ed(page, async () => (await window.fieldline.repo.listBoards()).length), localBefore, "local boards are not touched");
      assert.deepEqual(unexpectedErrors(errors), []);

      const anon = await browser.newContext();
      const anonPage = await anon.newPage();
      const anonRequests = [];
      anonPage.on("request", (r) => anonRequests.push(r.url()));
      await anonPage.goto(`${APP}#/library`);
      await anonPage.locator(".library-view").waitFor();
      assert.equal(await anonPage.locator('.tabs [data-tab="cloud"]').count(), 0);
      assert.equal(anonRequests.filter((u) => u.includes("/api/")).length, 0, "signed out, nothing is requested");
      assert.ok(api.users.size > 0);
    } finally {
      await browser.close();
    }
  });

  it("Save to cloud uploads one local board on request and leaves the local copy untouched", { timeout: 60_000 }, async () => {
    const { browser, page, cloud, errors } = await signedIn();
    try {
      await page.goto(`${APP}?debug#/new/architecture`);
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved" && window.fieldline.editor.store.elements.size > 0, null, { timeout: 10_000 });
      await page.waitForTimeout(500);
      assert.equal(cloud.calls.filter((c) => c.method !== "GET").length, 0, "nothing is uploaded until asked");
      const local = await ed(page, async () => {
        const id = window.fieldline.board.id;
        const loaded = await window.fieldline.repo.loadBoard(id);
        return { id, json: JSON.stringify(loaded.doc.elements), saveSeq: loaded.doc.saveSeq };
      });
      await page.locator('.docbar button[aria-label="Board menu"]').click();
      await page.locator('.menu [role="menuitem"]', { hasText: "Save to cloud" }).click();
      await page.locator(".toast", { hasText: "Saved \"Web service architecture\" to the cloud" }).waitFor();
      const post = cloud.calls.find((c) => c.method === "POST" && c.path === "boards");
      assert.equal(post.body.title, "Web service architecture");
      assert.equal(post.body.document.elements.length, 19);
      assert.equal(cloud.boards.size, 1);
      const after = await ed(page, async (id) => {
        const loaded = await window.fieldline.repo.loadBoard(id);
        return { json: JSON.stringify(loaded.doc.elements), saveSeq: loaded.doc.saveSeq };
      }, local.id);
      assert.deepEqual(after, { json: local.json, saveSeq: local.saveSeq });
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("a board over the server's 4 MB limit is never uploaded: Save to cloud and cloud saves say why", { timeout: 90_000 }, async () => {
    const { browser, page, cloud, errors } = await signedIn();
    const fill = () =>
      ed(page, async () => {
        const { createElement } = await import("./src/engine/state/operations.js");
        const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        let seed = 11;
        const rand = () => (seed = (seed * 48271) % 2147483647) % letters.length;
        window.fieldline.editor.transaction("Fill", (tx, env) => {
          for (let i = 0; i < 100; i++) {
            let text = "";
            for (let j = 0; j < 45_000; j++) text += letters[rand()];
            createElement(tx, env, "text", { x: (i % 10) * 400, y: Math.floor(i / 10) * 300, w: 380, h: 280, text });
          }
        });
      });
    try {
      await page.goto(`${APP}?debug#/new`);
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 10_000 });
      await fill();
      await page.locator('.docbar button[aria-label="Board menu"]').click();
      await page.locator('.menu [role="menuitem"]', { hasText: "Save to cloud" }).click();
      const toast = page.locator(".toast", { hasText: "more than the 4 MB a cloud board can hold" });
      await toast.waitFor({ timeout: 20_000 });
      assert.match(await toast.textContent(), /This board is \d+\.\d MB, more than the 4 MB a cloud board can hold\. Remove some elements or images, then try again\./);
      assert.equal(cloud.calls.some((c) => c.method === "POST" && c.path === "boards"), false, "nothing was uploaded");

      const board = addCloudBoard(cloud, { owner: "ada", title: "Orders", document: doc(2, "Orders") });
      await openCloud(page, board.id);
      await page.locator('.cloud-live[data-state="off"]').waitFor();
      await fill();
      await until(() => ed(page, () => window.fieldline.saveQueue.state === "error"), "the save failing before upload", 20_000);
      assert.match(await ed(page, () => window.fieldline.saveQueue.error.message), /more than the 4 MB a cloud board can hold/);
      assert.equal(puts(cloud, board.id).length, 0, "the oversized board was not sent");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("saves with baseVersion; a stale version shows the conflict banner; Load theirs and Save mine as a copy both resolve it", { timeout: 90_000 }, async () => {
    const { browser, page, cloud, errors } = await signedIn();
    try {
      const board = addCloudBoard(cloud, { owner: "ada", title: "Orders", document: doc(2, "Orders") });
      await openCloud(page, board.id);
      await page.locator('.cloud-live[data-state="off"]').waitFor();
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 2);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await until(() => puts(cloud, board.id).length === 1, "first save");
      assert.equal(puts(cloud, board.id)[0].body.baseVersion, 1);
      assert.equal(puts(cloud, board.id)[0].body.document.elements.length, 3);
      assert.equal(board.version, 2);

      editElsewhere(cloud, board.id, doc(5, "Orders"));
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      const banner = page.locator(".banner", { hasText: "Someone else saved this cloud board" });
      await banner.waitFor();
      assert.equal(puts(cloud, board.id).at(-1).body.baseVersion, 2);
      await page.screenshot({ path: evidencePath("cloud-conflict.png") });
      await banner.locator("button", { hasText: "Load theirs" }).click();
      await page.locator(".toast", { hasText: "Loaded the latest version" }).waitFor();
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 5);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await until(() => board.version === 4, "save after loading theirs");
      assert.equal(puts(cloud, board.id).at(-1).body.baseVersion, 3);

      editElsewhere(cloud, board.id, doc(1, "Orders"));
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await banner.waitFor();
      const mineCount = await ed(page, () => window.fieldline.editor.store.elements.size);
      await banner.locator("button", { hasText: "Save mine as a copy" }).click();
      await page.waitForFunction((id) => location.hash.startsWith("#/c/") && !location.hash.includes(id), board.id);
      const copy = [...cloud.boards.values()].find((b) => b.id !== board.id);
      assert.equal(copy.title, "Orders (my copy)");
      assert.equal(copy.document.elements.length, mineCount);
      assert.equal(board.document.elements.length, 1, "their version stays on the original");
      await page.waitForFunction(() => window.fieldline?.board?.cloud && window.fieldline.editor?.store.elements.size > 0);
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("a viewer gets a read-only board without a comment box; a commenter comments on a shape, edits, resolves and deletes", { timeout: 90_000 }, async () => {
    const { browser, page, cloud, errors } = await signedIn();
    try {
      const board = addCloudBoard(cloud, { owner: "bo", title: "Shared plan", document: doc(2), members: { ada: "viewer" } });
      await openCloud(page, board.id);
      await page.locator(".banner", { hasText: "You can view this board" }).waitFor();
      assert.equal(await ed(page, () => window.fieldline.editor.readOnly), true);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 2, "viewers cannot edit");
      await page.locator('.cloud-bar button[aria-label="Comments"]').click();
      await page.locator(".cloud-comments", { hasText: "Viewers can read comments" }).waitFor();
      assert.equal(await page.locator(".cloud-comments textarea").count(), 0);
      await page.waitForTimeout(2000);
      assert.equal(puts(cloud, board.id).length, 0, "a viewer never saves");

      board.members.ada = "commenter";
      await openCloud(page, board.id);
      await page.locator(".banner", { hasText: "You can comment on this board" }).waitFor();
      await ed(page, () => window.fieldline.editor.setSelection(["r1"]));
      await page.locator('.cloud-bar button[aria-label="Comments"]').click();
      await page.locator(".cloud-composer", { hasText: "On Box 1" }).waitFor();
      await page.locator(".cloud-comments textarea").fill("Should this call be async?");
      await page.locator(".cloud-comments button", { hasText: "Comment" }).click();
      await page.locator(".cloud-comment", { hasText: "Should this call be async?" }).waitFor();
      const post = cloud.calls.find((c) => c.method === "POST" && c.path.endsWith("/comments"));
      assert.deepEqual(post.body, { body: "Should this call be async?", elementId: "r1" });
      assert.match(await page.locator(".cloud-comment").first().textContent(), /on Box 1/);
      assert.equal(await ed(page, () => window.fieldline.board.cloud.comments.filter((c) => c.elementId === "r1" && !c.resolvedAt).length), 1, "the marker layer has a comment to draw");
      assert.equal(await ed(page, () => window.fieldline.editor.overlayLayers.size), 2, "presence and comment markers both draw through editor.overlayLayers");
      await page.screenshot({ path: evidencePath("cloud-comments.png") });

      await page.locator(".cloud-comment button", { hasText: "Edit" }).click();
      await page.locator('.cloud-comment textarea[aria-label="Edit comment"]').fill("Should this call be a queue?");
      await page.locator(".cloud-comment button", { hasText: "Save" }).click();
      await page.locator(".cloud-comment", { hasText: "edited" }).waitFor();
      await page.locator(".cloud-comment button", { hasText: "Resolve" }).click();
      await page.locator(".cloud-comment-status", { hasText: "No open comments yet." }).waitFor();
      await page.locator('.cloud-comment-tabs [data-tab="resolved"]').click();
      await page.locator(".cloud-comment button", { hasText: "Delete" }).click();
      await page.locator("dialog button", { hasText: "Delete" }).last().click();
      await page.locator(".cloud-comment-status", { hasText: "No resolved comments." }).waitFor();
      assert.deepEqual(cloud.calls.filter((c) => c.path.startsWith("comments/")).map((c) => [c.method, c.body]), [
        ["PATCH", { body: "Should this call be a queue?" }],
        ["PATCH", { resolved: true }],
        ["DELETE", null],
      ]);
      assert.equal(puts(cloud, board.id).length, 0, "a commenter never saves the document");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("members dialog: invite by username without revealing whether it exists, change a role, remove a member; reachable from the share dialog", { timeout: 60_000 }, async () => {
    const { browser, page, cloud, errors } = await signedIn();
    try {
      const board = addCloudBoard(cloud, { owner: "ada", title: "Team", document: doc(1), members: { bo: "editor" } });
      await openCloud(page, board.id);
      await page.locator('.actionbar button[aria-label="Share"]').click();
      await page.locator(".share-dialog button", { hasText: "Manage members" }).click();
      const dialog = page.locator(".members-dialog[open]");
      await dialog.locator("li", { hasText: "bo" }).waitFor();
      await dialog.locator('input[aria-label="Username to invite"]').fill("zed");
      await dialog.locator('select[aria-label="Role for the invited person"]').selectOption("viewer");
      await dialog.locator("button", { hasText: "Invite" }).click();
      await dialog.locator('[role="status"]', { hasText: 'If "zed" is a Fieldline username' }).waitFor();
      assert.equal(await dialog.locator("li", { hasText: "zed" }).count(), 0, "an invitation is not listed until it is accepted");
      await page.screenshot({ path: evidencePath("cloud-members.png") });
      await dialog.locator('select[aria-label="Role for bo"]').selectOption("commenter");
      await page.locator(".toast", { hasText: "bo is now commenter" }).waitFor();
      await dialog.locator("li", { hasText: "bo" }).locator("button", { hasText: "Remove" }).click();
      await page.locator("dialog[open] button", { hasText: "Remove" }).last().click();
      await page.locator(".toast", { hasText: "bo was removed" }).waitFor();
      const writes = cloud.calls.filter((c) => c.method !== "GET" && c.path.startsWith(`boards/${board.id}/`) && !c.path.endsWith("/ticket")).map((c) => [c.method, c.path.slice(board.id.length + 7), c.body]);
      assert.deepEqual(writes, [
        ["POST", "/invitations", { username: "zed", role: "viewer" }],
        ["PATCH", "/members/u_bo", { role: "commenter" }],
        ["DELETE", "/members/u_bo", null],
      ]);
      assert.deepEqual(board.members, {});
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("cloud history: previews a version read-only and restores it as a new, undoable version", { timeout: 60_000 }, async () => {
    const { browser, page, cloud, errors } = await signedIn();
    try {
      const board = addCloudBoard(cloud, { owner: "ada", title: "History", document: doc(1, "History") });
      editElsewhere(cloud, board.id, doc(2, "History"), "ada");
      editElsewhere(cloud, board.id, doc(3, "History"), "bo");
      await openCloud(page, board.id);
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 3);
      await page.locator('.docbar button[aria-label="Board menu"]').click();
      const items = await page.locator('.menu [role="menuitem"]').allTextContents();
      assert.ok(items.some((t) => t.includes("Cloud version history")), "cloud history is in the board menu");
      assert.ok(!items.some((t) => /^Version history|Save checkpoint/.test(t.trim())), `local history is hidden on cloud boards: ${items.join(", ")}`);
      await page.keyboard.press("Escape");
      assert.deepEqual(
        await ed(page, () => ["app.history", "app.checkpoint"].map((id) => window.fieldline.editor.commands.availability(window.fieldline.editor, id))),
        ["Cloud boards keep their own version history", "Cloud boards keep their own version history"],
      );
      await page.locator('.cloud-bar button[aria-label="Cloud version history"]').click();
      const dialog = page.locator(".cloud-history[open]");
      await dialog.locator(".cloud-version").nth(2).waitFor();
      assert.match(await dialog.locator(".cloud-version").first().textContent(), /Version 3 \(current\).*bo/);
      await dialog.locator('.cloud-version[data-version="1"]').click();
      await dialog.locator("p", { hasText: "Version 1, saved" }).waitFor();
      assert.equal(await dialog.locator(".cloud-preview canvas").count() > 0, true);
      await page.screenshot({ path: evidencePath("cloud-history.png") });
      await dialog.locator("button", { hasText: "Restore this version" }).click();
      await page.locator(".toast", { hasText: "Restored version 1" }).waitFor();
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 1);
      await until(() => puts(cloud, board.id).length === 1, "restore saves");
      assert.deepEqual([puts(cloud, board.id)[0].body.baseVersion, puts(cloud, board.id)[0].body.document.elements.length], [3, 1]);
      assert.equal(board.version, 4, "restored as a new version");
      await until(async () => (await page.locator(".save-state").textContent()) === "Saved to the cloud", "save indicator names the cloud");
      await ed(page, () => window.fieldline.editor.dispatch("edit.undo"));
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 3, "undo brings back what was there");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  for (const width of [375, 390, 430]) {
    it(`phone ${width}px: the cloud bar, comments sheet and members dialog fit the screen`, { timeout: 60_000 }, async () => {
      const { browser, page, cloud, errors } = await signedIn({ viewport: { width, height: 800 } });
      try {
        const board = addCloudBoard(cloud, { owner: "ada", title: "Phone", document: doc(2) });
        await openCloud(page, board.id);
        await page.locator('.cloud-live[data-state="off"]').waitFor();
        const boxes = await ed(page, () => {
          const r = (s) => document.querySelector(s)?.getBoundingClientRect().toJSON() ?? null;
          return { bar: r(".cloud-bar"), actions: r(".actionbar"), tray: r(".tray"), width: innerWidth, scroll: document.documentElement.scrollWidth };
        });
        assert.ok(boxes.bar.left >= 0 && boxes.bar.right <= boxes.width, `cloud bar inside the screen: ${JSON.stringify(boxes.bar)}`);
        for (const other of [boxes.actions, boxes.tray].filter(Boolean)) {
          const overlap = !(boxes.bar.bottom <= other.top || boxes.bar.top >= other.bottom || boxes.bar.right <= other.left || boxes.bar.left >= other.right);
          assert.equal(overlap, false, `cloud bar overlaps ${JSON.stringify(other)}`);
        }
        assert.ok(boxes.scroll <= boxes.width);
        await page.locator('.cloud-bar button[aria-label="Comments"]').click();
        const sheet = await page.locator(".cloud-comments").boundingBox();
        assert.ok(sheet.x >= 0 && sheet.x + sheet.width <= width && sheet.y + sheet.height <= 800, JSON.stringify(sheet));
        assert.ok(await page.locator('.cloud-comments button[type="submit"]').isVisible(), "the Comment button is reachable");
        await page.screenshot({ path: evidencePath(`cloud-phone-${width}.png`) });
        await page.locator('.cloud-comments button[aria-label="Close comments"]').click();
        await page.locator('.cloud-bar button[aria-label="Members"]').click();
        const dialog = await page.locator(".members-dialog[open]").boundingBox();
        assert.ok(dialog.x >= 0 && dialog.x + dialog.width <= width, JSON.stringify(dialog));
        assert.deepEqual(unexpectedErrors(errors), []);
      } finally {
        await browser.close();
      }
    });
  }

  it("live session: a room that answers takes over saving and shows presence; losing it shows reconnecting; no realtime service stops trying", { timeout: 90_000 }, async () => {
    const { browser, page, cloud, context, errors } = await signedIn({ socket: "room" });
    try {
      const board = addCloudBoard(cloud, { owner: "ada", title: "Live", document: doc(2, "Live") });
      const received = [];
      let room = null;
      await context.routeWebSocket(REALTIME, (ws) => {
        room = ws;
        ws.onMessage(async (text) => {
          if (text === "ping") return ws.send("pong");
          const m = JSON.parse(String(text));
          received.push(m);
          if (m.type !== "join") return;
          const snapshot = await page.evaluate(() => window.fieldline.editor.getSnapshot());
          for (const msg of roomMessages({ document: snapshot }, { clientId: m.clientId })) ws.send(JSON.stringify(msg));
        });
      });
      await openCloud(page, board.id);
      await page.locator('.cloud-live[data-state="online"]').waitFor();
      await page.locator('.cloud-peer[title="Bo"]').waitFor();
      await page.screenshot({ path: evidencePath("cloud-live.png") });
      assert.equal(received[0].type, "join");
      assert.match(received[0].ticket, /^v1\./);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await until(() => received.some((m) => m.type === "ops"), "the edit goes to the room");
      await page.waitForTimeout(2500);
      assert.equal(puts(cloud, board.id).length, 0, "the room is the only writer while live");
      room.close({ code: 1011, reason: "gone" });
      await page.locator('.cloud-live[data-state="reconnecting"]').waitFor();

      cloud.ticketStatus = 503;
      const before = cloud.calls.filter((c) => c.path.endsWith("/ticket")).length;
      await openCloud(page, board.id);
      await page.locator('.cloud-live[data-state="off"]').waitFor();
      await page.waitForTimeout(2500);
      assert.equal(cloud.calls.filter((c) => c.path.endsWith("/ticket")).length - before, 1, "a missing realtime service is asked once, not in a loop");
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await until(() => puts(cloud, board.id).length === 1, "normal saves continue without the room");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });
});
