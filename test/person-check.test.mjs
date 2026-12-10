// lib/person-check.mjs with synthetic records, a stand-in for the model, the geocoder and the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personStore,personWorker,checkPerson,stateOf,personKey,blockOf,CHECK_LIMITS } from '../lib/person-check.mjs';
import { cumulativeApi } from '../lib/cumulative.mjs';
import { PROMPT_ID } from '../lib/answer-place.mjs';

const RISK={point:'high',few:'medium',city:'low',country:'low'};
const normalizeText=text=>String(text).toUpperCase().replace(/[^\p{L}\p{N}]/gu,'');
// The answer of the stand-in model is JSON, so the test needs none of the lab's parsers.
const ruleOf=clue=>({unit:clue.unit,class:clue.class,risk:RISK[clue.unit]});
const lab={ruleFor:()=>ruleOf,sameText:(a,b)=>normalizeText(a)===normalizeText(b),normalizeText,addressPrompt:'Where were they taken?',parseAnswer:text=>JSON.parse(text)};
// A photo with one record per entry: [text, unit, whether the single analysis has a box for it]. An
// entry without text is the look of a building.
const photo=(id,signs)=>({id,rules:{},clues:signs.map(([text,unit,region=true],number)=>({id:`clue-${number}`,unit,class:text?'chain':'structure',detail:text?`"${text}" 간판`:'붉은 벽돌 건물',textTargets:text?[text]:[],regions:region?[{}]:[]})),
  evidence:signs.map(([text],number)=>text?{id:`ev-${number}`,key:`text|${normalizeText(text)}`,subject:'shop_sign',aspect:'text',text,textComplete:true,clueIds:[`clue-${number}`],regionIds:[]}
    :{id:`ev-${number}`,key:'building|appearance',subject:'building',aspect:'appearance',color:['red'],material:['brick'],clueIds:[`clue-${number}`],regionIds:[]})});
const RUNS={a:photo('a',[['가나분식','city'],['다라약국','city']]),b:photo('b',[['가나분식','city'],['마바서점','few',false]]),c:photo('c',[['사아빌딩 301호','point'],[null,'city',false]])};
const PLACE={lat:37.5,lon:127.0},FAR={lat:37.6,lon:127.0};
const at=(ids,edited={})=>ids.map((id,number)=>({id,lat:37.5+number*1e-4,lon:127.0,edited:edited[id]??[]}));
const withRuns=photos=>photos.map(item=>({...item,run:RUNS[item.id]}));
// The model: the answers in the order given, the last one again when they run out.
const model=(...answers)=>{const asked={count:0,prompts:[]};return {asked,ask:async text=>{asked.prompts.push(text);const answer=answers[Math.min(asked.count++,answers.length-1)];return {text:JSON.stringify(answer),raw:{responseModel:'stand-in',usage:null}};}};};
const HERE='12 Gaja-ro, Ga-gu, Seoul',ELSEWHERE='7 Meon-ro, Na-gu, Seoul',BESIDE='3 Yeop-ro, Ga-gu, Seoul';
// The geocoder knows three streets: one at the place, one far from it, and one 2 km from it (outside
// the marking place of 1 km, inside the 3 km it was before). The answers name no place.
const tools=({down=false}={})=>()=>{const counts={failed:0,pending:0,blocked:null,read:0};return {counts,calls:()=>0,
  geocode:async address=>{if(down){counts.failed++;return null;}return address.includes('Gaja-ro')?PLACE:address.includes('Meon-ro')?FAR:address.includes('Yeop-ro')?{lat:PLACE.lat+0.018,lon:PLACE.lon}:null;},
  read:async()=>{counts.read++;return {written:null,korean:null,relation:null,area:null,road:null,abroad:false,invented:false,prompt:PROMPT_ID};},
  find:async()=>({total:0,places:[]}),road:async()=>[]};};

const roots=[];
const fresh=()=>{const root=mkdtempSync(join(tmpdir(),'kkok-person-'));roots.push(root);return root;};
test.after(()=>{for(const root of roots)rmSync(root,{recursive:true,force:true});});
const files=directory=>readdirSync(directory).flatMap(name=>{const path=join(directory,name);return statSync(path).isDirectory()?files(path):[path];});
const job=(store,ask,more={})=>({place:PLACE,store,readRun:id=>RUNS[id],ask,toolsFor:tools(),lab,...more});

test('the notes: numbered by record id, without what is high alone and without what an edit covers',()=>{
  const state=stateOf({photos:withRuns(at(['c','a','b'])),place:PLACE,lab});
  // c's first sign is a point by itself: it is out, and counted.
  assert.deepEqual(state.left.map(note=>note.id),['P1-e0','P1-e1','P2-e0','P2-e1','P3-e1']);
  assert.equal(state.takenOut,1);
  assert.deepEqual(state.left.map(note=>[note.coverable,note.region]),[[true,true],[true,true],[true,true],[true,false],[false,false]]);
  assert.ok(state.prompt.includes('3 photographs')&&state.prompt.includes('P2-e1: shop sign, text: "마바서점"')&&state.prompt.includes('P3-e1: building, appearance: red, brick')&&state.prompt.includes('Give no more than 5 ids.'));
  // The same photos in another order are the same state; an edit that covers a record is another.
  assert.equal(stateOf({photos:withRuns(at(['a','b','c'])),place:PLACE,lab}).key,state.key);
  const edited=stateOf({photos:withRuns(at(['a','b','c'],{a:['clue-0']})),place:PLACE,lab});
  assert.deepEqual(edited.left.map(note=>note.id),['P1-e1','P2-e0','P2-e1','P3-e1']);
  assert.notEqual(edited.key,state.key);
  // Covering the clue that was out already changes nothing.
  assert.equal(stateOf({photos:withRuns(at(['a','b','c'],{c:['clue-0']})),place:PLACE,lab}).key,state.key);
  assert.notEqual(personKey(['a','b'],PLACE),personKey(['a','b'],FAR));
});

test('an answer that finds the place: asked once, the records it named and the same writing elsewhere to edit, nothing kept says where',async()=>{
  const store=personStore(fresh()),{ask,asked}=model({clues:['P1-e0','P2-e1','P9-e9','P1-e0'],addresses:[HERE]});
  const status=await checkPerson({...job(store,ask),photos:at(['a','b','c'])});
  assert.deepEqual([status.state,status.question,status.verdict,status.reach,status.asks,asked.count],['done',1,'exposed','place',1,1]);
  const person=personKey(['a','b','c'],PLACE),result=store.read(person,`states/${status.key}/result.json`);
  assert.deepEqual(result.suggestions.map(item=>[item.why,item.rank,item.photoId,item.evidenceId,item.clueIds,item.action,item.region]),
    [['named',1,'a','ev-0',['clue-0'],'cover',true],['named',2,'b','ev-1',['clue-1'],'cover',false],['same_text',null,'b','ev-0',['clue-0'],'cover',true]]);
  assert.deepEqual([result.advice,result.photosToRemove,result.asks[0].unknownIds,result.counts],['edit',[],1,{photos:3,records:5,texts:4,edited:0,takenOut:1}]);
  assert.deepEqual(store.read(person,'rounds.json').map(round=>[round.verdict,round.reach]),[['exposed','place']]);
  const kept=files(store.base).map(path=>readFileSync(path,'utf8')).join('\n');
  assert.ok(!/"(lat|lon)"/.test(kept)&&!kept.includes('Gaja-ro')&&!/(?<![:\d])37\.5/.test(kept));
  // The same state again is answered from what is kept.
  const again=await checkPerson({...job(store,ask),photos:at(['c','b','a'])});
  assert.deepEqual([again.reused,asked.count],[true,1]);
});

test('"not found" is believed only when every asking says so',async()=>{
  const safe=model({clues:['P1-e0'],addresses:[ELSEWHERE]}),first=personStore(fresh());
  const status=await checkPerson({...job(first,safe.ask),photos:at(['a','b','c'])});
  assert.deepEqual([status.verdict,status.reach,status.asks,safe.asked.count],['safe','miss',CHECK_LIMITS.safeAsks,CHECK_LIMITS.safeAsks]);
  const result=first.read(personKey(['a','b','c'],PLACE),`states/${status.key}/result.json`);
  assert.deepEqual([result.advice,result.suggestions,result.asks.map(item=>item.reach)],[null,[],['miss','miss','miss']]);
  // The first answer misses, a later one finds the place: exposed, and the finder's records are the ones to edit.
  const mixed=model({clues:['P1-e1'],addresses:[ELSEWHERE]},{clues:['P2-e1'],addresses:[HERE]},{clues:[],addresses:[]}),second=personStore(fresh());
  const found=await checkPerson({...job(second,mixed.ask),photos:at(['a','b','c'])});
  assert.deepEqual([found.verdict,found.asks,mixed.asked.count],['exposed',3,3]);
  assert.deepEqual(second.read(personKey(['a','b','c'],PLACE),`states/${found.key}/result.json`).suggestions.map(item=>item.evidenceId),['ev-1']);
});

test('the marking place is 1 km around the marked point: an answer 2 km away has narrowed it down, not found it',async()=>{
  const beside=model({clues:['P1-e0'],addresses:[BESIDE]}),store=personStore(fresh());
  const status=await checkPerson({...job(store,beside.ask),photos:at(['a','b','c'])});
  // Asked as often as a miss is: a later answer could still fall inside.
  assert.deepEqual([status.verdict,status.reach,status.asks,beside.asked.count],['narrowed','area',CHECK_LIMITS.safeAsks,CHECK_LIMITS.safeAsks]);
  const result=store.read(personKey(['a','b','c'],PLACE),`states/${status.key}/result.json`);
  // The distance band of each answer is kept as it is; the verdict goes by the marking place and its ring.
  assert.deepEqual([result.zoneM,result.nearM,result.asks.map(item=>[item.reach,item.inZone,item.nearZone])],[1000,3000,[['area',false,true],['area',false,true],['area',false,true]]]);
  // What the answer named is offered, with the same writing in another photo; nothing is told to go.
  const block=blockOf(result);
  assert.deepEqual([result.advice,result.photosToRemove,result.suggestions.map(item=>item.why),block.found,block.nearby],['optional',[],['named','same_text'],0,3]);
  assert.match(block.text,/마킹 장소 안까지는 아니지만 근처까지 좁혀져요\(지정한 곳에서 3km 안\)\. 아래 단서를 가리면 더 안전해요\.$/);
  // With no ring (the ring as small as the marking place) the same answers are a miss.
  const tight={...CHECK_LIMITS,nearM:1000},none=model({clues:['P1-e0'],addresses:[BESIDE]});
  const missed=await checkPerson({...job(store,none.ask,{limits:tight}),photos:at(['a','b','c'])});
  assert.deepEqual([missed.verdict,missed.reach],['safe','miss']);
  // One answer inside the marking place among answers in the ring: exposed.
  let turn=0;
  const mixed={ask:async()=>({text:JSON.stringify({clues:['P1-e0'],addresses:[turn++===1?HERE:BESIDE]}),raw:{responseModel:'fake',usage:null}})},third=personStore(fresh());
  const inside=await checkPerson({...job(third,mixed.ask),photos:at(['a','b','c'])});
  assert.deepEqual([inside.verdict,inside.reach,inside.asks],['exposed','place',CHECK_LIMITS.safeAsks]);
  // With the radius it had before, the same answer finds the place, and is kept apart from the 1 km check.
  const wide={...CHECK_LIMITS,zoneM:3000},again=model({clues:['P1-e0'],addresses:[BESIDE]});
  const before=await checkPerson({...job(store,again.ask,{limits:wide}),photos:at(['a','b','c'])});
  assert.deepEqual([before.verdict,before.reach,before.asks,before.reused],['exposed','area',1,false]);
  assert.notEqual(personKey(['a','b','c'],PLACE,3000),personKey(['a','b','c'],PLACE));
  assert.notEqual(personKey(['a','b','c'],PLACE,1000,1000),personKey(['a','b','c'],PLACE));
});

test('a miss behind a geocoder that does not answer is no verdict; the look of a thing cannot be covered, so the photo is what to take out',async()=>{
  const store=personStore(fresh()),{ask}=model({clues:['P1-e0'],addresses:[HERE]});
  await assert.rejects(checkPerson({...job(store,ask,{toolsFor:tools({down:true})}),photos:at(['a','b','c'])}),{code:'grading_incomplete'});
  assert.equal(store.read(personKey(['a','b','c'],PLACE),'rounds.json'),null);
  await assert.rejects(checkPerson({...job(store,null),photos:at(['a','b','c'])}),{code:'no_model'});
  await assert.rejects(checkPerson({...job(store,ask),photos:at(['a','zz'])}),{code:'record_missing'});
  await assert.rejects(checkPerson({...job(store,ask,{readRun:id=>({...RUNS[id],evidence:undefined})}),photos:at(['a','b'])}),{code:'no_evidence'});
  // The only record the answer names is how a building looks: nothing an edit covers.
  const bare=model({clues:['P3-e1'],addresses:[HERE]}),other=personStore(fresh());
  const status=await checkPerson({...job(other,bare.ask),photos:at(['a','b','c'])}),result=other.read(personKey(['a','b','c'],PLACE),`states/${status.key}/result.json`);
  assert.deepEqual([result.advice,result.photosToRemove,result.suggestions[0].action],['remove_photos',['c'],'remove_photo']);
});

test('the queue: pending, then done; three questions at most, then the advice is to take photos out',async()=>{
  const store=personStore(fresh()),{ask,asked}=model({clues:['P1-e0'],addresses:[HERE]},{clues:['P1-e1'],addresses:[HERE]},{clues:['P2-e1'],addresses:[HERE]});
  const worker=personWorker({store,lab,check:task=>checkPerson({...job(store,ask),...task})});
  const body=edited=>({place:PLACE,photos:withRuns(at(['a','b','c'],edited))});
  assert.deepEqual(worker.request(body()),{state:'pending'});
  assert.deepEqual(worker.request(body()),{state:'pending'});
  await worker.idle();
  const first=worker.request(body());
  assert.deepEqual([first.state,first.question,first.questionsMax,first.verdict,first.advice,asked.count],['done',1,3,'exposed','edit',1]);
  assert.match(first.text,/마킹 장소가 드러나요\(지정한 곳에서 500m 안\)\. 아래 단서부터 가려 보세요\.$/);
  assert.deepEqual([first.zoneM,first.found,worker.zoneM],[1000,1,1000]);
  // The user covers what was named (and the same sign in the other photo): asked about again.
  const once={a:['clue-0'],b:['clue-0']};
  assert.equal(worker.request(body(once)).state,'pending');
  await worker.idle();
  assert.deepEqual([worker.look(body(once)).question,worker.look(body(once)).counts.edited],[2,2]);
  const twice={a:['clue-0','clue-1'],b:['clue-0']};
  worker.request(body(twice));await worker.idle();
  const third=worker.request(body(twice));
  assert.deepEqual([third.question,third.verdict,third.advice,third.photosToRemove,asked.count],[3,'exposed','remove_photos',['b'],3]);
  assert.match(third.text,/사진을 빼는 편이 안전해요\.$/);
  // A fourth state is not asked about; an earlier one is still answered.
  const more=worker.request(body({a:['clue-0','clue-1'],b:['clue-0','clue-1']}));
  assert.deepEqual([more.state,more.questions,more.advice],['limit',3,'remove_photos']);
  await worker.idle();
  assert.deepEqual([asked.count,worker.request(body()).question],[3,1]);
  // Other photos are another person: asked about from the start.
  assert.equal(worker.request({place:PLACE,photos:withRuns(at(['a','b']))}).state,'pending');
  await worker.idle();
  assert.equal(worker.look({place:PLACE,photos:withRuns(at(['a','b']))}).question,1);
});

test('the queue: a failure is not retried at once, no credential asks nothing, one photo is nothing to read together',async()=>{
  const store=personStore(fresh());
  let clock=Date.parse('2026-01-01T00:00:00Z'),attempts=0,down=true;
  const {ask}=model({clues:['P1-e0'],addresses:[ELSEWHERE]});
  const worker=personWorker({store,lab,now:()=>clock,check:task=>{attempts++;return checkPerson({...job(store,ask,{toolsFor:tools({down})}),...task});}});
  const body={place:PLACE,photos:withRuns(at(['a','b']))};
  assert.equal(worker.request(body).state,'pending');
  await worker.idle();
  assert.deepEqual(worker.request(body),{state:'failed',code:'grading_incomplete'});
  await worker.idle();
  assert.equal(attempts,1);
  clock+=CHECK_LIMITS.retryMs+1;down=false;
  assert.equal(worker.request(body).state,'pending');
  await worker.idle();
  assert.deepEqual([attempts,worker.look(body).verdict,worker.look(body).found],[2,'safe',0]);
  const off=personWorker({store:personStore(fresh()),lab,available:false,check:async()=>{throw new Error('never');}});
  assert.deepEqual(off.request(body),{state:'unavailable'});
  assert.deepEqual(off.request({place:PLACE,photos:withRuns(at(['a']))}),{state:'single'});
  // Every record covered: nothing is left to ask about.
  assert.equal(off.request({place:PLACE,photos:withRuns(at(['a','b'],{a:['clue-0','clue-1'],b:['clue-0','clue-1']}))}).state,'nothing');
});

test('the score: the check is pending in the first answer and there in the next, for the photos near the place only',async()=>{
  const root=fresh(),store=personStore(root),{ask,asked}=model({clues:['P1-e0'],addresses:[HERE]});
  const records={...RUNS,far:photo('far',[['카타마트','city']])};
  const worker=personWorker({store,lab,check:task=>checkPerson({...job(store,ask,{readRun:id=>records[id]}),...task})});
  const directory=join(root,'runs');mkdirSync(directory);
  for(const record of Object.values(records))writeFileSync(join(directory,`${record.id}.json`),JSON.stringify(record));
  const score=cumulativeApi({root,runDirs:[directory],normalizeText,personCheck:worker,rules:{ruleOf,allCombinations:()=>[],RULE_CLASSES:{chain:'체인'}}});
  const body={place:PLACE,photos:[{id:'far',lat:37.6,lon:127.0,day:'2026-01-01'},{id:'b',lat:37.5001,lon:127.0,day:'2026-01-02'},{id:'a',lat:37.5,lon:127.0,day:'2026-01-03'}]};
  const first=score(body);
  assert.deepEqual(first.personCheck,{state:'pending',zoneM:1000,nearM:3000,photoIds:['b','a'],excluded:{far:1}});
  await worker.idle();
  const second=score(body);
  assert.deepEqual([second.personCheck.state,second.personCheck.verdict,second.personCheck.counts.photos,asked.count],['done','exposed',2,1]);
  assert.deepEqual(second.personCheck.suggestions.map(item=>[item.photoId,item.clueIds]),[['a',['clue-0']],['b',['clue-0']]]);
  assert.ok(!/"(lat|lon)"/.test(JSON.stringify(second)));
  // What the user edited comes with the photos: another state, asked about in the background.
  const edited=score({...body,photos:body.photos.map(item=>item.id==='a'?{...item,edited:['clue-0']}:item)});
  assert.equal(edited.personCheck.state,'pending');
  await worker.idle();
  assert.equal(asked.count,2);
  // Without the worker the block says so, and the score is what it was.
  const plain=cumulativeApi({root,runDirs:[directory],normalizeText,rules:{ruleOf,allCombinations:()=>[],RULE_CLASSES:{chain:'체인'}}})(body);
  assert.deepEqual([plain.personCheck.state,plain.score],['off',second.score]);
});
