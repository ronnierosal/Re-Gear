import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const root = new URL('../src/quick-access/expanded-command-center/', import.meta.url);
const projectionSource = readFileSync(new URL('test-build-actions.ts', root), 'utf8')
  .replace(/^import .*?;\r?\n/gm, '');
const compiled = ts.transpileModule(projectionSource, {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const projection = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const nativeSource = readFileSync(new URL('native.tsx', root), 'utf8');

const input = {
  quick:[{id:'disconnect',title:'Safe Disconnect',value:'Unavailable',detail:'No current observation',tone:'unavailable'}],
  egpu:[{id:'link',title:'Connection Link',value:'Unavailable',detail:'No current observation',tone:'unavailable'}],
};

test('live eGPU actions do not inherit an unavailable overview reading as their action gate', () => {
  const view = projection.testBuildTiles(input);
  assert.deepEqual(view.egpu.map(tile=>tile.id), ['switch-handheld','disconnect','resolution','egpu','disconnect-sleep','disconnect-shutdown']);
  assert.equal(view.egpu[0].title,'Switch to Handheld');
  assert.equal(view.egpu[2].value,'Unavailable');
  assert.equal(view.egpu[3].title,'eGPU Status');
  for(const id of ['disconnect','disconnect-shutdown']){
    const tile=view.egpu.find(item=>item.id===id);
    assert.equal(tile.value,'Guarded');
    assert.equal(tile.tone,'warning');
    assert.match(tile.detail,/evaluate current teardown conditions/);
  }
  const connectedSleep=view.egpu.find(item=>item.id==='disconnect-sleep');
  assert.equal(connectedSleep.title,'Disconnect eGPU & Sleep');
  assert.match(connectedSleep.detail,/verified absence/);
  assert.equal(view.quick[0].value,'Guarded');
  assert.equal(view.egpu.find(item=>item.id==='disconnect-shutdown').title,'Disconnect eGPU & Shut Down');
});

test('native adapter projects one guarded display target and only Resolution is fixed unavailable', () => {
  assert.match(nativeSource,/displayTargetActionTile\(runtimeState\?\.displayAction\)/);
  assert.match(nativeSource,/tile\.id==="display-target"\)\{runtimeDetails\?\.requestDisplayTarget\(\);return true;\}/);
  assert.match(nativeSource,/if\(tile\.id==="disconnect-sleep"\)\{disconnect\("sleep"\);return true;\}/);
  assert.match(nativeSource,/if\(tile\.id==="disconnect-shutdown"\)\{disconnect\("shutdown"\);return true;\}/);
  assert.match(nativeSource,/tile\.id==="switch-handheld"\?displayTarget:tile/);
  assert.deepEqual(projection.unavailableTestActions,{"switch-handheld":"Display integration pending",resolution:"Display integration pending"});
});

test('runtime updates reuse the action view only for the same tile snapshot', t => {
  const source = Object.freeze({
    ...input,
    egpu: [{ ...input.egpu[0], value: 'Link up', detail: 'Current' }],
  });
  const views = new Set(Array.from({ length: 100 }, () => projection.testBuildTiles(source)));
  t.diagnostic(`Action views for 100 reads of one tile snapshot = ${views.size}`);
  assert.equal(views.size, 1);
  const [current] = views;
  const status = view => view.egpu.find(tile => tile.id === 'egpu');
  assert.equal(status(current).value, 'Link up');

  const expired = projection.testBuildTiles(input);
  assert.equal(status(expired).value, 'Unavailable');
  assert.doesNotMatch(status(expired).detail, /Link up/);
  assert.equal(expired.quick[0].value, 'Guarded');
  assert.equal(projection.testBuildTiles(source), current);

  const recovered = projection.testBuildTiles({
    ...source,
    egpu: [{ ...source.egpu[0], detail: 'Reconnected' }],
  });
  assert.match(status(recovered).detail, /Reconnected/);
  assert.doesNotMatch(status(current).detail, /Reconnected/);
  assert.equal(status(expired).value, 'Unavailable');
});
