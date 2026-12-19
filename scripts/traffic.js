"use strict";
(() => {
  if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl || navigator.webdriver ||
      !window.crypto?.randomUUID || typeof flynAuth === "undefined" || window.top !== window) return;

  const page = location.pathname.split("/").pop().replace(/\.html$/, "") || "index";
  const key = "flyn.traffic.v1";
  const idle = 30 * 60000;
  let visitor, view, opened, visibleSince, active = 0, last, timer;
  function browserId() {
    const fresh = crypto.randomUUID();
    for (const name of ["localStorage","sessionStorage"]) {
      try {
        const storage = window[name];
        const [id, expires] = (storage.getItem(key) || "").split(":");
        if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) && Number(expires) > Date.now()) return id;
        storage.setItem(key, fresh + ":" + (Date.now() + 90 * 86400000));
        return fresh;
      } catch { /* Storage is optional. */ }
    }
    return fresh;
  }

  function category() {
    if (!document.referrer) return "direct";
    try {
      const from = new URL(document.referrer);
      if (from.origin === location.origin) return "internal";
      if (/(^|\.)github\.(com|io)$/.test(from.hostname)) return "github";
      if (/(^|\.)(google|bing|baidu|sogou|duckduckgo|yahoo|yandex)\./.test(from.hostname)) return "search";
      if (/(^|\.)(weixin\.qq|weibo|xiaohongshu|zhihu|facebook|instagram|reddit|linkedin|twitter|x)\.com$/.test(from.hostname)) return "social";
    } catch { /* Never transmit referrers, paths or queries. */ }
    return "other";
  }

  function update() {
    clearTimeout(timer);
    const now = Date.now();
    const visible = !document.hidden && flynAuth.measuresTraffic;
    const resumed = view && now - last > idle;
    if (!view || resumed) {
      if (!visible) return;
      visitor = browserId();
      view = crypto.randomUUID();
      active = 0;
      visibleSince = now;
      const timing = performance.getEntriesByType?.("navigation")?.[0]?.domInteractive;
      opened = { type:"view", visitor, view, page:page === "index" ? "home" : page,
        source:resumed ? "internal" : category(),
        language:document.documentElement.lang.startsWith("zh") ? "zh" : "en",
        ready:!resumed && timing > 0 && timing < 600000 ? Math.round(timing) : null };
    }
    if (visibleSince != null) active += Math.max(0,now - visibleSince);
    visibleSince = visible ? now : null;
    if (flynAuth.measuresTraffic) {
      last = now;
      // Retry an unacknowledged view under the same ID. Pulses never count as views.
      const event = opened || { type:"pulse", visitor, view, active };
      flynAuth.reportTraffic(event).then(() => {
        if (opened === event) opened = null;
      }).catch(() => {});
    }
    if (visible) timer = setTimeout(update,30000);
  }
  window.addEventListener("flyn:auth",update);
  document.addEventListener("visibilitychange",update);
  window.addEventListener("pageshow",event => { if (event.persisted) update(); });
  update();
})();
