import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const compile = file => ts.transpileModule(readFileSync(new URL('../src/'+file, import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const url = text => 'data:text/javascript;base64,'+Buffer.from(text).toString('base64');
const source = compile('connection-monitor.ts').replace('"./connection-live-status"',JSON.stringify(url(compile('connection-live-status.ts'))));
const {createConnectionPresentationReceipt,startConnectionMonitor} = await import(url(source));
const sample = (connected, age=0) => ({payload:{snapshot:{observed_at:new Date(Date.now()-age).toISOString(),game_state:'idle'},inference:{mode:'portable'},connection_readiness:{stage:connected?'waiting_for_pci':'disconnected',checks_age_ms:0}},automatic:{enabled:true},journal:'journal.idle'});
const settle = () => new Promise(resolve=>setImmediate(resolve));
function harness(initial,presentation) {
 let value=initial, next, opened=0, closed=0,hidden;
 const monitor=startConnectionMonitor({read:async()=>{if(value instanceof Error)throw value;return value;},show:(_store,_switchTv,onClose)=>{opened++;hidden=onClose;return {Close(){closed++;}};},schedule:cb=>{next=cb;return 1;},cancel:()=>{next=null;},presentation});
 return {monitor,get opened(){return opened;},get closed(){return closed;},hide(){hidden?.();},async step(v){value=v;next();await settle();}};
}
test('background connection opens once without any panel mount; disconnect rearms',async()=>{
 const h=harness(sample(false));await settle();assert.equal(h.opened,0);
 await h.step(sample(true));assert.equal(h.opened,1);
 await h.step(sample(true));assert.equal(h.opened,1);
 await h.step(sample(false));assert.equal(h.closed,1);
 await h.step(sample(true));assert.equal(h.opened,2);h.monitor.stop();
});
test('attached startup and stale absence do not create a new connection',async()=>{
 const h=harness(sample(true));await settle();assert.equal(h.opened,0);
 await h.step(sample(false,20000));await h.step(sample(true));assert.equal(h.opened,0);
 await h.step(new Error('offline'));await h.step(sample(true));assert.equal(h.opened,0);h.monitor.stop();
});

test('active presentation survives monitor recreation without replaying connection work',async()=>{
 let now=1000;const values=new Map();
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 const presentation=createConnectionPresentationReceipt(storage,()=>now);
 const first=harness(sample(false),presentation);await settle();
 await first.step(sample(true));assert.equal(first.opened,1);assert.equal(presentation.active(),true);
 first.monitor.stop();assert.equal(presentation.active(),true,'lifecycle replacement preserves presentation receipt');

 const remount=harness(sample(true),presentation);await settle();
 assert.equal(remount.opened,1,'already-attached baseline restores only the active popup');
 assert.equal(remount.monitor.store.get().connected,true);
 remount.hide();assert.equal(presentation.active(),false,'explicit Hide retires presentation recovery');
 remount.monitor.stop();
});

test('presentation receipt is bounded and malformed history never opens an attached baseline',async()=>{
 let now=5000;const values=new Map();
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 const presentation=createConnectionPresentationReceipt(storage,()=>now);
 presentation.begin();assert.equal(presentation.active(),true);
 now+=30000;assert.equal(presentation.active(),false);assert.equal(values.size,0);
 values.set('regear.connection-popup.v1','bad');
 const h=harness(sample(true),presentation);await settle();assert.equal(h.opened,0);assert.equal(values.size,0);h.monitor.stop();
});
test('late RPC completion after plugin unload cannot open a modal',async()=>{
 let resolve;let opened=0;let scheduled=0;
 const h=startConnectionMonitor({read:()=>new Promise(r=>resolve=r),show:()=>{opened++;return {Close(){}};},schedule:()=>{scheduled++;return 1;}});
 h.stop();resolve(sample(true));await settle();assert.equal(opened,0);assert.equal(scheduled,0);
});

test('one existing popup receives timeout, late recovery and completion without reopening',async()=>{
 const h=harness(sample(false));await settle();
 const s=sample(true);s.payload.connection_readiness.window_age_ms=121000;
 s.payload.connection_readiness.stage='timed_out';
 await h.step(s);assert.equal(h.opened,1);
 assert.match(h.monitor.store.get().title,/still checking/);
 s.payload.connection_readiness.window_age_ms=300000;
 await h.step(s);assert.match(h.monitor.store.get().title,/troubleshooting/);
 s.payload.connection_readiness.stage='stabilizing';s.payload.connection_readiness.window_age_ms=1000;
 await h.step(s);assert.match(h.monitor.store.get().title,/stability/);
 s.automatic.stage='switching';await h.step(s);assert.equal(h.monitor.store.get().phase,'switching');
 s.automatic.stage='docked';s.payload.inference.mode='docked_egpu';
 await h.step(s);assert.equal(h.monitor.store.get().phase,'complete');assert.equal(h.opened,1);
 await h.step(new Error('unavailable'));assert.equal(h.monitor.store.get().expiresAt,0);
 h.monitor.stop();
});
test('hiding the popup does not cancel a pending automatic TV connection',async()=>{
 // Issue #27: the popup is a view of the transition, never its owner.
 let value=sample(false),next,dismiss,opened=0;
 const monitor=startConnectionMonitor({read:async()=>value,
  show:(store,switchTv,closed)=>{opened++;dismiss=closed;return {Close(){}};},
  schedule:cb=>{next=cb;return 1;},cancel:()=>{next=null;}});
 await settle();
 const step=async v=>{value=v;next();await settle();};
 const s=sample(true);
 await step(s);assert.equal(opened,1);
 // The player hides the popup while the connection is still pending.
 dismiss();
 // Polling continues and the transition keeps advancing without the popup.
 s.automatic.stage='switching';await step(s);
 assert.equal(monitor.store.get().phase,'switching');
 s.automatic.stage='docked';s.payload.inference.mode='docked_egpu';await step(s);
 assert.equal(monitor.store.get().phase,'complete');
 // Dismissal is not a cancellation, and does not spuriously reopen the popup.
 assert.equal(opened,1);
 monitor.stop();
});

test('disconnected then fresh waiting_for_pci opens the popup exactly once',async()=>{
 const h=harness(sample(false));await settle();assert.equal(h.opened,0);
 const pci=sample(true);assert.equal(pci.payload.connection_readiness.stage,'waiting_for_pci');
 await h.step(pci);assert.equal(h.opened,1);
 const driver=sample(true);driver.payload.connection_readiness.stage='waiting_for_driver';
 await h.step(driver);assert.equal(h.opened,1,'later stages update the same popup');
 assert.equal(h.monitor.store.get().stage,'waiting_for_driver');
 h.monitor.stop();
});

function withCheckAge(connected, age) {
  const reading = sample(connected);
  reading.payload.connection_readiness.checks_age_ms = age;
  return reading;
}

test('old readiness cannot close, reopen, or rearm a hidden popup on a fresh snapshot', async () => {
  const h = harness(sample(false));
  await settle();
  await h.step(sample(true));
  for (const age of [20_000, 15_000, undefined, null, -1, NaN, Infinity, '0']) {
    await h.step(withCheckAge(false, age));
    assert.equal(h.monitor.store.get().expiresAt, 0);
    assert.equal(h.monitor.store.get().canSwitch, false);
    assert.equal(h.closed, 0);
    await h.step(sample(true));
    assert.equal(h.opened, 1);
  }
  h.hide();
  await h.step(withCheckAge(false, 20_000));
  await h.step(sample(true));
  assert.equal(h.opened, 1);
  await h.step(sample(false));
  await h.step(sample(true));
  assert.equal(h.opened, 2);
  h.monitor.stop();
});

test('only fresh evidence can establish a baseline or start a popup', async () => {
  const h = harness(withCheckAge(false, 20_000));
  await settle();
  await h.step(sample(true));
  assert.equal(h.opened, 0);
  await h.step(sample(false));
  await h.step(withCheckAge(true, 15_000));
  assert.equal(h.opened, 0);
  await h.step(withCheckAge(true, 14_000));
  assert.equal(h.opened, 1);
  h.monitor.stop();
});

test('stale absence preserves the remount receipt until a fresh observation', async () => {
  let active = true;
  const h = harness(withCheckAge(false, 20_000), {
    active: () => active, begin() {}, clear() {active = false;},
  });
  await settle();
  assert.equal(active, true);
  await h.step(sample(true));
  assert.equal(h.opened, 1);
  await h.step(sample(false));
  assert.equal(h.closed, 1);
  assert.equal(active, false);
  h.monitor.stop();
});

test('background reads slow only during verified detached gameplay with automatic docking off', async () => {
  let next, delay;
  const reading = sample(false);
  const c = reading.payload.connection_readiness;
  c.code = "connection.disconnected";
  c.poll_after_ms = 5000;
  reading.automatic.enabled = false;
  reading.payload.snapshot.game_state = "running";
  const h = startConnectionMonitor({
    read:async()=>reading, show:()=>({Close(){}}),
    schedule:(cb, ms)=>{next = cb; delay = ms; return 1;}, cancel() {},
  });
  const poll = async expected => {next(); await settle(); assert.equal(delay, expected);};
  await settle();
  assert.equal(delay, 2000);
  c.checks_age_ms = 20000;
  await poll(1000);
  c.checks_age_ms = 0;
  reading.automatic.enabled = true;
  await poll(1000);
  reading.automatic.enabled = false;
  reading.payload.snapshot.game_state = "idle";
  await poll(1000);
  reading.payload.snapshot.game_state = "running";
  c.stage = "transport_detected";
  await poll(1000);
  h.stop();
});

test('a late native close after reconnect cannot retire the new controller popup', async () => {
  let next, value = sample(false), active = false;
  const closed = [];
  const h = startConnectionMonitor({
    read:async()=>value,
    presentation:{active:()=>active, begin(){active=true;}, clear(){active=false;}},
    show:(_store,_switch,close)=>{closed.push(close);return {Close(){}};},
    schedule:cb=>{next=cb;return 1;}, cancel(){},
  });
  const poll = async connected => {value=sample(connected);next();await settle();};
  await settle();
  await poll(true);
  await poll(false);
  await poll(true);
  assert.equal(closed.length, 2);
  closed[0]();
  assert.equal(active, true);
  h.open();
  assert.equal(closed.length, 2);
  closed[1]();
  assert.equal(active, false);
  h.stop();
});

test('a time jump cannot restore a popup beyond its thirty second lifetime', async () => {
  let stamp = 50000, raw = null;
  const receipt = createConnectionPresentationReceipt({
    getItem:()=>raw, setItem:(_key,v)=>{raw=v;}, removeItem:()=>{raw=null;},
  }, ()=>stamp);
  receipt.begin();
  stamp -= 60000;
  assert.equal(receipt.active(), false);
  assert.equal(raw, null);
  receipt.begin();
  stamp += 30000;
  assert.equal(receipt.active(), false);
});
