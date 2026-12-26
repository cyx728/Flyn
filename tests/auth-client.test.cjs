const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../scripts/auth-client.js"), "utf8");
const health = { service: "flyn", version: 1, environment: "production" };
const tick = () => new Promise(resolve => setImmediate(resolve));

// Deliberately never fire DOMContentLoaded. A slow page module must not gate login.
function load(origin, respond) {
  const location = new URL(origin);
  const visits = [];
  location.assign = url => visits.push(String(url));
  const html = { lang: "zh-CN", dataset: {} };
  const timers = new Map(), requests = [];
  let link;
  const element = () => ({ setAttribute() {}, removeAttribute() {}, replaceChildren() {},
    append(...children) { this.children=children; }, querySelector() { return element(); } });
  const document = {
    documentElement: html, currentScript: { src: new URL("/scripts/auth-client.js", location).href },
    createElement: element, createElementNS: element, addEventListener() {},
    querySelector: selector => selector === ".mast-tools" ? { append(menu) { link = menu.children[0]; } } : null,
  };
  const auth = vm.runInNewContext(source + "\nflynAuth", {
    document, location, URL, AbortController, Event, queueMicrotask,
    window: { addEventListener() {}, dispatchEvent() {} },
    admitSync: { translate: () => "登录" },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async fetch(url, options) {
      requests.push({ url, options });
      const data = await respond(url.pathname);
      return { ok: true, json: async () => data };
    },
  });
  return { auth, link, timers, requests, visits };
}

test("an early account click follows the confirmed profile directly and preserves modified clicks", async () => {
  const me = Promise.withResolvers();
  const {link, visits} = load("https://flyn.example/", path => path.endsWith("/health") ? health : me.promise);
  await tick();
  let prevented = 0;
  const click = {button: 0, preventDefault: () => prevented++};
  await link.onclick({...click, ctrlKey: true});
  await link.onclick({...click, button: 1});
  assert.equal(prevented, 0);
  const first = link.onclick(click);
  await link.onclick(click);
  assert.equal(prevented, 2);
  assert.deepEqual(visits, []);
  me.resolve({ user: { id: "one", username: "Example" } });
  await first;
  assert.deepEqual(visits, ["https://flyn.example/pages/flags.html"]);
});

test("a stalled probe cannot trap account clicks or cause a second redirect", async () => {
  const probe = Promise.withResolvers();
  const {link, visits, timers} = load("https://flyn.example/", () => probe.promise);
  await tick();
  const click = link.onclick({button: 0, preventDefault() {}});
  const [fallback] = [...timers].find(([, delay]) => delay === 1200);
  fallback();
  await click;
  probe.resolve({ ...health, signedIn: false });
  await tick();
  assert.deepEqual(visits, ["https://flyn.example/pages/verification.html"]);
});

test("a profile link on the dashboard is a same-document anchor", async () => {
  const { link } = load("https://flyn.example/pages/flags.html?lang=en-US", path =>
    path.endsWith("/health") ? health : { user: { id: "one", username: "Example" } });
  await tick();
  assert.equal(String(link.href), "https://flyn.example/pages/flags.html?lang=en-US#my-applications");
});

test("email wait is restored at discovery and a fifth request can return a longer countdown", async () => {
  const {auth} = load("https://flyn.example/", path => {
    if (path.endsWith("/health")) return {...health, emailRetryAfter:23};
    if (path.endsWith("/me")) return {user:null};
    return {expiresIn:300, retryAfter:1560};
  });
  await tick();
  const initial = auth.emailUntil;
  assert.ok(initial > Date.now() + 21000);
  await auth.submit("code", {channel:"phone"});
  assert.equal(auth.emailUntil, initial);
  await auth.submit("code", {channel:"email"});
  assert.ok(auth.emailUntil > Date.now() + 1558000);
});

test("HTTPS navigation is usable before discovery, but the session waits for both responses", async () => {
  let resolveMe;
  const me = new Promise(resolve => { resolveMe = resolve; });
  const { auth, link, timers, requests } = load("https://flyn.example/", path =>
    path.endsWith("/health") ? health : me);
  assert.equal(link.hidden, false);
  assert.equal(String(link.href), "https://flyn.example/pages/verification.html");
  await tick();
  assert.deepEqual(requests.map(r => r.url.pathname), ["/api/v1/health", "/api/v1/me"]);
  assert.ok(requests.every(r => r.options.priority === "high"));
  assert.deepEqual([...timers.values()], [15000]);
  assert.equal(auth.available(), false);
  assert.equal(auth.adminUrl, null);
  resolveMe({ user: null });
  await tick();
  assert.equal(auth.environment, "production");
  assert.deepEqual([...timers.values()], [30000]);
});

test("session discovery skips me only for a confirmed guest and notices subsequent sign-in", async () => {
  let signedIn = false;
  const { auth, requests } = load("https://flyn.example/", path =>
    path.endsWith("/health") ? { ...health, signedIn, features: { syncPatch: true } } :
      { user: { id: "1", username: "Example", profileRevision: 1 } });
  await tick();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.search, "?session=1");
  assert.equal(auth.available(), true);
  assert.equal(auth.user, null);
  signedIn = true;
  await auth.probe();
  assert.equal(auth.user.id, "1");
  assert.equal(auth.supportsSyncPatch, true);
  signedIn = false;
  await auth.probe();
  assert.equal(auth.user, null);
  assert.deepEqual(requests.map(r => r.url.pathname.split("/").pop()), ["health","health","me","health"]);
});

test("temporary failure keeps the HTTPS entry, retries promptly and restores the session", async () => {
  let offline = true;
  const { auth, link, timers } = load("https://flyn.example/", path => {
    if (offline) throw new Error("offline");
    return path.endsWith("/health") ? health : { user: { id: "1", username: "Example" } };
  });
  await tick();
  assert.equal(auth.environment, "offline");
  assert.equal(link.hidden, false);
  assert.deepEqual([...timers.values()], [2000]);
  offline = false;
  await [...timers.keys()][0]();
  assert.equal(auth.environment, "production");
  assert.equal(link.href.pathname, "/pages/flags.html");
  assert.equal(auth.adminUrl, null);
});

test("static previews never probe, and a public site never accepts a test backend", async () => {
  for (const origin of ["file:///tmp/", "https://someone.github.io/Flyn/", "http://flyn.example/"]) {
    const page = load(origin);
    await tick();
    assert.equal(page.link.hidden, true);
    assert.equal(page.requests.length, 0);
  }
  const page = load("https://flyn.example/", () => ({ ...health, environment: "test" }));
  await tick();
  assert.equal(page.auth.available(), false);
  assert.equal(page.requests.length, 1);
});
