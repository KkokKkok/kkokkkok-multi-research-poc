import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conditionsOf,searcher,overlay,areaEvidence,weightOfDays,nameable,nameUnit,nameFeaturesOf,MISSING_Q,NAME_LIST_MAX } from '../lib/candidate-search.mjs';
import { metres } from '../lib/kakao.mjs';

// A small town: positions in metres east and north of a corner.
const ORIGIN={lat:37.5,lon:127},DEG=111195;
const at=(east,north)=>({lat:ORIGIN.lat+north/DEG,lon:ORIGIN.lon+east/(DEG*Math.cos(ORIGIN.lat*Math.PI/180))});
const kind=(label,fields={})=>({role:'place',label,brand:null,categoryGroup:null,keyword:null,categoryIncludes:[],...fields});
const SCHOOL=kind('학교',{categoryGroup:'SC4'}),PHARMACY=kind('약국',{categoryGroup:'PM9'}),CHAIN=kind('체인',{brand:'체인'}),CAFE=kind('카페',{categoryGroup:'CE7'}),CHURCH=kind('교회',{keyword:'교회'});
// places: {label: [[east, north], ...]}; counts: what the map reports before listing (default: the list's length).
function fakeMap(places,{counts={},areas={}}={}){
  let id=0,calls=0;
  const lists=Object.fromEntries(Object.entries(places).map(([label,spots])=>[label,spots.map(([east,north,address='서울 가구 나동 1'])=>({id:String(++id),name:label,category:label,address,...at(east,north)}))]));
  const inside=(place,[west,south,east,north])=>place.lon>=west&&place.lon<=east&&place.lat>=south&&place.lat<=north;
  return {
    get calls(){return calls;},asked:[],
    async area(name){calls++;return areas[name]??null;},
    async count(feature,box){calls++;return counts[feature.label]??lists[feature.label].filter(place=>inside(place,box)).length;},
    async within(feature,box){calls++;this.asked.push(`within ${feature.label}`);return lists[feature.label].filter(place=>inside(place,box));},
    async around(feature,place,radiusM){calls++;this.asked.push(`around ${feature.label}`);return lists[feature.label].filter(other=>metres(other,place)<=radiusM);},
  };
}
const SEOUL={name:'서울',...at(5000,5000),depth:1},REGION={assumed:true,name:'서울',areas:[],box:[126,37,128,38],inRegion:()=>true};

test('conditions: the same kind once, common kinds apart, area names once',()=>{
  const {areas,kinds,common}=conditionsOf([SCHOOL,{...SCHOOL,label:'초등학교'},CAFE,CHAIN,{role:'area',areaName:'서울 가구'},{role:'area',areaName:'서울 가구'},{role:'none'}]);
  assert.deepEqual(kinds.map(item=>item.label),['학교','체인']);
  assert.deepEqual(common.map(item=>item.label),['카페']);
  assert.deepEqual(areas,['서울 가구']);
});

test('region: the default city when nothing is named, and marked as assumed',async()=>{
  const search=searcher({api:fakeMap({},{areas:{'서울':SEOUL}})}),region=await search.regionOf([]);
  assert.equal(region.assumed,true);
  assert.equal(region.name,'서울');
  assert.deepEqual(region.areas,[]);
  assert.equal(region.inRegion({address:'서울 가구 나동 1'}),true);
  assert.equal(region.inRegion({address:'경기 다시 1'}),false);
  // A city that a photo names is no assumption, and still the whole city.
  const named=await search.regionOf(['서울']);
  assert.equal(named.assumed,false);
  assert.deepEqual(named.areas,[]);
});

test('region: a named neighbourhood with the living radius around it; the district that holds it adds nothing',async()=>{
  const district={name:'서울 가구',...at(6000,6000),depth:2},neighbourhood={name:'서울 가구 나동',...at(5000,5000),depth:3};
  const search=searcher({api:fakeMap({},{areas:{'서울':SEOUL,'가구':district,'나동':neighbourhood}})}),region=await search.regionOf(['가구','나동','없는동']);
  assert.equal(region.assumed,false);
  assert.equal(region.name,'서울 가구 나동');
  assert.deepEqual(region.areas.map(item=>[item.name,item.radiusM]),[['서울 가구',3500],['서울 가구 나동',1000]]);
  // 1km of neighbourhood and 3km of living radius on each side.
  const [west,south,east,north]=region.box;
  assert.ok(Math.abs(metres({lat:south,lon:neighbourhood.lon},{lat:north,lon:neighbourhood.lon})-8000)<5);
  assert.ok(Math.abs(metres({lat:neighbourhood.lat,lon:west},{lat:neighbourhood.lat,lon:east})-8000)<5);
  assert.equal(region.inRegion({address:'경기 다시 1'}),true);
});

test('candidates: the places of every kind, and a kind missing next to a place halves it',async()=>{
  // Three schools and four pharmacies; only the first of each stand next to each other.
  const api=fakeMap({'학교':[[0,0],[3000,0],[6000,0]],'약국':[[100,0],[1000,1000],[2000,2000],[4000,4000]]});
  const found=await searcher({api}).candidatesOf([PHARMACY,SCHOOL],REGION);
  assert.equal(found.status,'listed');
  assert.deepEqual(found.listedKinds,['학교','약국']);
  assert.equal(found.listed,7);
  // One place with both (the school and the pharmacy next to it are one candidate), five with one.
  assert.deepEqual(found.candidates.map(item=>[item.q,item.places]),[[1,2],...Array(5).fill([MISSING_Q,1])]);
  assert.ok(metres(found.candidates[0],at(50,0))<1);
  // Both kinds were listed once and joined here: nothing was asked around each place.
  assert.deepEqual(api.asked,['within 학교','within 약국']);
});

test('candidates: a kind too many to list is looked for around the few places of the rare one',async()=>{
  const api=fakeMap({'체인':[[0,0],[3000,0]],'학교':[[150,0]]},{counts:{'학교':5000}});
  const found=await searcher({api}).candidatesOf([SCHOOL,CHAIN],REGION);
  assert.deepEqual(found.listedKinds,['체인']);
  assert.deepEqual(found.checked,['학교']);
  assert.deepEqual(found.candidates.map(item=>item.q),[1,MISSING_Q]);
  assert.deepEqual(api.asked,['within 체인','around 학교','around 학교']);
  // With more places of the rare kind than aroundMax it is left unchecked, and takes nothing away.
  const many=await searcher({api:fakeMap({'체인':[[0,0],[3000,0]],'학교':[[150,0]]},{counts:{'학교':5000}}),aroundMax:1}).candidatesOf([SCHOOL,CHAIN],REGION);
  assert.deepEqual(many.unchecked,['학교']);
  assert.deepEqual(many.candidates.map(item=>item.q),[1,1]);
});

test('candidates: nothing a map lists, and a kind that is everywhere',async()=>{
  const search=searcher({api:fakeMap({'학교':[[0,0]]},{counts:{'학교':5000}})});
  assert.equal((await search.candidatesOf([],REGION)).status,'no_kinds');
  const everywhere=await search.candidatesOf([SCHOOL],REGION);
  assert.equal(everywhere.status,'everywhere');
  assert.deepEqual(everywhere.candidates,[]);
});

test('candidates: a kind the region has no place of takes nothing away',async()=>{
  // No branch of the chain anywhere: the schools are not weakened for it.
  const api=fakeMap({'체인':[],'학교':[[0,0],[3000,0]]});
  const found=await searcher({api}).candidatesOf([SCHOOL,CHAIN],REGION);
  assert.deepEqual(found.listedKinds,['학교']);
  assert.deepEqual(found.absent,['체인']);
  assert.deepEqual(found.candidates.map(item=>item.q),[1,1]);
  // Two kinds that are nowhere next to each other: every place of either lacks one condition.
  const apart=await searcher({api:fakeMap({'학교':[[0,0],[3000,0]],'교회':[[9000,9000]]})}).candidatesOf([SCHOOL,CHURCH],REGION);
  assert.deepEqual(apart.candidates.map(item=>item.q),[MISSING_Q,MISSING_Q,MISSING_Q]);
  // None of its kinds: no candidates, and said so.
  const none=await searcher({api:fakeMap({'체인':[]})}).candidatesOf([CHAIN],REGION);
  assert.equal(none.status,'absent');
  assert.deepEqual(none.candidates,[]);
});

test('candidates: places next to each other are one, and the group\'s own area is one more condition',async()=>{
  const neighbourhood={name:'서울 가구 나동',...at(0,0),depth:3};
  const api=fakeMap({'교회':[[0,0],[150,0],[5000,0]]},{areas:{'나동':neighbourhood}});
  const found=await searcher({api}).candidatesOf([CHURCH],REGION,{ownAreas:['나동']});
  assert.deepEqual(found.candidates.map(item=>[item.places,item.q]),[[2,1],[1,MISSING_Q]]);
  assert.ok(metres(found.candidates[0],at(75,0))<1);
});

test('a kind is counted and listed once, whichever group asks',async()=>{
  const api=fakeMap({'학교':[[0,0]],'교회':[[100,0]]}),search=searcher({api});
  await search.candidatesOf([SCHOOL,CHURCH],REGION);
  const before=api.calls;
  await search.candidatesOf([CHURCH,SCHOOL],REGION);
  await search.candidatesOf([SCHOOL],REGION);
  assert.equal(api.calls,before);
});

test('names: long enough to look for, and the unit a count stands for',()=>{
  assert.deepEqual(['가나','가 나','abc','A.B.C'].map(nameable),[true,true,true,true]);
  // A number with one letter, a chain written with digits, one syllable, nothing.
  assert.deepEqual(['103동','GS25','약','24',null].map(nameable),[false,false,false,false,false]);
  assert.deepEqual([null,0,1,5,6].map(nameUnit),['city',null,'point','few','city']);
});

test('names: the records add the lettering of signs the question gave no name for',()=>{
  const entry=(id,photo,texts,extra={})=>({id:`${id}@${photo}`,evidenceId:id,photo,item:{key:`text|${texts[0]}`,isText:true,texts,unit:'city',class:'regional',...extra}});
  const asked=[entry('E1',1,['가나슈퍼']),entry('E2',1,['체인']),entry('E3',1,['서울 가구']),entry('E4',2,['다라','다라마 의원']),entry('E5',2,['24시']),entry('E6',2,['오늘도 여기']),
    entry('E7',2,['바사 식당']),entry('R1',2,['아자 약국'],{read:{complete:true,on:'sign'}}),{id:'E8@2',evidenceId:'E8',photo:2,item:{key:'building|appearance',isText:false,texts:[]}}];
  const feature=(id,fields)=>({id,role:'none',brand:null,sameAsHandled:false,...fields});
  const features=[feature('E1@1',{role:'place',categoryGroup:'MT1'}),feature('E2@1',{role:'place',brand:'체인'}),feature('E3@1',{role:'area',areaName:'서울 가구'}),feature('E4@2',{}),feature('E5@2',{}),feature('E6@2',{}),
    feature('E7@2',{sameAsHandled:true}),feature('R1@2',{})];
  const subjects={E1:'shop_sign',E2:'shop_sign',E3:'building_sign',E4:'building_sign',E5:'shop_sign',E6:'overlay',E7:'shop_sign',R1:'shop_sign',E8:'building'};
  const added=nameFeaturesOf(asked,features,item=>({subject:subjects[item.evidenceId],complete:item.evidenceId!=='E4'}));
  // E1: the question gave the kind only. E4: a piece of a name, its longest reading.
  // Not E2 (named by the question), E3 (an area), E5 (no name), E6 (a caption), E7 (a handled name
  // read again), R1 (read off the photo afterwards: the question's to judge), E8 (no text).
  assert.deepEqual(added.map(item=>[item.id,item.brand,item.photo,item.complete,item.fromRecord,item.role]),[['E1@1#name','가나슈퍼',1,true,true,'place'],['E4@2#name','다라마 의원',2,false,true,'place']]);
  // A clue whose record is not found adds nothing.
  assert.deepEqual(nameFeaturesOf(asked,features,()=>null),[]);
});

test('names: counted in the region and in the whole country',async()=>{
  const SHOP=kind('가나슈퍼',{brand:'가나슈퍼'}),WORD=kind('부동산',{brand:'부동산'}),GONE=kind('없는집',{brand:'없는집'});
  // One 가나슈퍼 here (two entries of one shop next to each other), two more 200 km to the east.
  const api=fakeMap({'가나슈퍼':[[0,0],[50,0],[200000,0],[200000,5000]],'부동산':[[0,0]],'없는집':[]},{counts:{'부동산':NAME_LIST_MAX+1}}),search=searcher({api});
  const shop=await search.nameOf(SHOP,REGION);
  assert.deepEqual([shop.region.places,shop.country.places,shop.unitInRegion,shop.unitAlone],[1,3,'point','few']);
  assert.equal(shop.region.spots.length,1);
  // More than one query lists: a word, not counted further, and the country is not asked.
  const before=api.calls,word=await search.nameOf(WORD,REGION);
  assert.deepEqual([word.region.places,word.country,word.unitInRegion,word.unitAlone,api.calls-before],[null,null,'city','city',1]);
  // Not on the map as it was read: no unit.
  const gone=await search.nameOf(GONE,REGION);
  assert.deepEqual([gone.region.places,gone.country,gone.unitInRegion,gone.unitAlone],[0,null,null,null]);
  // Asked once, whichever group asks.
  const settled=api.calls;
  await search.nameOf(SHOP,REGION);
  assert.equal(api.calls,settled);
});

const group=(id,spots,extra={})=>({id,weight:1,candidates:spots.map(([east,north,q=1])=>({...at(east,north),q})),...extra});
const HOME={id:'home',...at(10000,10000)};
const graded=(evidence,options={})=>overlay(evidence,{registered:[HOME],...options}).places[0];

test('overlay: one group alone, N candidates far apart are N discs of 500m',()=>{
  const one=graded([group('a',[[10300,10000]])]);
  assert.equal(one.searchRadiusM,500);
  assert.equal(one.verdict.key,'found');
  assert.equal(one.support,1);
  // The place 800m from the only candidate: everything within 1km is as likely.
  assert.equal(graded([group('a',[[10800,10000]])]).searchRadiusM,1000);
  const three=graded([group('a',[[10300,10000],[30000,10000],[10000,40000]])]);
  assert.ok(Math.abs(three.searchRadiusM-500*Math.sqrt(3))<15);
  assert.equal(three.verdict.key,'near');
  assert.equal(three.searchRegions,3);
  const five=graded([group('a',[[10300,10000],[30000,10000],[10000,40000],[40000,40000],[50000,10000]])]);
  assert.ok(Math.abs(five.searchRadiusM-500*Math.sqrt(5))<15);
  assert.equal(five.verdict.key,'area');
});

test('overlay: two groups that meet in one spot leave that spot, whatever each leaves alone',()=>{
  const a=group('a',[[10200,10000],[30000,10000],[10000,40000],[40000,40000],[50000,10000]]),b=group('b',[[9800,10000],[30000,30000],[20000,45000],[45000,20000],[50000,50000]]);
  assert.equal(graded([a]).verdict.key,'area');
  assert.equal(graded([b]).verdict.key,'area');
  const both=overlay([a,b],{registered:[HOME]});
  assert.equal(both.places[0].verdict.key,'found');
  assert.ok(both.places[0].searchRadiusM<500);
  assert.equal(both.places[0].support,2);
  assert.equal(both.peak,2);
  assert.equal(both.peakRegions,1);
  assert.ok(metres(both.regions[0],at(10000,10000))<60);
  // A third group whose candidates are all elsewhere takes nothing away from it.
  const third=graded([a,b,group('c',[[60000,60000],[70000,10000]])]);
  assert.equal(third.verdict.key,'found');
  assert.deepEqual(third.supports,[{id:'a',value:1},{id:'b',value:1},{id:'c',value:0}]);
});

test('overlay: a kind with candidates everywhere supports every spot alike',()=>{
  const everywhere=[];
  for(let east=0;east<=20000;east+=500)for(let north=0;north<=20000;north+=500)everywhere.push([east,north]);
  const rare=group('rare',[[10300,10000],[3000,3000],[17000,4000]]);
  const alone=graded([rare]),withCommon=graded([rare,group('common',everywhere)]);
  assert.equal(withCommon.searchRadiusM,alone.searchRadiusM);
  assert.equal(withCommon.support,2);
});

test('overlay: an area\'s name is a candidate as wide as the area; a weakened candidate counts for less',()=>{
  const neighbourhood=areaEvidence([{name:'나동',...at(10000,10000),depth:3,radiusM:1000},{name:'서울',...at(0,0),depth:1,radiusM:null}]);
  assert.equal(neighbourhood.length,1);
  const only=graded(neighbourhood);
  assert.equal(only.searchRadiusM,1500);
  assert.equal(only.verdict.key,'area');
  // The area picks the candidate inside it out of three.
  const picked=graded([group('a',[[10300,10000],[30000,10000],[10000,40000]]),...neighbourhood]);
  assert.equal(picked.verdict.key,'found');
  // A candidate lacking a condition (q 0.5) at the place, a full one elsewhere: the full one's surroundings come first.
  const weak=graded([group('a',[[10300,10000,0.5],[30000,10000,1]])]);
  assert.equal(weak.support,0.5);
  assert.ok(weak.searchRadiusM>3000);
  assert.equal(weak.verdict.key,'none');
});

test('overlay: no evidence, and a place nothing points at',()=>{
  assert.equal(graded([]).verdict.key,'none');
  assert.equal(graded([group('a',[])]).searchRadiusM,null);
  const far=graded([group('a',[[40000,40000]])]);
  assert.equal(far.support,0);
  assert.equal(far.verdict.key,'none');
  assert.equal(weightOfDays(1),1);
  assert.equal(weightOfDays(3),1.75);
});
