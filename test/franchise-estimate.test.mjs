// lib/franchise-estimate.mjs with a stand-in for Kakao Local: a small town of made-up chains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRequest,estimateFranchises,ESTIMATE_LIMITS } from '../lib/franchise-estimate.mjs';
import { metres } from '../lib/kakao.mjs';

// Positions in metres east and north of a corner.
const ORIGIN={lat:37.5,lon:127},DEG=111195;
const at=(east,north)=>({lat:ORIGIN.lat+north/DEG,lon:ORIGIN.lon+east/(DEG*Math.cos(ORIGIN.lat*Math.PI/180))});
// places: {chain: [[east, north], ...]}; counts: what the map reports before listing (default: the list's length);
// budget: the call that would go over fails as lib/kakao.mjs fails it.
function fakeMap(places,{counts={},budget=Infinity}={}){
  let id=0,calls=0;
  const lists=Object.fromEntries(Object.entries(places).map(([name,spots])=>[name,spots.map(([east,north])=>({id:String(++id),name:`${name} 가짜점`,category:'가짜',address:'서울 가구 나동 1',...at(east,north)}))]));
  const inside=(place,[west,south,east,north])=>place.lon>=west&&place.lon<=east&&place.lat>=south&&place.lat<=north;
  const spend=()=>{if(calls>=budget)throw Object.assign(new Error('kakao call budget used up'),{code:'kakao_budget'});calls++;};
  const api={asked:[],get calls(){return calls;},
    async area(name){spend();return name==='서울'?{name:'서울',...at(5000,5000),depth:1}:null;},
    async count(kind,box){spend();return counts[kind.brand??kind.label]??(lists[kind.brand??kind.label]??[]).filter(place=>inside(place,box)).length;},
    async within(kind,box){spend();api.asked.push(`within ${kind.brand??kind.label}`);return (lists[kind.brand??kind.label]??[]).filter(place=>inside(place,box));},
    async around(kind,place,radiusM){spend();api.asked.push(`around ${kind.brand??kind.label}`);return (lists[kind.brand??kind.label]??[]).filter(other=>metres(other,place)<=radiusM);}};
  return api;
}
// 치킨집 three, 카페집 three: they stand together at (1000,1000) only. 편의집 next to every one of them.
// 빵집 two, far from each other: one of them 1.5km from where 치킨집 and 카페집 meet.
const TOWN={치킨집:[[1000,1000],[6000,1000],[1000,8000]],카페집:[[1050,1000],[9000,9000],[4000,4000]],편의집:[[1000,1050],[6000,1050],[1000,8050],[9000,9050],[4000,4050]],빵집:[[2500,1000],[20000,20000]]};
const ask=(body,api,limits)=>estimateFranchises({request:readRequest(body),api,...(limits?{limits:{...ESTIMATE_LIMITS,...limits}}:{})});

test('the request: names trimmed and once, limits kept',()=>{
  assert.deepEqual(readRequest({places:[{franchises:[' 치킨집 ','치킨집','카페집']}]}),{area:null,candidates:false,places:[{name:'장소 1',franchises:['치킨집','카페집'],kinds:[]}]});
  // Short names with digits are chains too.
  assert.deepEqual(readRequest({places:[{franchises:['GS25','CU']}]}).places[0].franchises,['GS25','CU']);
  for(const body of [null,{},{places:[]},{places:[{}]},{places:[{franchises:[]}]},{places:[{franchises:['가']}]},{places:[{franchises:[7]}]},{area:7,places:[{franchises:['치킨집']}]},
    {places:[{franchises:['하나집','둘집','셋집','넷집','다섯집','여섯집','일곱집']}]},{places:Array.from({length:11},()=>({franchises:['치킨집']}))}])
    assert.throws(()=>readRequest(body),{code:'bad_request'});
});

test('every set of a place\'s chains is counted, and the place is as narrow as the set of all of them',async()=>{
  const api=fakeMap(TOWN),answer=await ask({places:[{name:'집 근처',franchises:['치킨집','카페집','편의집']}]},api);
  assert.deepEqual(answer.area,{asked:null,name:'서울',assumed:true});
  assert.deepEqual(answer.places[0].franchises.map(item=>[item.name,item.total,item.stores,item.status]),[['치킨집',3,3,'listed'],['카페집',3,3,'listed'],['편의집',5,5,'listed']]);
  const counts=Object.fromEntries(answer.places[0].combinations.map(item=>[item.members.join('+'),[item.count,item.unit,item.status]]));
  assert.deepEqual(counts,{'치킨집+카페집+편의집':[1,'point','counted'],'치킨집+카페집':[1,'point','counted'],'치킨집+편의집':[3,'few','counted'],'카페집+편의집':[3,'few','counted']});
  // Each chain listed once; nothing asked around any place.
  assert.deepEqual(api.asked.sort(),['within 치킨집','within 카페집','within 편의집']);
  assert.equal(answer.kakaoCalls,api.calls);
  // One spot has all three: the best supported region is one, a disc of 500m.
  assert.deepEqual([answer.estimate.status,answer.estimate.regions,answer.estimate.verdict],['estimated',1,'found']);
  // No position unless asked for.
  assert.ok(!/"(lat|lon)"/.test(JSON.stringify(answer))&&!JSON.stringify(answer).includes('가짜점'));
});

test('two places: the candidates of one that lie near the other\'s are what is left',async()=>{
  // Alone, 빵집 leaves two spots far apart and 치킨집 three.
  const alone=await ask({places:[{franchises:['빵집']}]},fakeMap(TOWN));
  assert.deepEqual([alone.places[0].combinations.length,alone.places[0].candidates.count,alone.estimate.regions],[0,2,2]);
  const both=await ask({places:[{franchises:['치킨집']},{franchises:['빵집']}],candidates:true},fakeMap(TOWN));
  assert.deepEqual([both.estimate.placesUsed,both.estimate.regions],[2,1]);
  // The region left is between the 치킨집 at (1000,1000) and the 빵집 1.5km east of it.
  const centre=both.estimate.centres[0];
  assert.ok(metres(centre,at(1750,1000))<1000);
  assert.equal(both.places[0].candidates.spots.length,3);
});

test('a chain too many to list is looked for around the spots left; with too many spots the set is not counted',async()=>{
  const api=fakeMap(TOWN,{counts:{편의집:5000}}),answer=await ask({places:[{franchises:['치킨집','편의집']}]},api);
  assert.deepEqual(answer.places[0].franchises.map(item=>[item.name,item.listed,item.status]),[['치킨집',true,'listed'],['편의집',false,'too_many']]);
  assert.deepEqual([answer.places[0].combinations[0].count,answer.places[0].combinations[0].status],[3,'counted']);
  assert.ok(!api.asked.includes('within 편의집')&&api.asked.filter(item=>item==='around 편의집').length===3);
  const tight=await ask({places:[{franchises:['치킨집','편의집']}]},fakeMap(TOWN,{counts:{편의집:5000}}),{aroundMax:2});
  assert.deepEqual([tight.places[0].combinations[0].count,tight.places[0].combinations[0].status,tight.places[0].combinations[0].atMost,tight.places[0].combinations[0].unchecked],[null,'unchecked',3,['편의집']]);
  // Nothing but chains that are everywhere: nothing to count and nothing to estimate from.
  const everywhere=await ask({places:[{franchises:['편의집','카페집']}]},fakeMap(TOWN,{counts:{편의집:5000,카페집:5000}}));
  assert.deepEqual([everywhere.places[0].combinations[0].status,everywhere.estimate.status,everywhere.estimate.verdict],['everywhere','nothing','none']);
});

test('a chain the area has no branch of makes its sets 0; an area the map does not know is an error',async()=>{
  const answer=await ask({places:[{franchises:['치킨집','없는집']}]},fakeMap(TOWN));
  assert.deepEqual([answer.places[0].franchises[1].status,answer.places[0].combinations[0].count,answer.places[0].combinations[0].status,answer.places[0].combinations[0].absent],['absent',0,'absent',['없는집']]);
  await assert.rejects(ask({area:'없는 동네',places:[{franchises:['치킨집']}]},fakeMap(TOWN)),{code:'area_not_found'});
  const named=await ask({area:'서울',places:[{franchises:['치킨집']}]},fakeMap(TOWN));
  assert.deepEqual(named.area,{asked:'서울',name:'서울',assumed:false});
});

test('the call budget: what it did not reach is marked, the rest stands',async()=>{
  // area, count 치킨집, within 치킨집, count 카페집: the listing of 카페집 is the call that fails.
  const api=fakeMap(TOWN,{budget:4}),answer=await ask({places:[{franchises:['치킨집','카페집']}]},api);
  assert.deepEqual([answer.exhausted,answer.kakaoCalls],[true,4]);
  assert.deepEqual(answer.places[0].franchises.map(item=>item.status),['listed','budget']);
  assert.deepEqual([answer.places[0].combinations[0].count,answer.places[0].combinations[0].status,answer.places[0].combinations[0].atMost],[null,'budget',3]);
});

test('kinds of place: a row of the table is searched by its category, a common kind is left out, any other word as a name',async()=>{
  // 학교 two; a 옷가게 next to one of them and next to the 치킨집 at (1000,1000). 미술관 is no row of the table.
  const town={...TOWN,학교:[[1100,1000],[15000,15000]],옷가게:[[1050,1050],[30000,3000]],미술관:[[15050,15000]]};
  const asked=[],api=fakeMap(town),count=api.count.bind(api);
  api.count=async(kind,box)=>{asked.push([kind.label,kind.brand,kind.categoryGroup,kind.keyword,kind.categoryIncludes.join()]);return count(kind,box);};
  assert.deepEqual(readRequest({places:[{kinds:['학교','학교',' 옷가게 ']}]}).places[0],{name:'장소 1',franchises:[],kinds:['학교','옷가게']});
  const answer=await ask({places:[{franchises:['치킨집'],kinds:['학교','옷가게','카페','미술관']}]},api);
  // What went to the map: a category group, a search word with its category filter, and a word as a name.
  assert.deepEqual(asked,[['치킨집','치킨집',null,null,''],['학교',null,'SC4',null,''],['옷가게',null,null,'옷가게','의류'],['미술관','미술관',null,null,'']]);
  assert.deepEqual(answer.places[0].kinds.map(item=>[item.name,item.known,item.status,item.stores]),[['학교',true,'listed',2],['옷가게',true,'listed',2],['카페',true,'common',null],['미술관',false,'listed',1]]);
  const counts=Object.fromEntries(answer.places[0].combinations.map(item=>[item.members.join('+'),[item.count,item.unit,item.upperBound]]));
  // 카페 is in no set. 치킨집 + 학교 + 옷가게 meet in one spot; 미술관 is by the other school only.
  assert.equal(Object.keys(counts).some(key=>key.includes('카페')),false);
  assert.deepEqual([counts['치킨집+학교+옷가게'],counts['학교+옷가게'],counts['학교+미술관'],counts['치킨집+미술관']],[[1,'point',true],[1,'point',true],[1,'point',true],[0,null,true]]);
  assert.equal(answer.places[0].combinations.length,11);
});
