const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = file => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");

test("worker globe matches every vertex and triangle in the full Three.js sphere", async () => {
  const { earthGrid } = await import("../scripts/earth-atlas.js");
  const { SphereGeometry } = await import("../assets/vendor/three/three.module.min.js");
  const expected = new SphereGeometry(128.5, 512, 256);
  const actual = earthGrid();
  for (const key of ["position", "normal", "uv", "index"]) {
    const original = key === "index" ? expected.index.array : expected.attributes[key].array;
    assert.equal(actual[key].constructor, original.constructor);
    assert.ok(Buffer.from(actual[key].buffer).equals(Buffer.from(original.buffer)), key);
  }
});

test("homepage loads one diorama revision and leaves the map library off the initial path", () => {
  const html = read("index.html");
  const diorama = /dioramas\.js\?v=[0-9a-f]+/;
  const preload = html.match(diorama)[0];
  for (const script of ["stills", "flight", "orbit"]) {
    assert.equal(read("scripts/" + script + ".js").match(diorama)[0], preload);
  }
  assert.doesNotMatch(html, /<script[^>]*leaflet\.js/);
});

test("the animated sky reuses the displayed picture and fetches a new plate only on rotation", async t => {
  const { takeSkyBitmap } = await import("../scripts/sky-texture.js");
  const landscape = "https://example.test/plane.webp";
  const portrait = "https://example.test/plane-mobile.webp";
  const poster = { currentSrc: landscape, async decode() { this.decoded = true; } };
  const rotated = new Blob(["portrait"]);
  const fetch = t.mock.method(globalThis, "fetch", async () => ({ ok: true, blob: async () => rotated }));
  for (const [key, value] of Object.entries({
    document: { querySelector: () => poster },
    createImageBitmap: (image, options) => ({ image, options }),
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    globalThis[key] = value;
  }
  const first = await takeSkyBitmap(landscape);
  assert.equal(first.image, poster);
  assert.equal(poster.decoded, true);
  assert.equal(first.options.imageOrientation, "flipY");
  assert.equal(fetch.mock.callCount(), 0);
  const second = await takeSkyBitmap(portrait);
  assert.equal(second.image, rotated);
  assert.equal(second.options.imageOrientation, "flipY");
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [portrait]);
});

test("homepage preview coordinates agree with every selectable campus in the map catalogue", () => {
  const html = read("index.html");
  const ids = new Set(Array.from(html.matchAll(/(?:data-campus|<button data-name)="([^"]+)"/g), match => match[1]));
  const data = JSON.parse(read("data/university-map.json")).universities;
  const js = read("scripts/home.js");
  const points = Array.from(js.match(/const coordinates = \{([^}]+)\}/)[1]
    .matchAll(/(\w+): (\[[^\]]+\])/g), match => [match[1], JSON.parse(match[2])]);
  assert.deepEqual(new Set(points.map(([id]) => id)), ids);
  for (const [id, centre] of points) {
    assert.deepEqual(centre, data.find(item => item.id === id).coordinates, id);
  }
});

test("look ahead at most two chapters only after all visible content is ready", async () => {
  const {lookAhead, upcoming} = await import("../scripts/scene-preload.js");
  assert.equal(lookAhead(), 2);
  assert.equal(lookAhead({effectiveType:"4g"}), 2);
  assert.equal(lookAhead({effectiveType:"3g"}), 1);
  for (const connection of [{saveData:true}, {effectiveType:"2g"}, {effectiveType:"slow-2g"}]) {
    assert.equal(lookAhead(connection), 0);
  }
  const sections = ["intro", "us", "hk", "uk", "other"];
  const ready = new Set(["intro"]);
  const views = new Map(sections.map(id => [id, {
    ready: () => ready.has(id), photos: () => [id + ".webp", "fills.webp"],
  }]));
  const visible = new Set(["intro"]);
  const files = limit => upcoming(sections, views, visible, limit)?.map(job => job.url);
  assert.deepEqual(files(2), ["us.webp", "fills.webp", "hk.webp"]);
  assert.deepEqual(files(1), ["us.webp", "fills.webp"]);
  assert.deepEqual(files(0), []);
  visible.add("us");
  assert.equal(upcoming(sections, views, visible, 2), null);
  ready.add("us");
  assert.deepEqual(files(2), ["hk.webp", "fills.webp", "uk.webp"]);
  views.get("hk").photos = () => [];
  assert.deepEqual(files(2), ["uk.webp", "fills.webp"]);
});

test("idle downloads yield to the session, fonts and visible scenes, and run one at a time", async t => {
  const {startScenePreload} = await import("../scripts/scene-preload.js");
  const sections = ["intro","us","hk","uk"].map(id => ({id, querySelector: () => ({})}));
  const ready = new Set(["intro"]);
  const views = new Map(sections.map(section => [section, {
    ready: () => ready.has(section.id), photos: () => [section.id + ".webp"],
  }]));
  const root = {hasAttribute: () => false, dataset: {backend:"pending"}};
  const doc = Object.assign(new EventTarget(), {
    documentElement: root, querySelectorAll: () => sections, querySelector: () => null,
    fonts: Object.assign(new EventTarget(), {status:"loading"}),
  });
  const win = new EventTarget();
  let expose, idle;
  const globals = {
    window: win, document: doc, location: {protocol:"https:"}, navigator: {onLine:true},
    IntersectionObserver: class { constructor(callback) { expose = callback; } observe() {} },
    MutationObserver: class { observe() {} },
  };
  for (const [key,value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(() => previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key]);
    Object.defineProperty(globalThis,key,{configurable:true,value});
  }
  t.mock.method(globalThis,"setTimeout",callback => { idle = callback; });
  const calls = [];
  t.mock.method(globalThis,"fetch",(url,{signal,priority}) => {
    const {promise,resolve,reject} = Promise.withResolvers();
    signal.addEventListener("abort",() => reject(signal.reason),{once:true});
    calls.push({url,signal,priority,finish:() => resolve({ok:true,blob:async () => new Blob()})});
    return promise;
  });
  startScenePreload(views,{});
  const settle = () => { win.dispatchEvent(new Event("scroll")); idle(); };
  expose([{target:sections[0],isIntersecting:true}]);
  doc.fonts.status = "loaded";
  idle();
  doc.fonts.status = "loading";
  root.dataset.backend = "ready";
  settle();
  doc.fonts.status = "loaded";
  ready.clear();
  settle();
  assert.equal(calls.length,0);
  ready.add("intro");
  settle();
  assert.deepEqual(calls.map(c => [c.url,c.priority]),[["us.webp","low"]]);
  calls[0].finish();
  await new Promise(setImmediate);
  assert.equal(calls[1].url,"hk.webp");
  expose([{target:sections[0],isIntersecting:false},{target:sections[1],isIntersecting:true}]);
  settle();
  assert.equal(calls[1].signal.aborted,false);
  assert.equal(calls.length,2);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls[1].signal.aborted,true);
});

test("an arriving chapter claims compressed bytes without a second transfer, stale work can be cancelled", async t => {
  const {loadPhoto, preloadPhoto, keepPhotos} = await import("../scripts/photo-layers.js");
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  t.after(() => {
    keepPhotos([]);
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else delete globalThis.location;
  });
  globalThis.location = {protocol:"https:"};
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, {priority, signal}) => {
    const {promise, resolve, reject} = Promise.withResolvers();
    signal?.addEventListener("abort", () => reject(signal.reason), {once:true});
    calls.push({url:String(url), priority, signal, finish:blob => resolve({ok:!!blob, blob:async () => blob})});
    return promise;
  });
  const url = new URL("https://example.test/mit-day.webp");
  const blob = new Blob(["photo"]);
  const first = preloadPhoto(url);
  assert.equal(preloadPhoto(url.href), first);
  assert.equal(calls[0].priority, "low");
  const visible = loadPhoto(url.href);
  keepPhotos([]);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].finish(blob);
  assert.equal(await visible, blob);
  const next = preloadPhoto("hk");
  calls[1].finish(blob);
  await next;
  keepPhotos(["hk"]);
  assert.equal(await loadPhoto("hk"), blob);
  assert.equal(calls.length, 2);

  const obsolete = preloadPhoto("uk");
  keepPhotos([]);
  assert.equal(calls[2].signal.aborted, true);
  assert.equal(await obsolete, null);
  const retry = preloadPhoto("uk");
  calls[3].finish(null);
  assert.equal(await retry, null);
  const direct = loadPhoto("uk");
  assert.equal(calls[4].priority, "high");
  calls[4].finish(blob);
  assert.equal(await direct, blob);

  preloadPhoto("summer");
  const swipe = new AbortController();
  const exiting = loadPhoto("summer", "high", swipe.signal);
  swipe.abort();
  await assert.rejects(exiting, {name:"AbortError"});
  assert.equal(calls.length, 6);
});

test("only load requested photos, honour a switch in flight and reuse each finished view", async t => {
  const { mountViews } = await import("../scripts/time-views.js");
  const events = new EventTarget();
  let notify, motion, playing = false;
  const box = { width: 960, height: 540, bottom: 540, top: 0 };
  const element = () => ({
    dataset: {}, style: {}, append() {}, classList: { toggle() {}, contains: () => playing },
    getBoundingClientRect: () => box,
  });
  const stage = { ...element(), closest: () => ({ querySelector: element }) };
  const root = { hasAttribute: () => false, dataset: { time: "sunset" } };
  const globals = {
    window: Object.assign(events, { requestIdleCallback: setImmediate }), document: { documentElement: root, createElement: element },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    devicePixelRatio: 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} },
    IntersectionObserver: class { constructor(callback) { notify = callback; } observe() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
    globalThis[key] = value;
  }
  const calls = [], painted = [], pending = {};
  mountViews(stage, view => { motion = view; }, { matches: true }, {
    views: { day: {}, sunset: {}, night: {} }, fit: () => box,
    async build({ mode }, width, portrait, current, beforePaint) {
      calls.push(mode);
      await new Promise(resolve => { pending[mode] = resolve; });
      await beforePaint();
      painted.push(mode);
      return { frame: element(), move() {} };
    },
  });
  const enter = () => notify([{ isIntersecting: true }]);
  assert.deepEqual(calls, []);
  enter();
  assert.deepEqual(calls, ["sunset"]);
  root.dataset.time = "night";
  events.dispatchEvent(new Event("admitsync:time"));
  assert.deepEqual(calls, ["sunset", "night"]);
  pending.night();
  await new Promise(setImmediate);
  assert.equal(stage.dataset.view, "night");
  assert.deepEqual(calls, ["sunset", "night"]);
  pending.sunset();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.deepEqual(painted, ["night"]);
  notify([{ isIntersecting: false }]);
  root.dataset.time = "day";
  events.dispatchEvent(new Event("admitsync:time"));
  assert.deepEqual(calls, ["sunset", "night"]);
  enter();
  pending.day();
  await new Promise(setImmediate);
  assert.equal(stage.dataset.view, "day");
  assert.deepEqual(painted, ["night", "day"]);
  playing = true;
  motion.move(0, 0, 0);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.deepEqual(painted, ["night", "day", "sunset"]);
  enter();
  assert.equal(stage.dataset.view, "day");
  assert.deepEqual(calls, ["sunset", "night", "day"]);

  // If the first photo is unavailable, stop at the first working fallback.
  const other = { ...element(), closest: stage.closest };
  const attempts = [];
  t.mock.method(console, "warn", () => {});
  mountViews(other, () => {}, { matches: true }, {
    views: { day: {}, sunset: {}, night: {} }, fit: () => box,
    async build({ mode }) {
      attempts.push(mode);
      if (mode === "day") throw new Error("missing photo");
      return { frame: element(), move() {} };
    },
  });
  enter();
  await new Promise(setImmediate);
  assert.equal(other.dataset.view, "sunset");
  assert.deepEqual(attempts, ["day", "sunset"]);
});

test("photo workers receive compressed data without decoding on the scrolling page", async t => {
  const {photoCutter}=await import("../scripts/photo-layers.js");
  const image=new Blob(["photo"]),atlas=new Blob(["fills"]);
  const bitmap={width:120,height:70};
  let installed,terminated=false;
  const globals={
    Worker:class {
      postMessage(message) {
        assert.equal(message.image,image);
        assert.equal(message.atlas,atlas);
        this.onmessage({data:{layers:[{canvas:bitmap}]}});
      }
      terminate() {terminated=true;}
    },
    OffscreenCanvas:class {},
    createImageBitmap() {assert.fail("decode must happen in the worker");},
    document:{createElement:()=>({getContext:()=>({transferFromImageBitmap:b=>installed=b})})},
  };
  for(const [key,value] of Object.entries(globals)) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key]);
    globalThis[key]=value;
  }
  const cut=photoCutter("photo-worker.js",()=>assert.fail("unexpected fallback"));
  const {layers}=await cut(image,atlas,{});
  assert.equal(installed,bitmap);
  assert.equal(layers[0].canvas.width,120);
  assert.equal(layers[0].canvas.height,70);
  assert.ok(terminated);
});
