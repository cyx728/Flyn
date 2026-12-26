import { dropPhoto, keepPhotos, preloadPhoto } from "./photo-layers.js?v=ac4980e6c2ee";

export function lookAhead(connection) {
  if (connection?.saveData || ["slow-2g", "2g"].includes(connection?.effectiveType)) return 0;
  return connection?.effectiveType === "3g" ? 1 : 2;
}

// On tall chapters or during a partial swipe, every visible chapter must
// be ready. Never skip past the requested window to fill a quota.
export function upcoming(sections, views, visible, limit) {
  if (!limit) return [];
  if (!visible.size) return null;
  let last = -1;
  for (const section of visible) {
    if (!views.get(section)?.ready()) return null;
    last = Math.max(last, sections.indexOf(section));
  }
  const jobs = new Map();
  for (const section of sections.slice(last + 1, last + 1 + limit)) {
    for (const url of views.get(section)?.photos() ?? []) {
      if (!jobs.has(String(url))) jobs.set(String(url), {section, url});
    }
  }
  return [...jobs.values()];
}

export function startScenePreload(views, viewport) {
  if (location.protocol === "file:") return;
  const root = document.documentElement;
  const sections = [...document.querySelectorAll(".scene")];
  const visible = new Set();
  const connection = navigator.connection;
  let timer, idle, generation = 0, current;

  function allowed() {
    return !document.hidden && navigator.onLine !== false && lookAhead(connection) > 0;
  }
  function busy() {
    return root.hasAttribute("data-first-view") || root.hasAttribute("data-chapter-turn") ||
      root.dataset.backend === "pending" || document.fonts?.status === "loading" ||
      !!document.querySelector('.site-search [aria-expanded="true"]');
  }
  async function run(ticket) {
    if (generation !== ticket || !allowed() || busy()) return;
    const jobs = upcoming(sections, views, visible, lookAhead(connection));
    // Layer separation can outlast the idle delay. Keep the following
    // chapter's completed bytes until the visible scene has painted.
    if (!jobs) return;
    keepPhotos(jobs.map(job => job.url));
    for (const job of jobs) {
      if (generation !== ticket || !allowed() || busy()) return;
      // The second chapter only starts after every file for the nearer
      // chapter has arrived. A failed transfer yields to an on-screen retry.
      if (job.section !== jobs[0].section) job.prepared = jobs[0].section;
      current = job;
      const photo = await preloadPhoto(job.url);
      if (current === job) current = null;
      if (!photo) return;
    }
  }
  function schedule() {
    const ticket = ++generation;
    clearTimeout(timer);
    window.cancelIdleCallback?.(idle);
    if (!allowed()) return keepPhotos([]);
    timer = setTimeout(() => {
      if (window.requestIdleCallback) idle = window.requestIdleCallback(() => run(ticket), {timeout: 1200});
      else run(ticket);
    }, 900);
  }
  function interrupt() {
    // Let the chapter entering the viewport claim its own in-flight bytes.
    if (current && !visible.has(current.section)) dropPhoto(current.url);
    schedule();
  }
  const exposure = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) visible.add(target);
      else visible.delete(target);
    }
    // A cached campus only needs local decoding. Don't discard a partially
    // downloaded next photo during that work, or start any further requests.
    const prepared = current?.prepared;
    if (visible.has(prepared) && prepared.querySelector(".depth-scene") &&
        [...visible].every(section => section === prepared || views.get(section)?.ready())) {
      schedule();
      return;
    }
    interrupt();
  }, viewport);
  for (const section of sections) exposure.observe(section);

  // Wait for actual first paint, theme transitions and font downloads, not
  // just DOMContentLoaded. A scroll invalidates the remaining queue.
  new MutationObserver(schedule).observe(root, {subtree: true, attributeFilter:
    ["data-first-view", "data-backend", "data-triangles", "data-view", "data-scene-ready", "data-map-ready"]});
  // Search fetches its own catalogs. Yield the connection when it opens,
  // and when a user follows a link out of the homepage.
  new MutationObserver(records => {
    if (records.some(record => record.target.closest(".site-search"))) interrupt();
  }).observe(document.querySelector(".mast"), {subtree: true, attributeFilter: ["aria-expanded"]});
  document.addEventListener("click", event => {
    const link = event.target.closest("a[href]");
    if (link && link.pathname !== location.pathname) interrupt();
  }, true);
  for (const type of ["scroll", "pageshow", "admitsync:chapter-settled"]) {
    window.addEventListener(type, schedule, {passive: true});
  }
  for (const type of ["resize", "admitsync:time", "online", "offline"]) window.addEventListener(type, interrupt);
  document.addEventListener("visibilitychange", schedule);
  document.fonts?.addEventListener("loading", interrupt);
  document.fonts?.addEventListener("loadingdone", schedule);
  let limit = lookAhead(connection);
  connection?.addEventListener("change", () => {
    if (limit === lookAhead(connection)) return;
    limit = lookAhead(connection);
    interrupt();
  });
}
