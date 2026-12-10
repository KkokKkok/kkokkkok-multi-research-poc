// lib/group-analysis.mjs with synthetic records, a stand-in for the model and for Kakao Local.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupStore,groupWorker,analyseGroup,groupKey,LIMITS } from '../lib/group-analysis.mjs';
import { cumulativeApi } from '../lib/cumulative.mjs';
import { kakao } from '../lib/kakao.mjs';
import { membersOf,judged } from '../lib/map-check.mjs';

const RISK={point:'high',few:'medium',city:'low',country:'low'};
const normalizeText=text=>String(text).toUpperCase().replace(/[^\p{L}\p{N}]/gu,'');
const lab={ruleOf:clue=>({unit:clue.unit,class:clue.class,risk:RISK[clue.unit]}),sameText:(a,b)=>normalizeText(a)===normalizeText(b),normalizeText};
// One clue that names a chain, with its evidence record.
const chainPhoto=(id,name,extra={})=>({id,rules:{},clues:[{id:'clue-0',unit:'city',class:'chain',detail:`"${name}" 간판`,textTargets:[name],regions:[{}]}],
  evidence:[{id:'ev-0',key:`text|${normalizeText(name)}`,subject:'storefront',aspect:'text',text:name,clueIds:['clue-0'],regionIds:[]}],...extra});
const RUNS={a:chainPhoto('a','GS25'),b:chainPhoto('b','스타벅스'),c:chainPhoto('c','GS25')};
const JUDGEMENT='{"combinations":[{"type":"A1","evidenceIds":["E1","E2"],"unit":"few","reason":"편의점 체인과 카페 체인이 함께 있는 곳은 몇 곳으로 줄어듦"}]}';
const SPEC=JSON.stringify({clues:[
  {id:'E1@1',role:'place',label:'GS25 편의점',brand:'GS25',categoryGroup:'CS2',categoryIncludes:[],keyword:'편의점'},
  {id:'E2@2',role:'place',label:'스타벅스',brand:'스타벅스',categoryGroup:'CE7',categoryIncludes:[],keyword:'카페'}]});
// The model: the judgement prompt gets JUDGEMENT, the search-condition prompt SPEC. `asked` counts both.
const model=()=>{const asked={judgement:0,spec:0};return {asked,ask:async text=>{const spec=text.includes('Turn each clue into a search condition');asked[spec?'spec':'judgement']++;return {text:spec?SPEC:JUDGEMENT,raw:{responseModel:'stand-in',usage:null}};}};};
// Kakao: three GS25 in the area, far apart; only the one at the photos' position has a 스타벅스 next to it.
const CENTRE={lat:37.5,lon:127.0};
const SHOPS=[{id:'g1',name:'GS25 가짜1호점',category:'편의점',address:'서울 가구 가동',lat:37.5,lon:127.0},{id:'g2',name:'GS25 가짜2호점',category:'편의점',address:'서울 나구 나동',lat:37.56,lon:127.0},{id:'g3',name:'GS25 가짜3호점',category:'편의점',address:'서울 다구 다동',lat:37.62,lon:127.0}];
const fakeKakao=()=>{let calls=0;return {get calls(){return calls;},
  async area(name){calls++;return {name,lat:37.55,lon:127.0,depth:1};},
  async count(kind){calls++;return kind.brand==='GS25'?3:9;},
  async within(kind){calls++;return kind.brand==='GS25'?SHOPS:kind.brand==='스타벅스'?[{id:'s1',name:'스타벅스 가짜점',category:'카페',address:'서울 가구 가동',lat:37.5001,lon:127.0}]:[];},
  async around(kind,place){calls++;return kind.brand==='스타벅스'&&place.id==='g1'?[{id:'s1',name:'스타벅스 가짜점',category:'카페',address:'서울 가구 가동',lat:37.5001,lon:127.0,distanceM:11}]:[];}};};

const roots=[];
const fresh=()=>{const root=mkdtempSync(join(tmpdir(),'kkok-group-'));roots.push(root);return root;};
test.after(()=>{for(const root of roots)rmSync(root,{recursive:true,force:true});});
const files=directory=>readdirSync(directory).flatMap(name=>{const path=join(directory,name);return statSync(path).isDirectory()?files(path):[path];});

test('a group is judged once, its combination counted on the map, and nothing kept says where it is',async()=>{
  const root=fresh(),store=groupStore(root),{ask,asked}=model();
  const status=await analyseGroup({ids:['b','a'],centre:CENTRE,store,readRun:id=>RUNS[id],ask,kakaoFor:()=>fakeKakao(),lab});
  assert.deepEqual([status.state,status.combinations,status.map],['done',1,'checked']);
  assert.deepEqual(asked,{judgement:1,spec:LIMITS.specAsks});
  const result=store.read(['a','b'],'result.json'),check=store.read(['a','b'],'map-check.json');
  assert.deepEqual(result.ids,['a','b']);
  assert.deepEqual(result.combinations.map(combo=>[combo.type,combo.unit,combo.photos]),[['A1','few',[1,2]]]);
  // One place has both chains: the map makes it a point.
  // The combination, then every kind of place the photos show laid over each other.
  assert.deepEqual(check.combinations.map(combo=>[combo.kind,combo.verdict,combo.count,combo.unitBefore,combo.unitAfter]),[['combination','raised',1,'few','point'],['places','raised',1,'city','point']]);
  assert.ok(check.combinations[1].features.some(feature=>feature.role==='place'&&feature.label));
  const kept=files(store.base).map(path=>readFileSync(path,'utf8')).join('\n');
  assert.ok(!/"(lat|lon)"/.test(kept)&&!kept.includes('가짜1호점')&&!/(?<![:\d])37\.5/.test(kept));
});

test('the same prompt is not asked twice, and a group with nothing to combine is not asked at all',async()=>{
  const root=fresh(),store=groupStore(root),first=model();
  await analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>RUNS[id],ask:first.ask,kakaoFor:null,lab});
  // Other record ids, the same clues: the judgement kept for the prompt answers.
  const twins={x:{...RUNS.a,id:'x'},y:{...RUNS.b,id:'y'}},second=model();
  const status=await analyseGroup({ids:['x','y'],centre:CENTRE,store,readRun:id=>twins[id],ask:second.ask,kakaoFor:null,lab});
  assert.equal(second.asked.judgement,0);
  assert.deepEqual([status.combinations,status.map,store.read(['x','y'],'result.json').model.reused],[1,'no_key',true]);
  // a and c show the same sign: one piece of evidence, nothing to combine.
  const third=model(),same=await analyseGroup({ids:['a','c'],centre:CENTRE,store,readRun:id=>RUNS[id],ask:third.ask,kakaoFor:()=>fakeKakao(),lab});
  assert.deepEqual([third.asked.judgement,same.combinations,same.map],[0,0,'not_needed']);
});

test('the Kakao budget stops the count and the combination keeps the model\'s unit',async()=>{
  const root=fresh(),store=groupStore(root),{ask}=model();
  let sent=0;
  const fetcher=async url=>{sent++;const path=new URL(url).pathname;
    return {ok:true,json:async()=>path.endsWith('address.json')?{documents:[{address_type:'REGION',address_name:'서울',x:'127.0',y:'37.55',address:{region_2depth_name:'',region_3depth_name:''}}]}:{meta:{total_count:3,is_end:true},documents:[]}};};
  const status=await analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>RUNS[id],ask,kakaoFor:budget=>kakao({KAKAO_REST_API_KEY:'k'},{budget,fetcher}),lab,limits:{...LIMITS,kakaoGroupMax:2}});
  assert.equal(sent,2);
  assert.equal(status.map,'budget');
  const check=store.read(['a','b'],'map-check.json');
  assert.deepEqual([check.exhausted,check.kakaoCalls,check.combinations[0].verdict,check.combinations[0].unitAfter],[true,2,'budget','few']);
  assert.equal(store.kakaoUsed(new Date().toISOString().slice(0,10)),2);
  // The day's budget is used up as well: the next group is not counted at all.
  const next=await analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>RUNS[id],ask,kakaoFor:budget=>kakao({KAKAO_REST_API_KEY:'k'},{budget,fetcher}),lab,limits:{...LIMITS,kakaoDayMax:2}});
  assert.deepEqual([next.map,sent],['budget',2]);
});

test('a record without evidence is given it first; one that cannot be is a failure with a code',async()=>{
  const root=fresh(),store=groupStore(root),{ask}=model(),bare={...RUNS.a,evidence:undefined};
  const filled=[];
  const status=await analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>id==='a'?bare:RUNS[id],ensureEvidence:async id=>{filled.push(id);return RUNS[id];},ask,kakaoFor:null,lab});
  assert.deepEqual([filled,status.combinations,status.calls.model],[['a'],1,2]);
  await assert.rejects(analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>id==='a'?bare:RUNS[id],ask,kakaoFor:null,lab}),{groupCode:'no_evidence'});
  await assert.rejects(analyseGroup({ids:['a','zz'],centre:CENTRE,store,readRun:id=>RUNS[id],ask,kakaoFor:null,lab}),{groupCode:'record_missing'});
  await assert.rejects(analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>({...RUNS[id],service:{state:'processing'}}),ask,kakaoFor:null,lab}),{groupCode:'record_not_finished'});
});

test('the queue: pending until analysed, a failure is not retried at once, no credential asks nothing',async()=>{
  const root=fresh(),store=groupStore(root);
  let clock=Date.parse('2026-01-01T00:00:00Z'),attempts=0,fail=true;
  const worker=groupWorker({store,now:()=>clock,analyse:async()=>{attempts++;if(fail)throw Object.assign(new Error('x'),{groupCode:'no_model'});return {state:'done',combinations:0,map:'not_needed',calls:{model:0,kakao:0}};}});
  assert.equal(worker.request({ids:['a','b'],centre:CENTRE}),'pending');
  assert.equal(worker.request({ids:['b','a'],centre:CENTRE}),'pending');
  await worker.idle();
  assert.equal(attempts,1);
  assert.deepEqual(worker.lookup(['a','b']),{state:'failed',code:'no_model'});
  assert.equal(worker.request({ids:['a','b'],centre:CENTRE}),'failed');
  clock+=LIMITS.retryMs+1;fail=false;
  assert.equal(worker.request({ids:['a','b'],centre:CENTRE}),'pending');
  await worker.idle();
  // A done status without its result is not an analysis: it is asked for again.
  assert.deepEqual([attempts,worker.lookup(['a','b']).state],[2,'pending']);
  const off=groupWorker({store:groupStore(fresh()),available:false,analyse:async()=>{throw new Error('never');}});
  assert.equal(off.request({ids:['a','b'],centre:CENTRE}),'unavailable');
  assert.equal(groupKey(['b','a']),groupKey(['a','b']));
});

test('the score: a new group is pending in the first answer and carries its combination in the next',async()=>{
  const root=fresh(),store=groupStore(root),{ask}=model();
  const records={...RUNS,far:chainPhoto('far','올리브영')};
  const worker=groupWorker({store,analyse:job=>analyseGroup({...job,store,readRun:id=>records[id],ask,kakaoFor:()=>fakeKakao(),lab})});
  // cumulativeApi reads records from files.
  const directory=join(root,'runs');mkdirSync(directory);
  for(const record of Object.values(records))writeFileSync(join(directory,`${record.id}.json`),JSON.stringify(record));
  const score=cumulativeApi({root,runDirs:[directory],normalizeText,groupAnalysis:worker,rules:{ruleOf:lab.ruleOf,allCombinations:()=>[],RULE_CLASSES:{chain:'체인'}}});
  const body={place:{lat:37.5,lon:127.0},photos:[{id:'far',lat:37.6,lon:127.0,day:'2026-01-01'},{id:'b',lat:37.50001,lon:127.0,day:'2026-01-02'},{id:'a',lat:37.5,lon:127.0,day:'2026-01-03'}]};
  const first=score(body),group=first.groups.find(item=>item.photoIds.includes('a'));
  assert.deepEqual([group.crossStatus,group.analysed,group.cross.length],['pending',false,0]);
  assert.equal(first.groups.find(item=>item.photoIds.includes('far')).crossStatus,'single');
  assert.deepEqual(first.crossAnalysis,{done:0,pending:1,failed:0,unavailable:0});
  await worker.idle();
  const second=score(body),after=second.groups.find(item=>item.photoIds.includes('a'));
  assert.deepEqual([after.crossStatus,after.crossMap,after.analysed],['done','checked',true]);
  // The photos of the combination by their numbers in this request (b is photo 2, a is photo 3).
  assert.deepEqual(after.cross.map(combo=>[combo.type,combo.unit,combo.unitSource,combo.photos]),[['A1','point','map',[2,3]]]);
  assert.ok(after.LCross>after.L);
  assert.ok(second.withCross.score>=first.withCross.score);
  // The score against one photo by itself: nothing here is read as a position, and the parts add up.
  const sum=second.accumulation;
  assert.equal(sum.together,second.score);assert.equal(sum.alone.score+sum.added,second.score);assert.equal(sum.together+sum.cross,second.withCross.score);
  assert.ok(['a','b','far'].includes(sum.alone.photoId));
  assert.equal(sum.afterEdits.together,second.residual.S);assert.equal(sum.afterEdits.together+sum.afterEdits.cross,second.residual.SCross);
  assert.ok(!/"(lat|lon)"/.test(JSON.stringify(second)));
});

// Kakao with many branches: `pairs` GS25, a kilometre and more apart, each with a 스타벅스 next to it.
// `asked` counts the calls by kind.
const manyKakao=pairs=>{
  const gs=Array.from({length:pairs},(_,i)=>({id:`g${i}`,name:`GS25 가짜${i}호점`,category:'편의점',address:'서울 가구 가동',lat:37.5+i*0.02,lon:127.0}));
  const sb=gs.map((shop,i)=>({id:`s${i}`,name:`스타벅스 가짜${i}호점`,category:'카페',address:'서울 가구 가동',lat:shop.lat+0.0005,lon:127.0}));
  const asked={count:0,within:0,around:0};let calls=0;
  return {asked,get calls(){return calls;},
    async area(name){calls++;return {name,lat:37.55,lon:127.0,depth:1};},
    async count(kind){calls++;asked.count++;return kind.brand==='GS25'?gs.length:sb.length+1;},
    async within(kind){calls++;asked.within++;return kind.brand==='GS25'?gs:sb;},
    async around(){calls++;asked.around++;return [];}};
};
const askWith=spec=>async text=>({text:text.includes('Turn each clue into a search condition')?spec:JUDGEMENT,raw:{responseModel:'stand-in',usage:null}});

test('a further kind is listed once and laid over the places left, not asked for around each of them',async()=>{
  const store=groupStore(fresh()),api=manyKakao(8);
  await analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>RUNS[id],ask:askWith(SPEC),kakaoFor:()=>api,lab});
  // Both kinds listed once each; no call for any of the eight places.
  assert.deepEqual(api.asked,{count:2,within:2,around:0});
  assert.equal(store.read(['a','b'],'map-check.json').combinations[0].count,8);
});

test('more than a few places in an assumed area: an exact count widens the unit, an upper bound decides nothing',async()=>{
  const root=fresh(),store=groupStore(root);
  // Named chains only, nothing left unsearched: eight places in Seoul (assumed) are more than a few anywhere.
  // status.json is what the queue writes when a group is done.
  store.save(['a','b'],'status.json',await analyseGroup({ids:['a','b'],centre:CENTRE,store,readRun:id=>RUNS[id],ask:askWith(SPEC),kakaoFor:()=>manyKakao(8),lab}));
  const exact=store.read(['a','b'],'map-check.json').combinations[0];
  assert.deepEqual([exact.verdict,exact.count,exact.unitBefore,exact.unitAfter,exact.exact,exact.decided,exact.area.assumed],['lowered',8,'few','city',true,true,true]);
  // What a chain's clue says beyond its name (where in the photo the sign is) does not make the count of chains less exact.
  const beside=JSON.stringify({clues:JSON.parse(SPEC).clues.map((clue,i)=>i?clue:{...clue,unsearched:'간판 옆 벽화'})});
  const pair={p:{...RUNS.a,id:'p'},q:{...RUNS.b,id:'q'}};
  await analyseGroup({ids:['p','q'],centre:CENTRE,store,readRun:id=>pair[id],ask:askWith(beside),kakaoFor:()=>manyKakao(8),lab});
  const chains=store.read(['p','q'],'map-check.json').combinations[0];
  assert.deepEqual([chains.verdict,chains.unitAfter,chains.exact,chains.decided],['lowered','city',true,true]);
  // The same count when one member is a kind of place, not a chain, with a look the map cannot search: the model's unit stays.
  const loose=JSON.stringify({clues:JSON.parse(SPEC).clues.map((clue,i)=>i?clue:{...clue,label:'의류 매장',brand:null,categoryGroup:null,categoryIncludes:['의류'],keyword:'옷가게',unsearched:'간판 옆 벽화'})});
  const twins={x:{...RUNS.a,id:'x'},y:{...RUNS.b,id:'y'}};
  store.save(['x','y'],'status.json',await analyseGroup({ids:['x','y'],centre:CENTRE,store,readRun:id=>twins[id],ask:askWith(loose),kakaoFor:()=>manyKakao(8),lab}));
  const bound=store.read(['x','y'],'map-check.json').combinations[0];
  assert.deepEqual([bound.verdict,bound.count,bound.unitAfter,bound.exact,bound.decided],['kept',8,'few',false,false]);

  // In the score: the widened unit is the map's; the undecided one is the model's, with the count beside it.
  const directory=join(root,'runs');mkdirSync(directory);
  for(const record of [...Object.values(RUNS),...Object.values(twins)])writeFileSync(join(directory,`${record.id}.json`),JSON.stringify(record));
  const worker=groupWorker({store,analyse:async()=>{throw new Error('already analysed');}});
  const score=cumulativeApi({root,runDirs:[directory],normalizeText,groupAnalysis:worker,rules:{ruleOf:lab.ruleOf,allCombinations:()=>[],RULE_CLASSES:{chain:'체인'}}});
  const crossOf=ids=>score({place:{lat:37.5,lon:127.0},photos:ids.map((id,i)=>({id,lat:37.5,lon:127.0,day:`2026-01-0${i+1}`}))}).groups[0].cross[0];
  const widened=crossOf(['a','b']),held=crossOf(['x','y']);
  assert.deepEqual([widened.unit,widened.unitSource,widened.map.count,widened.map.decided,widened.map.areaAssumed],['city','map',8,true,true]);
  assert.deepEqual([held.unit,held.unitSource,held.map.count,held.map.decided],['few','model',8,false]);
  assert.deepEqual(widened.map.steps.map(step=>[step.count,step.skipped]),[[8,false],[8,false]]);
  assert.ok(!/"(lat|lon)"/.test(JSON.stringify([widened,held]))&&!JSON.stringify([widened,held]).includes('호점'));
});

test('writing no map can search is counted by the one kind of place its photo shows',()=>{
  const f=(evidenceId,photo,role,more={})=>({id:`${evidenceId}@${photo}`,evidenceId,photo,role,texts:[],brand:null,categoryGroup:null,categoryIncludes:[],keyword:null,sameAsHandled:false,...more});
  const address=f('E1',1,'none',{texts:['SHOP.EXAMPLE']}),shop=f('E2',1,'place',{label:'의류 매장',keyword:'옷가게',categoryIncludes:['의류']}),school=f('E3',2,'place',{label:'학교',categoryGroup:'SC4'});
  const members=membersOf([address,shop,school],['E1','E3']);
  assert.deepEqual(members.map(item=>[item.evidenceId,item.role,Boolean(item.standIn)]),[['E1','none',false],['E3','place',false],['E2','place',true]]);
  assert.equal(members[2].standsFor,'E1');
  // Two kinds of place in the photo: no telling which one the writing is on.
  const bank=f('E4',1,'place',{label:'은행',categoryGroup:'BK9'});
  assert.equal(membersOf([address,shop,bank,school],['E1','E3']).some(item=>item.standIn),false);
  // A kind found on every street does not stand in; nor does anything for a name already covered.
  const cafe=f('E5',1,'place',{label:'카페',categoryGroup:'CE7'});
  assert.equal(membersOf([address,cafe,school],['E1','E3']).some(item=>item.standIn),false);
  assert.equal(membersOf([{...address,sameAsHandled:true},shop,school],['E1','E3']).some(item=>item.standIn),false);
});

test('a count of a kind that stands in for writing never widens the unit',()=>{
  const school={evidenceId:'E2',role:'place',label:'학교',categoryGroup:'SC4',categoryIncludes:[],standIn:true,standsFor:'E1'},writing={evidenceId:'E1',role:'none',texts:['1-34']};
  const counted=count=>({verdict:'counted',count,spreadM:5000,area:{name:'합성구',assumed:false},usedKeys:[],absent:[],common:[]});
  const base={type:'other',evidenceIds:['E1','E3']};
  // 31 schools in the named area: with the school as a member of its own the unit would be the area's; standing in, it stays.
  assert.deepEqual([judged(base,[writing,{...school,standIn:false}],'few',counted(31))].map(x=>[x.unitAfter,x.decided,x.standInOnly]),[['city',true,false]]);
  assert.deepEqual([judged(base,[writing,school],'few',counted(31))].map(x=>[x.unitAfter,x.decided,x.verdict,x.standInOnly]),[['few',false,'kept',true]]);
  // One place of the kind: the writing is there or nowhere, so the unit narrows.
  assert.deepEqual([judged(base,[writing,school],'few',counted(1))].map(x=>[x.unitAfter,x.decided,x.verdict]),[['point',true,'raised']]);
});
