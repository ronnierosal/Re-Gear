import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

async function load(name) {
  const path = new URL(`../src/quick-access/expanded-command-center/${name}.ts`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
}

const { createRuntimeDetailPublisher } = await load("runtime-detail-source");
const { createRuntimeMenuSource } = await load("runtime-menu-source");

function reading(i, requests = []) {
  return {
    views: { egpu: `Reading ${i}`, display: null, diagnostics: null, "egpu-config": null },
    displayAction: { target: "tv", available: true, reason: "Ready", request: () => requests.push(i) },
    shutdown: { pending: false, available: false, reason: "Busy", message: `Progress ${i}`, request() {} },
  };
}

test("only the menu skips equivalent updates, while detail, progress and actions stay current", t => {
  const { source, publish } = createRuntimeDetailPublisher();
  const menu = createRuntimeMenuSource(source);
  const requests = [], updates = [], details = [];
  source.subscribe(() => details.push(source.read()));
  menu.subscribe(() => updates.push(menu.read()));
  assert.equal(menu.read(), null);

  for (let i = 1; i <= 100; i++) publish(reading(i, requests));
  t.diagnostic(`Menu notifications for 100 publications = ${updates.length}, detail updates = ${details.length}`);
  assert.equal(updates.length, 1);
  assert.equal(menu.read(), updates[0]);
  assert.deepEqual(menu.read(), {
    displayAction: { target: "tv", available: true, reason: "Ready" },
    shutdown: { pending: false, available: false, reason: "Busy" },
  });
  assert.equal(details.length, 100);
  assert.equal(details.at(-1).views.egpu, "Reading 100");
  assert.equal(details.at(-1).shutdown.message, "Progress 100");
  source.requestDisplayTarget();
  assert.deepEqual(requests, [100]);
  const disabled = reading(101, requests);
  disabled.displayAction.available = false;
  publish(disabled);
  source.requestDisplayTarget();
  assert.deepEqual(requests, [100]);
  assert.equal(updates.at(-1).displayAction.available, false);
});

test("every menu field, including pending and reasons, updates immediately on a reused payload", () => {
  const { source, publish } = createRuntimeDetailPublisher();
  const menu = createRuntimeMenuSource(source);
  const state = reading(1);
  const updates = [];
  menu.subscribe(() => updates.push(menu.read()));
  publish(state);
  for (const [action, field, value] of [
    ["displayAction", "target", "ally"], ["displayAction", "reason", "Waiting"],
    ["displayAction", "available", false], ["displayAction", "target", null],
    ["shutdown", "pending", true], ["shutdown", "reason", "Still checking"],
    ["shutdown", "available", true],
  ]) {
    const previous = menu.read();
    const count = updates.length;
    state[action][field] = value;
    publish(state);
    assert.equal(updates.length, count + 1);
    assert.equal(updates.at(-1)[action][field], value);
    assert.notEqual(previous[action][field], value);
    publish(state);
    assert.equal(updates.length, count + 1);
  }
  delete state.shutdown;
  publish(state);
  assert.equal(updates.at(-1).shutdown, undefined);
});

test("progress stays live and shutdown dispatch rechecks the latest owner", () => {
  const { source, publish } = createRuntimeDetailPublisher();
  const menu = createRuntimeMenuSource(source);
  const requests = [];
  const progress = [];
  source.subscribe(() => progress.push(source.read().shutdown.message));
  let notifications = 0;
  menu.subscribe(() => notifications++);
  for (const i of [1, 2, 3]) {
    const state = reading(i);
    state.shutdown.available = i !== 3;
    state.shutdown.request = () => requests.push(i);
    publish(state);
    if (i >= 2) source.requestShutdown();
  }
  assert.deepEqual(requests, [2]);
  assert.deepEqual(progress, ["Progress 1", "Progress 2", "Progress 3"]);
  assert.equal(notifications, 2);
  assert.equal(menu.read().shutdown.available, false);
});

test("reads, multiple subscribers, reopening and stop keep independent lifetimes", () => {
  const { source, publish, stop } = createRuntimeDetailPublisher();
  const menu = createRuntimeMenuSource(source);
  // An earlier reader must not consume a later listener's change.
  source.subscribe(() => menu.read());
  let a = 0, b = 0;
  const leave = menu.subscribe(() => a++);
  const close = menu.subscribe(() => b++);
  publish(reading(1));
  leave();
  publish(null);
  publish(null);
  assert.deepEqual([a, b], [1, 2]);
  assert.equal(menu.read(), null);
  close();
  publish(reading(2));
  assert.equal(menu.read().displayAction.target, "tv");
  menu.subscribe(() => b++);
  publish(reading(3));
  stop();
  publish(reading(4));
  assert.equal(menu.read(), null);
  assert.deepEqual([a, b], [1, 3]);
});
