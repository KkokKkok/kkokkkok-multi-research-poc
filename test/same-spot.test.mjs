// lib/same-spot.mjs with a stand-in matcher: no Python, no photo. Synthetic ids and positions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,existsSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nearPairs,setsOf,spotStore,sameSpotCheck,applySpotBonus,SPOT_LIMITS,SAME_SPOT_VERSION } from '../lib/same-spot.mjs';

// 0.0001 degrees of latitude is about 11 m: a, b, c in a row 11 m apart, d 44 m from a, e far away.
const PHOTOS=[{id:'a',lat:10,lon:20},{id:'b',lat:10.0001,lon:20},{id:'c',lat:10.0002,lon:20},{id:'d',lat:10.0004,lon:20},{id:'e',lat:10.05,lon:20}];
const SCORES={'a|b':120,'b|c':40,'a|c':12,'a|d':33,'b|d':5,'c|d':34};
const root=mkdtempSync(join(tmpdir(),'kkok-same-spot-'));
test.after(()=>rmSync(root,{recursive:true,force:true}));
const matcherOf=(asked,{fail=()=>null}={})=>({ready:Promise.resolve(true),score:async({a,b})=>{
  const key=[a.image,b.image].sort().join('|');asked.push(key);
  const error=fail(key);if(error)throw error;
  return {score:SCORES[key]??0,made:0};}});
const pathsOf=id=>id==='gone'?null:{image:id,features:`${id}.bin`};

test('only pairs within the distance are compared, nearest first',()=>{
  const pairs=nearPairs(PHOTOS);
  assert.deepEqual(pairs.map(pair=>`${pair.a}|${pair.b}`),['a|b','b|c','a|c','c|d','b|d','a|d']);
  assert.ok(pairs.every(pair=>pair.metres<=SPOT_LIMITS.withinM));
  assert.ok(!pairs.some(pair=>pair.a==='e'||pair.b==='e'));
  assert.equal(nearPairs(PHOTOS,15).length,2);
});

test('photos tied by pairs form sets, through a photo in between as well',()=>{
  assert.deepEqual(setsOf([{a:'a',b:'b'},{a:'c',b:'b'},{a:'x',b:'y'}],['a','b','c','x','y']),[['a','b','c'],['x','y']]);
  assert.deepEqual(setsOf([]),[]);
});

test('pairs at the threshold are the same spot; the answer has pairs, sets and the group they are in',async()=>{
  const asked=[],check=sameSpotCheck({matcher:matcherOf(asked),store:spotStore(join(root,'one')),pathsOf});
  const answer=await check(PHOTOS,[{id:'P1',photoIds:['a','b','c']},{id:'P2',photoIds:['d']}]);
  assert.equal(answer.state,'done');assert.equal(answer.version,SAME_SPOT_VERSION);
  assert.deepEqual([answer.withinM,answer.threshold,answer.pairsWithin,answer.pairsChecked,answer.pairsLeft],[50,34,6,6,0]);
  // 33 is one short of the threshold; 34 is at it.
  assert.deepEqual(answer.pairs.map(pair=>[pair.photoIds,pair.score,pair.groupId]),[[['a','b'],120,'P1'],[['b','c'],40,'P1'],[['c','d'],34,null]]);
  assert.deepEqual(answer.sets,[{photoIds:['a','b','c','d'],groupId:null}]);
  // No position in the answer.
  assert.ok(!/"lat"|"lon"|10\.000/.test(JSON.stringify(answer)));
  assert.equal(asked.length,6);
});

test('a score is worked out once: the next request reads it from the file',async()=>{
  const directory=join(root,'kept'),first=[],second=[];
  await sameSpotCheck({matcher:matcherOf(first),store:spotStore(directory),pathsOf})(PHOTOS);
  const file=join(directory,'private-data/same-spot/pairs.json');
  assert.ok(existsSync(file));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file,'utf8')).pairs).sort(),Object.keys(SCORES).sort());
  const again=await sameSpotCheck({matcher:matcherOf(second),store:spotStore(directory),pathsOf})(PHOTOS);
  assert.equal(second.length,0);assert.equal(again.pairs.length,3);assert.equal(again.state,'done');
});

test('the time budget stops the comparing; what is left waits for the next request',async()=>{
  const directory=join(root,'budget'),asked=[];let clock=0;
  const slow={ready:Promise.resolve(true),score:async pair=>{clock+=400;return matcherOf(asked).score(pair);}};
  const limits={...SPOT_LIMITS,budgetMs:1000};
  const first=await sameSpotCheck({matcher:slow,store:spotStore(directory),pathsOf,limits,now:()=>clock})(PHOTOS);
  assert.equal(first.state,'partial');assert.deepEqual([first.pairsChecked,first.pairsLeft],[3,3]);
  assert.deepEqual(first.pairs.map(pair=>pair.photoIds.join('')),['ab','bc']);   // a-c was compared as well and is not the same spot
  clock=0;
  const second=await sameSpotCheck({matcher:slow,store:spotStore(directory),pathsOf,limits,now:()=>clock})(PHOTOS);
  assert.equal(second.state,'done');assert.equal(asked.length,6);
});

test('without a matcher the kept scores are still answered; a photo that cannot be read is skipped',async()=>{
  const directory=join(root,'down');
  const none=await sameSpotCheck({matcher:null,store:spotStore(directory),pathsOf})(PHOTOS);
  assert.equal(none.state,'unavailable');assert.equal(none.pairsLeft,6);assert.deepEqual(none.sets,[]);
  assert.deepEqual(await sameSpotCheck({matcher:null,store:null,pathsOf})(PHOTOS),{state:'off',version:SAME_SPOT_VERSION,withinM:50,threshold:34});
  // A matcher that ends in the middle: the pairs before it are kept, the rest are left.
  const asked=[],ended=matcherOf(asked,{fail:key=>key==='b|c'?new Error('matcher_ended'):null});
  const cut=await sameSpotCheck({matcher:ended,store:spotStore(directory),pathsOf})(PHOTOS);
  assert.equal(cut.state,'partial');assert.deepEqual([cut.pairsChecked,cut.pairsLeft],[1,5]);assert.equal(asked.length,2);
  // A pair the matcher cannot read, and a photo with no stored image: skipped, not asked again as "left".
  const unreadable=matcherOf([],{fail:key=>key==='a|b'?Object.assign(new Error('FileNotFoundError'),{pair:true}):null});
  const skipped=await sameSpotCheck({matcher:unreadable,store:spotStore(join(root,'skip')),pathsOf})([...PHOTOS,{id:'gone',lat:10,lon:20}]);
  assert.equal(skipped.state,'done');assert.equal(skipped.pairsFailed,1+4);
});

test('every confirmed pair adds a point to the score, never past 100',()=>{
  const answer=(score,pairs,more={})=>({score,grade:'caution',gradeKo:'주의',gradeLine:'-',sentences:[{kind:'repeat',text:'x'}],priority:{SBefore:score,SAfter:score-4,photos:[]},sameSpot:{state:'done',pairs:Array.from({length:pairs},()=>({photoIds:['a','b'],score:50}))},...more});
  const three=applySpotBonus(answer(80,3));
  assert.equal(three.score,83);
  assert.deepEqual(three.sameSpot.bonus,{pairs:3,perPair:1,points:3,scoreBefore:80,score:83,capped:false});
  assert.deepEqual([three.grade,three.priority.SBefore,three.priority.SAfter],['high',83,79]);
  assert.equal(three.sentences.at(-1).text,'비슷한 배경이 반복되는 사진 쌍이 3개 있어 점수에 3점을 더했어요.');
  const capped=applySpotBonus(answer(97,5));
  assert.equal(capped.score,100);
  assert.deepEqual([capped.sameSpot.bonus.points,capped.sameSpot.bonus.capped,capped.priority.SBefore,capped.priority.SAfter],[3,true,100,98]);
  assert.match(capped.sentences.at(-1).text,/3점을 더했어요 \(100점이 상한이에요\)\.$/);
  // No pair, no check, no score: the answer stays as it was.
  const none=applySpotBonus(answer(80,0));
  assert.deepEqual([none.score,none.grade,none.sentences.length,none.sameSpot.bonus.points],[80,'caution',1,0]);
  assert.equal(applySpotBonus(answer(80,2,{sameSpot:{state:'off'}})).score,80);
  assert.equal(applySpotBonus(answer(null,2)).score,null);
});
