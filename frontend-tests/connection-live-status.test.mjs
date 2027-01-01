import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import ts from "typescript";
const js = ts.transpileModule(readFileSync(new URL("../src/connection-live-status.ts", import.meta.url), "utf8"), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {connectionLiveStatus: status,createLiveStatusStore} = await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const sample = () => ({snapshot:{observed_at:new Date().toISOString(),game_state:"idle"},inference:{mode:"portable"},connection_readiness:{stage:"ready_idle",window_age_ms:90000,checks_age_ms:0,checks:{gpu:true,link:true,hdmi:true,audio:true,session:true,idle:true}}});

test("unprepared session names setup without granting a TV switch",()=>{
 const p=sample();
 p.connection_readiness.stage="action_required";
 p.connection_readiness.code="connection.session_integration_unprepared";
 p.connection_readiness.checks.session=false;
 p.connection_readiness.window_age_ms=600000;
 const result=status(p,{enabled:false},"journal.idle");
 assert.equal(result.title,"Display setup required — open Re-Gear Diagnostics");
 assert.equal(result.canSwitch,false);
 assert.equal(result.phase,"checking");
 assert.equal(result.rows.find(row=>row.label==="Display switching ready").state,"blocked");
 p.connection_readiness.code="connection.other_problem";
 assert.equal(status(p,null,"journal.idle").title,"Connection needs attention");
});

test("stale setup evidence cannot give a current setup diagnosis",()=>{
 const p=sample();
 p.connection_readiness.stage="action_required";
 p.connection_readiness.code="connection.session_integration_unprepared";
 for(const stale of [true,false]) {
  p.connection_readiness.checks_age_ms=stale ? 16000 : 0;
  const result=status(p,null,"journal.idle",!stale);
  assert.equal(result.title,"Waiting for a fresh status update");
  assert.equal(result.canSwitch,false);
 }
});

test("GPU name is fresh unambiguous presentation only, with unknown fallback", () => {
 const p=sample(); const gpu={role:"external",present:true,confidence:"verified",model_name:"Example GPU 9000"};
 p.snapshot.gpus=[gpu];
 assert.equal(status(p,{enabled:false},"journal.idle").gpuName,"Example GPU 9000");
 gpu.model_name="Another GPU 500";
 assert.equal(status(p,{enabled:false},"journal.idle").gpuName,"Another GPU 500");
 const permission=status(p,{enabled:false},"journal.idle").canSwitch;
 for(const name of [undefined,null,42,"","unknown","x".repeat(129),"GPU\u0000name","GPU\u202ename"]) {
  gpu.model_name=name; const result=status(p,{enabled:false},"journal.idle");
  assert.equal(result.gpuName,undefined); assert.equal(result.canSwitch,permission);
 }
 gpu.model_name="Example GPU 9000";
 p.snapshot.gpus=[gpu,{...gpu}]; assert.equal(status(p,null,"journal.idle").gpuName,undefined);
 p.snapshot.gpus=[gpu]; gpu.confidence="unknown"; assert.equal(status(p,null,"journal.idle").gpuName,undefined);
 gpu.confidence="verified"; assert.equal(status(p,null,"journal.idle",true).gpuName,undefined);
 p.connection_readiness.stage="disconnected"; assert.equal(status(p,null,"journal.idle").gpuName,undefined);
});

test("timeout is waiting at two minutes and attention at five without switch permission",()=>{
 const p=sample();p.connection_readiness.stage="timed_out";p.connection_readiness.checks.gpu=false;
 for(const age of [120000,299999,300000,480000]){
  p.connection_readiness.window_age_ms=age;
  const s=status(p,{enabled:false},"journal.idle");
  assert.equal(s.title,age>=300000 ? "Connection hasn’t completed—troubleshooting needed" : "Taking longer than expected—still checking");
  assert.equal(s.rows[0].state,"waiting");assert.equal(s.canSwitch,false);assert.equal(s.phase,"checking");
 }
 p.connection_readiness.checks.gpu=true;
 assert.equal(status(p,{enabled:false},"journal.idle").canSwitch,false);
});
test("real link, game and acknowledgement blockers take priority over elapsed waiting",()=>{
 const p=sample();p.connection_readiness.window_age_ms=400000;p.connection_readiness.checks.link=false;
 for(const stage of ["link_training_failed","action_required"]){
  p.connection_readiness.stage=stage;const s=status(p,{enabled:false},"journal.idle");
  assert.equal(s.rows[1].state,"blocked");assert.match(s.title,/needs attention/);assert.equal(s.canSwitch,false);
 }
 p.connection_readiness.stage="timed_out";p.snapshot.game_state="running";
 assert.equal(status(p,null,"journal.idle").title,"Close the game to continue");
 p.snapshot.game_state="idle";
 const s=status(p,null,"journal.result_required");
 assert.match(s.title,/acknowledgement/);assert.equal(s.rows.at(-1).state,"blocked");
});
test("late recovery replaces attention and stale or failed evidence cannot retain success",()=>{
 const p=sample();p.connection_readiness.stage="timed_out";p.connection_readiness.window_age_ms=400000;
 assert.match(status(p,null,"journal.idle").title,/troubleshooting/);
 p.connection_readiness.stage="stabilizing";p.connection_readiness.window_age_ms=1000;
 assert.equal(status(p,null,"journal.idle").title,"Checking connection stability");
 p.connection_readiness.stage="ready_idle";
 assert.equal(status(p,{enabled:true,stage:"switching"},"journal.idle").phase,"switching");
 p.inference.mode="docked_egpu";
 assert.equal(status(p,{stage:"docked"},"journal.idle").phase,"complete");
 for(const failed of [true,false]){
  if(!failed)p.connection_readiness.checks_age_ms=15000;
  const s=status(p,{stage:"docked"},"journal.idle",failed);
  assert.equal(s.phase,"checking");assert.equal(s.canSwitch,false);assert.ok(s.rows.every(r=>r.state==="waiting"));
  assert.equal(s.title,"Waiting for a fresh status update");assert.equal(s.displayPending,false);
 }
});
test("all independent checks and clear journal permit manual switch only with automatic off",()=>{
 const p=sample(); assert.equal(status(p,{enabled:false},"journal.idle").canSwitch,true);assert.equal(status(p,{enabled:false},"journal.idle").displayPending,false);
 assert.equal(status(p,{enabled:true},"journal.idle").canSwitch,false);
 assert.equal(status(p,null,"journal.idle").canSwitch,false);
 for(const key of Object.keys(p.connection_readiness.checks)){const q=sample();q.connection_readiness.checks[key]=false;assert.equal(status(q,{enabled:false},"journal.idle").canSwitch,false);}
 assert.equal(status(p,{enabled:false},"journal.result_required").canSwitch,false);
});
test("stale and failed evidence cannot show green or authorize a switch",()=>{
 for(const mutation of [p=>p.connection_readiness.checks_age_ms=16000,p=>p.snapshot.observed_at="invalid",p=>p.snapshot.observed_at=new Date(Date.now()-16000).toISOString()]){
 const p=sample();mutation(p);const s=status(p,{enabled:false},"journal.idle");assert.equal(s.canSwitch,false);assert.ok(s.rows.every(r=>r.state==="waiting"));}
 assert.ok(status(sample(),null,"journal.idle",true).rows.every(r=>r.state==="waiting"));
});
test("waiting, timeout and switching are distinct and backend age is displayed",()=>{
 const p=sample();p.connection_readiness.stage="waiting_for_pci";p.connection_readiness.checks.gpu=false;
 let s=status(p,null,"journal.idle");assert.match(s.title,/eGPU detection/);assert.equal(s.seconds,90);assert.equal(s.rows[0].state,"waiting");
 p.connection_readiness.stage="timed_out";s=status(p,null,"journal.idle");assert.equal(s.rows[0].state,"waiting");
 assert.match(status(p,{stage:"switching"},"journal.idle").title,/checking picture and audio/);
});
test("live store publishes and unsubscribes without accumulating listeners",()=>{
 const store=createLiveStatusStore();let count=0;const off=store.subscribe(()=>count++);store.set(status(sample(),null,"journal.idle"));assert.equal(count,1);off();store.set(status(null,null,undefined));assert.equal(count,1);
});

test("a newer running-game snapshot overrides an earlier idle observation",()=>{
 const p=sample();p.snapshot.game_state="running";const s=status(p,{enabled:false},"journal.idle");
 assert.equal(s.canSwitch,false);assert.equal(s.rows.find(r=>r.label==="No game running").state,"blocked");
 p.snapshot.game_state="unknown";assert.equal(status(p,{enabled:false},"journal.idle").canSwitch,false);
});
test("completion presentation requires fresh docked backend and display evidence",()=>{
 const p=sample();
 assert.equal(status(p,{stage:"switching"},"journal.idle").phase,"switching");
 assert.equal(status(p,{stage:"docked"},"journal.idle").phase,"checking");
 p.inference.mode="docked_egpu";
 assert.equal(status(p,{stage:"docked"},"journal.idle").phase,"complete");
 p.snapshot.observed_at=new Date(Date.now()-16000).toISOString();
 assert.equal(status(p,{stage:"docked"},"journal.idle").phase,"checking");
});

test("stable eGPU waits calmly for TV at any age without authorizing a switch",()=>{
 const p=sample();p.connection_readiness.stage="ready_display_pending";
 p.connection_readiness.checks.hdmi=false;
 for(const age of [0,120000,300000,3600000]){
  p.connection_readiness.window_age_ms=age;
  for(const enabled of [true,false]){
   const s=status(p,{enabled,stage:"waiting"},"journal.idle");
   assert.equal(s.title,"eGPU ready — waiting for TV HDMI");assert.equal(s.displayPending,true);
   assert.equal(s.phase,"checking");assert.equal(s.canSwitch,false);
   assert.equal(s.rows.find(r=>r.label==="TV HDMI detected").state,"waiting");
  }
 }
 // Stage itself does not grant permission, even with inconsistent HDMI checks.
 p.connection_readiness.checks.hdmi=true;
 assert.equal(status(p,{enabled:false},"journal.idle").canSwitch,false);
 p.connection_readiness.stage="ready_idle";
 assert.equal(status(p,{enabled:false},"journal.idle").canSwitch,true);assert.equal(status(p,{enabled:false},"journal.idle").displayPending,false);
 assert.equal(status(p,{enabled:true},"journal.idle").title,"Ready — waiting for automatic switch");
});

test("display-pending copy yields to stale evidence and current player blockers",()=>{
 const p=sample();p.connection_readiness.stage="ready_display_pending";
 p.connection_readiness.checks.hdmi=false;
 for(const failed of [true,false]){
  if(!failed)p.connection_readiness.checks_age_ms=15000;
  const s=status(p,{enabled:false},"journal.idle",failed);
  assert.equal(s.title,"Waiting for a fresh status update");assert.equal(s.displayPending,false);
  assert.equal(s.canSwitch,false);assert.ok(s.rows.every(r=>r.state==="waiting"));
 }
 p.connection_readiness.checks_age_ms=0;p.snapshot.game_state="running";
 assert.equal(status(p,{enabled:false},"journal.idle").title,"Close the game to continue");
 p.snapshot.game_state="idle";
 assert.equal(status(p,{enabled:false},"journal.result_required").title,"Previous result needs acknowledgement");
});

test("unavailable Gaming session is distinct from audio or setup at every age",()=>{
 const p=sample();p.connection_readiness.stage="waiting_for_session";
 p.connection_readiness.code="connection.session_unavailable";
 p.connection_readiness.checks.session=false;p.connection_readiness.checks.audio=false;
 for(const age of [0,120001,360000]){
  p.connection_readiness.window_age_ms=age;
  const s=status(p,{enabled:false},"journal.idle");
  assert.equal(s.title,"Waiting for Gaming Mode");assert.equal(s.canSwitch,false);
 }
 p.connection_readiness.checks_age_ms=15000;
 assert.equal(status(p,{enabled:false},"journal.idle").title,"Waiting for a fresh status update");
});
test("automatic recovery refines pre-GPU copy without inventing readiness",()=>{
 const p=sample();p.connection_readiness.stage="waiting_for_pci";p.connection_readiness.checks.gpu=false;p.connection_readiness.checks.link=false;
 const automatic={enabled:true,stage:"settling",recovery:{schema_version:1,enabled:true,code:"automatic_recovery.enabled",decision_code:"automatic_recovery.settling"}};
 let s=status(p,automatic,"journal.idle");
 assert.equal(s.recoveryStage,"settling");assert.equal(s.title,"Preparing eGPU link recovery");
 assert.equal(s.rows[0].state,"waiting");assert.equal(s.rows[1].state,"waiting");assert.equal(s.phase,"checking");
 automatic.recovery.decision_code="automatic_recovery.started";s=status(p,automatic,"journal.idle");
 assert.equal(s.recoveryStage,"started");assert.equal(s.title,"Recovering eGPU link");
 automatic.recovery.decision_code="link_recovery.trained";s=status(p,automatic,"journal.idle");
 assert.equal(s.recoveryStage,"trained");assert.equal(s.title,"eGPU link recovered — waiting for GPU");
 assert.equal(s.rows[0].state,"waiting");assert.equal(s.rows[1].state,"waiting");
});
test("unknown recovery data and later readiness keep the conservative stage",()=>{
 const p=sample();p.connection_readiness.stage="waiting_for_pci";p.connection_readiness.checks.gpu=false;
 for(const recovery of [
  undefined,null,{},
  {schema_version:1,enabled:true,code:"automatic_recovery.enabled",decision_code:null},
  {schema_version:1,enabled:true,code:"automatic_recovery.enabled",decision_code:"automatic_recovery.unknown"},
  {schema_version:2,enabled:true,code:"automatic_recovery.enabled",decision_code:"automatic_recovery.started"},
  {schema_version:1,enabled:false,code:"automatic_recovery.enabled",decision_code:"automatic_recovery.started"},
  {schema_version:1,enabled:true,code:42,decision_code:"automatic_recovery.started"}
 ]){
  const s=status(p,{enabled:true,stage:"settling",recovery},"journal.idle");
  assert.equal(s.recoveryStage,undefined);assert.equal(s.title,"Waiting for eGPU detection");
 }
 p.connection_readiness.stage="waiting_for_link";p.connection_readiness.checks.gpu=true;p.connection_readiness.checks.link=false;
 const s=status(p,{enabled:true,stage:"settling",recovery:{decision_code:"link_recovery.trained"}},"journal.idle");
 assert.equal(s.recoveryStage,undefined);assert.equal(s.title,"Waiting for connection link");
});
test("player blockers remain prominent while recovery is observed",()=>{
 const p=sample();p.connection_readiness.stage="waiting_for_pci";p.connection_readiness.checks.gpu=false;
 const automatic={enabled:true,stage:"settling",recovery:{schema_version:1,enabled:true,code:"automatic_recovery.enabled",decision_code:"automatic_recovery.started"}};
 p.snapshot.game_state="running";
 let s=status(p,automatic,"journal.idle");
 assert.equal(s.recoveryStage,"started");assert.equal(s.title,"Close the game to continue");
 assert.equal(s.rows.find(row=>row.label==="No game running").state,"blocked");
 p.snapshot.game_state="idle";
 s=status(p,automatic,"journal.result_required");
 assert.equal(s.recoveryStage,"started");assert.equal(s.title,"Previous result needs acknowledgement");
 assert.equal(s.rows.at(-1).state,"blocked");
});

test("saved TV guidance follows verified HDMI waiting evidence and yields to blockers", () => {
  const p = sample();
  const c = p.connection_readiness;
  c.stage = "ready_display_pending";
  c.checks.hdmi = false;
  c.window_age_ms = 480000;
  const read = () => status(p, {enabled:true, stage:"waiting"}, "journal.idle");
  for (const [state, code, message] of [
    ["waiting", "saved_tv.awaiting_display", "Waiting for saved TV"],
    ["settled", "saved_tv.not_found", "Saved TV not found · Check HDMI"],
    ["unobservable", "saved_tv.display_scan_incomplete", "TV scan incomplete"],
    ["unobservable", "saved_tv.record_unreadable", "Saved TV profile unavailable"],
    ["settled", "saved_tv.identity_contradicted", "TV identity changed · Check HDMI"],
  ]) {
    p.saved_tv = {schema_version:1, searching:true, state, code};
    assert.equal(read().title, message);
    assert.equal(read().canSwitch, false);
    assert.equal(read().phase, "checking");
    assert.equal(read().rows.find(row=>row.label === "TV HDMI detected").state, "waiting");
  }
  p.snapshot.game_state = "running";
  assert.equal(read().title, "Close the game to continue");
  p.snapshot.game_state = "idle";
  assert.equal(status(p, null, "journal.busy").title, "Previous result needs acknowledgement");
  c.checks_age_ms = 15000;
  assert.equal(read().title, "Waiting for a fresh status update");
  c.checks_age_ms = 0;
  c.stage = "waiting_for_audio";
  c.checks.hdmi = true;
  c.window_age_ms = 10000;
  assert.equal(read().title, "Checking audio recovery");
  c.stage = "ready_idle";
  assert.equal(read().title, "Ready — waiting for automatic switch");
});

test("inconsistent saved TV readings cannot supply a diagnosis or claim a switch", () => {
  const p = sample();
  p.connection_readiness.stage = "ready_display_pending";
  p.connection_readiness.checks.hdmi = false;
  for (const delta of [{schema_version:2}, {searching:false}, {state:"ready"},
    {code:"saved_tv.ready"}, {code:"private display label"}]) {
    p.saved_tv = {schema_version:1, searching:true, state:"settled", code:"saved_tv.not_found", ...delta};
    const s = status(p, {enabled:false}, "journal.idle");
    assert.equal(s.title, "eGPU ready — waiting for TV HDMI");
    assert.equal(s.canSwitch, false);
  }
});
