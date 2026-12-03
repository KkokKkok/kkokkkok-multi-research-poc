// lib/cumulative.mjs with synthetic records and a stand-in for the lab's rule sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cumulativeApi } from '../lib/cumulative.mjs';

const clue=(id,unit,{text=null,regions=[{}]}={})=>({id,unit,textTargets:text?[text]:[],objectTargets:['gate'],category:'c',regions});
const RUNS={
  a:{id:'a',rules:{},clues:[clue('clue-0','country'),clue('clue-1','few',{text:'Synthetic Sign'}),clue('clue-2','city'),clue('clue-3','few')],
     combinations:[{type:'A2',unit:'point',clueIds:['clue-2','clue-3']}]},
  b:{id:'b',rules:{},clues:[clue('clue-0','few',{text:'SYNTHETIC  SIGN'}),clue('clue-1','country')]},
  c:{id:'c',rules:{},clues:[clue('clue-0','country')]},
};
const directory=mkdtempSync(join(tmpdir(),'kkok-cumulative-'));
for(const run of Object.values(RUNS))writeFileSync(join(directory,`${run.id}.json`),JSON.stringify(run));
test.after(()=>rmSync(directory,{recursive:true,force:true}));
const run=cumulativeApi({root:directory,runDirs:[directory],normalizeText:text=>String(text).toLowerCase().replace(/\s+/g,''),
  rules:{ruleOf:item=>({unit:item.unit,class:'x'}),allCombinations:record=>record.combinations??[],RULE_CLASSES:{x:'시각'}}});
// Synthetic positions: a and b a few metres apart, c far from both.
const answer=run({place:{lat:10,lon:20},photos:[{id:'a',lat:10.0001,lon:20,day:'2026-01-01'},{id:'b',lat:10.00012,lon:20,day:'2026-01-02'},{id:'c',lat:10.05,lon:20,day:'2026-01-03'}]});
const near=answer.groups.find(group=>group.photoIds.includes('a')),far=answer.groups.find(group=>group.photoIds.includes('c'));

test('a group lists, per photo, the clues that narrow the place',()=>{
  assert.deepEqual(near.photoIds,['a','b']);
  assert.deepEqual(near.photos.map(photo=>[photo.id,photo.clues.map(item=>item.clueId)]),[['a',['clue-1','clue-2','clue-3']],['b',['clue-0']]]);
  assert.deepEqual(far.photos,[{id:'c',clues:[]}]);
});
test('a clue in a combination within its photo carries the combination\'s strength',()=>{
  const [sign,part,other]=near.photos[0].clues;
  assert.deepEqual([sign.s,sign.unit,sign.combination],[0.6,'few',null]);
  assert.deepEqual([part.s,part.unit,part.combination],[1,'point','A2']);
  assert.deepEqual([other.s,other.unit,other.combination],[1,'point','A2']);
  assert.equal(near.L,Math.max(...near.photos.flatMap(photo=>photo.clues.map(item=>item.s))));
});
test('the same writing in two photos has one key and one label',()=>{
  const first=near.photos[0].clues[0],second=near.photos[1].clues[0];
  assert.equal(first.key,'text|syntheticsign');
  assert.equal(second.key,first.key);
  assert.equal(second.label,first.label);
  assert.equal(first.label,"'Synthetic Sign' 글자");
});
test('no position in the answer',()=>assert.ok(!/"(lat|lon)"/.test(JSON.stringify(answer))));
test('priority: the photos whose editing lowers the score most, their points adding up to the drop',()=>{
  const {SBefore,SAfter,photos}=answer.priority;
  assert.equal(SBefore,answer.score);
  assert.ok(SAfter<SBefore);
  assert.deepEqual(photos.map(photo=>photo.id).sort(),['a','b']);
  assert.equal(photos.reduce((sum,photo)=>sum+photo.reduction,0),SBefore-SAfter);
  assert.ok(near.photos.every(photo=>photo.clues.every(item=>item.editable)));
});
