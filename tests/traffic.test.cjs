const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const crypto = require("node:crypto");

const source = fs.readFileSync(require.resolve("../scripts/traffic.js"),"utf8");
const tick = () => new Promise(resolve=>setImmediate(resolve));
function load(options={}) {
  let now = 0;
  const data = [], handlers = {}, storage = new Map();
  const on = (event,fn)=>handlers[event]=fn;
  const window = {crypto,addEventListener:on,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}};
  window.top = window;
  const document = {hidden:!!options.hidden,addEventListener:on,documentElement:{lang:"zh-CN"},
    referrer:"https://www.google.com/search?q=private"};
  const flynAuth = { measuresTraffic:!options.offline, async reportTraffic(row){data.push(row);} };
  vm.runInNewContext(source,{window,crypto,document,navigator:options.navigator||{},URL,
    location:new URL("https://flyn.org.cn/pages/community.html?search=private#secret"),flynAuth,
    Date:{now:()=>now},performance:{getEntriesByType:()=>[{domInteractive:137.3}]},
    clearTimeout(){},setTimeout(fn){handlers.pulse=fn;}});
  return { data,handlers,document,flynAuth,storage,advance(ms){now+=ms;} };
}

test("disabled tracking, automation and missing backend do not store a browser ID or send traffic",()=>{
  for (const opts of [{offline:true},{hidden:true},...["doNotTrack","globalPrivacyControl","webdriver"]
    .map(k=>({navigator:{[k]:k==="doNotTrack"?"1":true}}))]) {
    const page = load(opts);
    assert.equal(page.data.length,0);
    assert.equal(page.storage.size,0);
  }
});

test("visible time, reactivation, safe sources and 30-minute idle separation",async()=>{
  const p = load({offline:true});
  p.flynAuth.measuresTraffic = true;
  p.handlers["flyn:auth"]();
  await tick();
  const first = p.data[0];
  assert.equal(first.page,"community");
  assert.equal(first.source,"search");
  assert.equal(first.ready,137);
  assert.doesNotMatch(JSON.stringify(first),/google|private|secret/);
  p.advance(30000);
  p.handlers.pulse();
  p.advance(2500);
  p.document.hidden = true;
  p.handlers.visibilitychange();
  p.advance(120000);
  p.document.hidden = false;
  p.handlers.visibilitychange();
  assert.equal(p.data.at(-1).active,32500);
  assert.equal(p.data.filter(r=>r.type==="view").length,1);
  p.advance(1800001);
  p.handlers.pulse();
  assert.equal(p.data.at(-1).type,"view");
  assert.equal(p.data.at(-1).visitor,first.visitor);
  assert.notEqual(p.data.at(-1).view,first.view);
});
