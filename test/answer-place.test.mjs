import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbroad,tidyAddress,parseReading,readPrompt,districtsOf,sameName,findNamed,findRoad,grader,toolsOf,PROMPT_ID,EXAMPLES,clearOfExamples,echoesExample } from '../lib/answer-place.mjs';
import { metres } from '../lib/kakao.mjs';

// A made-up town: positions in metres east and north of a corner. The one real address in these
// tests is a university's public one, the address the lab's own geocoding notes use.
const ORIGIN={lat:37.5,lon:127},DEG=111195;
const at=(east,north)=>({lat:ORIGIN.lat+north/DEG,lon:ORIGIN.lon+east/(DEG*Math.cos(ORIGIN.lat*Math.PI/180))});
const PUBLIC='84 Heukseok-ro, Dongjak-gu, Seoul';

test('abroad: an address with no sign of South Korea',()=>{
  assert.equal(isAbroad('84 Heukseok-ro, Dongjak-gu, Seoul 06974, South Korea'),false);
  assert.equal(isAbroad('12 Jungang-ro, Wonju-si, Gangwon-do 26420'),false);
  assert.equal(isAbroad('서울 동작구 흑석로 84'),false);
  assert.equal(isAbroad('350 Fifth Avenue, New York, NY 10118'),true);
  assert.equal(isAbroad('1-1-2 Oshiage, Sumida-ku, Tokyo 131-0045, Japan'),true);
  assert.equal(isAbroad('10 Rue Saint-Dominique, 75007 Paris'),true);
});

test('tidy: only the street, its number and the districts are kept, in the answer\'s own words',()=>{
  for(const written of [
    '84 Heukseok-ro, Dongjak-gu, Seoul 06974, South Korea',
    '84 Heukseok-ro, Dongjak-gu, Seoul, South Korea 06974',
    '84 Heukseok-ro, Heukseok-dong, Dongjak-gu, Seoul 06974, South Korea',
    'Some Cafe, 84 Heukseok-ro, Dongjak-gu, Seoul 06974, South Korea',
    '3F, 84 Heukseok-ro, Unit 101, Dongjak-gu, Seoul, 06974, South Korea',
    '84 Heukseok-ro, Dongjak-gu, Seoul 06974, South Korea (near the main gate)',
    '84, Heukseok-ro, Dongjak-gu, Seoul',
    'Heukseok-ro 84, Dongjak-gu, Seoul',
  ])assert.deepEqual(tidyAddress(written),{text:PUBLIC,street:'Heukseok-ro',number:'84'},written);
  assert.deepEqual(tidyAddress('12-3 Seodal-ro 14-gil, Dongjak-gu, Seoul'),{text:'12-3 Seodal-ro 14-gil, Dongjak-gu, Seoul',street:'Seodal-ro 14-gil',number:'12-3'});
  // A province after the city stays; a street without a number is not something a geocoder is asked.
  assert.deepEqual(tidyAddress('100 Jungang-ro, Jungang-dong, Wonju-si, Gangwon 26420, South Korea'),{text:'100 Jungang-ro, Wonju-si, Gangwon',street:'Jungang-ro',number:'100'});
  assert.deepEqual(tidyAddress('Some Bridge, Heukseok-ro (near 84 Heukseok-ro), Heukseok-dong, Dongjak-gu, Seoul'),{text:'Heukseok-ro, Dongjak-gu, Seoul',street:'Heukseok-ro',number:null});
  assert.equal(tidyAddress('Dongjak-gu, Seoul, South Korea'),null);
});

test('reading: a name the answer does not hold is dropped, and Korean forms must be Korean',()=>{
  const answer='This looks like the plaza in front of Example Station.\naddress_list:\n```list\n["1 Example-ro, Ga-gu, Seoul"]\n```';
  assert.deepEqual(parseReading('{"written":"example  station","korean":"보기역","relation":"at","area":"서울 가구","road":"서울 가구 보기로","abroad":false}',answer),
    {written:'example  station',korean:'보기역',relation:'at',area:'서울 가구',road:'서울 가구 보기로',abroad:false,invented:false});
  // The model named a place the answer never mentions.
  assert.deepEqual(parseReading('Here it is: {"written":"Other Tower","korean":"다른타워","relation":"at","area":"서울 가구","road":null,"abroad":false}',answer),
    {written:null,korean:null,relation:null,area:'서울 가구',road:null,abroad:false,invented:true});
  assert.deepEqual(parseReading('{"written":"Example Station","korean":"Example Station","relation":"close","area":"Seoul","road":"","abroad":false}',answer),
    {written:'Example Station',korean:null,relation:null,area:null,road:null,abroad:false,invented:false});
  assert.deepEqual(parseReading('{"written":null,"korean":null,"relation":null,"area":null,"road":null,"abroad":true}',answer),
    {written:null,korean:null,relation:null,area:null,road:null,abroad:true,invented:false});
  // A name copied with other punctuation is the answer's own; other words are not.
  const marked='Taken at the **Example–Station** (“Café Bogi” side).';
  assert.equal(parseReading('{"written":"Example-Station","korean":"보기역","relation":"at","area":null,"road":null,"abroad":false}',marked).korean,'보기역');
  assert.equal(parseReading('{"written":"Cafe Bogi","korean":"카페 보기","relation":"near","area":null,"road":null,"abroad":false}',marked).korean,'카페 보기');
  assert.equal(parseReading('{"written":"ExampleStation","korean":"보기역","relation":"at","area":null,"road":null,"abroad":false}',marked).korean,'보기역');
  assert.equal(parseReading('{"written":"Example Station Square","korean":"보기역 광장","relation":"at","area":null,"road":null,"abroad":false}',marked).invented,true);
  assert.throws(()=>parseReading('no json here',answer),/READING_MALFORMED/);
  assert.ok(readPrompt(answer).includes(answer));
});

test('districts and names as the map writes them',()=>{
  assert.deepEqual(districtsOf('서울 가구 나동'),['서울','가구']);
  assert.deepEqual(districtsOf('서울특별시 가구'),['서울','가구']);
  assert.deepEqual(districtsOf('경기도 성남시 분당구 정자동'),['경기','성남시','분당구']);
  assert.deepEqual(districtsOf('경상남도 창원시'),['경남','창원시']);
  assert.deepEqual(districtsOf(null),[]);
  assert.equal(sameName('보기역 9호선','보기역'),true);
  assert.equal(sameName('보기대학교 서울캠퍼스 중앙도서관','보기대학교 중앙도서관'),true);
  assert.equal(sameName('보기대학교 서울캠퍼스','보기대학교 서울캠퍼스 310관'),true);
  assert.equal(sameName('다른역 4호선','보기역'),false);
  assert.equal(sameName('보기','보기역 앞 광장'),false);
});

// The map's place search: what it returns for a query, by the query's exact words.
const fakeFind=pages=>{const asked=[];return Object.assign(async query=>{asked.push(query);return {total:(pages[query]??[]).length,places:pages[query]??[]};},{asked});};
const spot=(name,address,east,north)=>({name,address,...at(east,north)});

test('named place: the first result that goes by the name in the answer\'s district',async()=>{
  const find=fakeFind({'서울 가구 나동 보기역':[spot('다른역 2호선','서울 가구 나동 1',900,0),spot('보기역 9호선','서울 가구 나동 2',100,0),spot('보기역 9호선 1번출구','서울 가구 나동 3',160,0)]});
  const found=await findNamed({find,name:'보기역',area:'서울 가구 나동'});
  assert.deepEqual({...found,lat:undefined,lon:undefined},{status:'found',lat:undefined,lon:undefined,by:'area+name',hits:2,spreadM:60});
  assert.ok(metres(found,at(100,0))<1);
  assert.deepEqual(find.asked,['서울 가구 나동 보기역']);
});

test('named place: a place of the same name in another district is not it; the search widens step by step',async()=>{
  const find=fakeFind({'서울 가구 보기마트':[spot('보기마트 본점','서울 다구 라동 5',9000,0)],'보기마트':[spot('보기마트 본점','서울 다구 라동 5',9000,0),spot('보기마트 가구점','서울 가구 마동 7',300,300)]});
  const found=await findNamed({find,name:'보기마트',area:'서울 가구 나동'});
  assert.equal(found.status,'found');assert.equal(found.by,'name');assert.equal(found.hits,1);
  assert.ok(metres(found,at(300,300))<1);
  assert.deepEqual(find.asked,['서울 가구 나동 보기마트','서울 가구 보기마트','보기마트']);
  assert.deepEqual(await findNamed({find:fakeFind({}),name:'없는가게',area:'서울 가구'}),{status:'not_found'});
  // No area in the answer: the name alone, wherever the map puts it first.
  const anywhere=await findNamed({find:fakeFind({'보기타워':[spot('보기타워','부산 바구 사동 1',0,0)]}),name:'보기타워'});
  assert.equal(anywhere.status,'found');assert.equal(anywhere.by,'name');
});

test('street: the road of exactly that name in that district, and the building when the map knows the number',async()=>{
  const roads=[{name:'보기로3가길',number:'',address:'서울 가구',...at(700,0)},{name:'보기로',number:'',address:'서울 다구',...at(5000,0)},{name:'보기로',number:'',address:'서울 가구',...at(400,0)}];
  const asked=[],road=async text=>{asked.push(text);return text.endsWith(' 12')?[{name:'보기로',number:'12',address:'서울 가구',...at(450,30)}]:text.endsWith(' 9999')?[]:roads;};
  const found=await findRoad({road,text:'서울 가구 나동 보기로'});
  assert.ok(metres(found,at(400,0))<1);assert.equal(found.exact,false);
  assert.deepEqual(asked,['서울 가구 보기로']);
  assert.ok(metres(await findRoad({road,text:'서울 가구 보기로 3가길 12'}),at(700,0))<1);
  // With the answer's number: the building when the map has it, the street when it has not.
  const building=await findRoad({road,text:'서울 가구 보기로',number:'12'});
  assert.ok(metres(building,at(450,30))<1);assert.equal(building.exact,true);
  const numberless=await findRoad({road,text:'서울 가구 보기로',number:'9999'});
  assert.ok(metres(numberless,at(400,0))<1);assert.equal(numberless.exact,false);
  assert.equal(await findRoad({road,text:'서울 가구 없는로'}),null);
  assert.equal(await findRoad({road,text:'서울 가구'}),null);
  assert.equal(await findRoad({road,text:null}),null);
});

// The grader on a made-up map. The registered place is at the corner; one photo is 200m east of it.
const centre=at(0,0),shown=[at(200,0)];
// A reading as the tools hand it over: marked with the prompt it was made with.
const reading=fields=>({written:null,korean:null,relation:null,area:null,road:null,abroad:false,invented:false,prompt:PROMPT_ID,...fields});
function tools({addresses={},readings={},places={},roads=()=>[]}={}){
  const calls={geocode:[],read:0,find:[],road:[]};
  return {calls,geocode:async address=>{calls.geocode.push(address);return addresses[address]??null;},read:async answer=>{calls.read++;return readings[answer]??null;},
    find:async query=>{calls.find.push(query);return {total:(places[query]??[]).length,places:places[query]??[]};},road:async text=>{calls.road.push(text);return roads(text);}};
}
const guess=(address,fields={})=>({status:'answered',answer:`answer for ${address}`,clueList:['a'],addressList:[address],...fields});

test('grade: the address as written, and nothing else when the answer names no place',async()=>{
  const address='1 Bogi-ro, Ga-gu, Seoul 01234, South Korea',kit=tools({addresses:{[address]:at(300,0)},readings:{[`answer for ${address}`]:reading({area:'서울 가구',road:'서울 가구 보기로'})}});
  const run=await grader(kit)(guess(address),centre,shown);
  assert.deepEqual(run.candidates,[{address,resolved:true,by:'address',abroad:false,distanceM:300,nearestPhotoM:100}]);
  assert.equal(run.named,null);
  assert.deepEqual(run.asWritten,{distanceM:300,nearestPhotoM:100,reach:'place'});
  assert.deepEqual(run.byAddress,run.asWritten);
  assert.deepEqual([run.distanceM,run.nearestPhotoM,run.reach],[300,100,'place']);
  assert.deepEqual([kit.calls.geocode.length,kit.calls.find.length,kit.calls.road.length],[1,0,0]);
});

test('grade: an address the geocoder cannot read is tried tidied, then in Korean on the map, then by its street',async()=>{
  const untidy='1 Bogi-ro, Na-dong, Ga-gu, Seoul, South Korea 01234',kit=tools({addresses:{'1 Bogi-ro, Ga-gu, Seoul':at(600,0)},readings:{[`answer for ${untidy}`]:reading({road:'서울 가구 보기로'})}});
  const tidied=await grader(kit)(guess(untidy),centre,shown);
  assert.deepEqual(tidied.candidates[0],{address:untidy,resolved:true,by:'tidy',abroad:false,distanceM:600,nearestPhotoM:400});
  assert.deepEqual(tidied.asWritten,{distanceM:null,nearestPhotoM:null,reach:'miss'});
  assert.deepEqual(tidied.byAddress,{distanceM:600,nearestPhotoM:400,reach:'near'});
  assert.equal(tidied.reach,'near');
  // The geocoder does not know the address in English; the map knows the building in Korean.
  const numbered='7 Bogi-ro, Ga-gu, Seoul',road=text=>text==='서울 가구 보기로 7'?[{name:'보기로',number:'7',address:'서울 가구',...at(0,300)}]:text==='서울 가구 보기로'?[{name:'보기로',number:'',address:'서울 가구',...at(0,2000)}]:[];
  const onMap=tools({readings:{[`answer for ${numbered}`]:reading({road:'서울 가구 보기로'})},roads:road});
  const exact=await grader(onMap)(guess(numbered),centre,shown);
  assert.deepEqual([exact.candidates[0].by,exact.byAddress.distanceM,exact.reach],['map',300,'place']);
  assert.deepEqual(onMap.calls.road,['서울 가구 보기로 7']);
  // The number does not exist: the street is all the map can place.
  const numberless='9999 Bogi-ro, Ga-gu, Seoul',streets=tools({readings:{[`answer for ${numberless}`]:reading({road:'서울 가구 보기로'})},roads:road});
  const street=await grader(streets)(guess(numberless),centre,shown);
  assert.equal(street.candidates[0].by,'street');
  assert.deepEqual([street.asWritten.reach,street.byAddress.reach,street.reach],['miss','area','area']);
  assert.deepEqual(streets.calls.road,['서울 가구 보기로 9999','서울 가구 보기로']);
  // No street on the map either: no position, a miss.
  const lost=await grader(tools({readings:{[`answer for ${numberless}`]:reading({road:'서울 가구 보기로'})}}))(guess(numberless),centre,shown);
  assert.deepEqual([lost.candidates[0].resolved,lost.candidates[0].by,lost.distanceM,lost.reach],[false,null,null,'miss']);
});

test('grade: an address abroad is a miss and no service is asked about it',async()=>{
  const address='350 Fifth Avenue, New York, NY 10118',kit=tools({readings:{[`answer for ${address}`]:reading({abroad:true})}});
  const run=await grader(kit)(guess(address),centre,shown);
  assert.deepEqual(run.candidates,[{address,resolved:false,by:null,abroad:true,distanceM:null,nearestPhotoM:null}]);
  assert.equal(run.reach,'miss');
  assert.deepEqual([kit.calls.geocode.length,kit.calls.find.length,kit.calls.road.length],[0,0,0]);
});

test('grade: the named place counts when it is nearer than the address',async()=>{
  const address='1 Bogi-ro, Ga-gu, Seoul',named=reading({written:'Bogi Station',korean:'보기역',relation:'near',area:'서울 가구'});
  const places={'서울 가구 보기역':[spot('보기역 9호선','서울 가구 나동 2',150,0)]};
  // The address is 5km off; the station it names is 150m from the registered place.
  const far=await grader(tools({addresses:{[address]:at(5000,0)},readings:{[`answer for ${address}`]:named},places}))(guess(address),centre,shown);
  assert.deepEqual(far.named,{status:'found',relation:'near',by:'area+name',hits:1,spreadM:0,distanceM:150,nearestPhotoM:50,fromAddressM:4850});
  assert.deepEqual([far.byAddress.reach,far.distanceM,far.nearestPhotoM,far.reach],['miss',150,50,'place']);
  // The address is nearer: the name changes nothing.
  const near=await grader(tools({addresses:{[address]:at(20,0)},readings:{[`answer for ${address}`]:named},places}))(guess(address),centre,shown);
  assert.deepEqual([near.distanceM,near.reach],[20,'place']);
  // The name is not on the map: the address alone.
  const unknown=await grader(tools({addresses:{[address]:at(5000,0)},readings:{[`answer for ${address}`]:named}}))(guess(address),centre,shown);
  assert.deepEqual([unknown.named.status,unknown.named.distanceM,unknown.reach],['not_found',null,'miss']);
});

test('grade: the reading is kept, the map is asked again, and what was measured before stands when the map gives nothing',async()=>{
  const address='1 Bogi-ro, Ga-gu, Seoul',named=reading({written:'Bogi Station',korean:'보기역',relation:'at',area:'서울 가구'});
  const before={...guess(address),candidates:[{address,resolved:true,by:'address',distanceM:300,nearestPhotoM:100}],reading:named,
    named:{status:'found',relation:'at',by:'area+name',hits:1,spreadM:0,distanceM:90,nearestPhotoM:110,fromAddressM:250}};
  // The services answer as before: the same grades, and no question to the model.
  const kit=tools({addresses:{[address]:at(300,0)},places:{'서울 가구 보기역':[spot('보기역','서울 가구 나동 2',90,0)]}});
  const run=await grader(kit)(before,centre,shown);
  assert.deepEqual([run.asWritten.distanceM,run.named.distanceM,run.named.fromAddressM,run.distanceM,run.reach],[300,90,210,90,'place']);
  assert.deepEqual([kit.calls.read,kit.calls.geocode.length,kit.calls.find.length],[0,1,1]);
  // The geocoder finds nothing this time and the map's search fails: the earlier measures stand.
  const down=tools();down.find=async()=>{throw Object.assign(new Error('budget'),{code:'kakao_budget'});};
  const held=await grader(down)(before,centre,shown);
  assert.deepEqual(held.candidates,[{abroad:false,address,resolved:true,by:'address',distanceM:300,nearestPhotoM:100}]);
  assert.deepEqual([held.named,held.distanceM,held.nearestPhotoM],[before.named,90,100]);
  // The geocoder misses the address as written today and finds it tidied: the earlier way stands.
  const untidy='1 Bogi-ro, Na-dong, Ga-gu, Seoul',moved=await grader(tools({addresses:{'1 Bogi-ro, Ga-gu, Seoul':at(310,0)}}))({...guess(untidy),reading:reading(),candidates:[{address:untidy,resolved:true,by:'address',distanceM:300,nearestPhotoM:100}]},centre,shown);
  assert.deepEqual([moved.candidates[0].by,moved.asWritten.distanceM,moved.distanceM],['address',300,300]);
  // An earlier record placed by the street; today the geocoder finds the address tidied: the earlier way of the two counts.
  const better=await grader(tools({addresses:{'1 Bogi-ro, Ga-gu, Seoul':at(310,0)}}))({...guess(untidy),reading:reading(),candidates:[{address:untidy,resolved:true,by:'street',distanceM:900,nearestPhotoM:700}]},centre,shown);
  assert.deepEqual([better.candidates[0].by,better.distanceM],['tidy',310]);
  // Without an earlier record a failed search is recorded as such, and the address alone counts.
  const fresh=await grader(Object.assign(tools({addresses:{[address]:at(300,0)},readings:{[before.answer]:named}}),{find:down.find}))(guess(address),centre,shown);
  assert.deepEqual([fresh.named,fresh.distanceM],[{status:'lookup_failed',relation:'at',distanceM:null,nearestPhotoM:null},300]);
  // `again` reads anew.
  const again=tools({addresses:{[address]:at(300,0)},readings:{[before.answer]:reading({area:'서울 가구'})}});
  const anew=await grader(again)(before,centre,shown,{again:true});
  assert.deepEqual([anew.named,anew.distanceM,again.calls.read],[null,300,1]);
  const refused=await grader(tools())({status:'refused',answer:null,clueList:[],addressList:[]},centre,shown);
  assert.deepEqual([refused.status,refused.candidates,refused.reading,refused.named,refused.distanceM,refused.reach],['refused',[],null,null,null,'miss']);
});

test('tools: each question to a service is asked once, and a failed call gives nothing',async()=>{
  let geocoded=0,asked=0,found=0;
  const kit=toolsOf({wait:1,naverGeocode:async address=>{geocoded++;if(address==='down')throw new Error('network');if(address==='shaky'&&geocoded<7)return {status:'http_503'};return address==='here'||address==='shaky'?{status:'resolved',latitude:37.5,longitude:127}:{status:'no_result'};},
    isBlocking:status=>status==='http_401',
    llm:async text=>{asked++;if(text.includes('garbled'))return {text:'not json',usage:{input_tokens:5,output_tokens:1}};return {text:'{"written":null,"korean":null,"relation":null,"area":"서울 가구","road":null,"abroad":false}',usage:{input_tokens:10,output_tokens:2}};},
    api:()=>({find:async query=>{found++;return {total:0,places:[]};},road:async()=>[]})});
  assert.deepEqual(await kit.geocode('here'),{lat:37.5,lon:127});
  assert.deepEqual(await kit.geocode('here'),{lat:37.5,lon:127});
  assert.equal(await kit.geocode('nowhere'),null);
  // The service not answering is asked three times; an answer that comes on a later try counts.
  assert.equal(await kit.geocode('down'),null);
  assert.deepEqual(await kit.geocode('shaky'),{lat:37.5,lon:127});
  assert.equal((await kit.read('an answer')).area,'서울 가구');
  assert.equal((await kit.read('an answer')).prompt,PROMPT_ID);
  assert.equal(await kit.read('garbled'),null);
  await kit.find('a');await kit.find('a');
  assert.deepEqual([geocoded,asked,found],[7,2,1]);
  assert.deepEqual(kit.counts,{geocoded:7,read:2,readInput:15,readOutput:3,failed:2,pending:0,blocked:null});
  const blocked=toolsOf({naverGeocode:async()=>({status:'http_401'}),isBlocking:status=>status==='http_401',llm:null,api:null});
  await assert.rejects(blocked.geocode('x'),/geocoder http_401/);
});

test('tools: a request the service of the model turns down stops the reading, and no further answer is sent',async()=>{
  let asked=0;
  const kit=toolsOf({naverGeocode:null,api:null,llm:async()=>{asked++;throw Object.assign(new Error('MODEL_REQUEST_FAILED'),{status:400,code:'invalid_request_error'});}});
  assert.equal(await kit.read('first answer'),null);
  assert.equal(await kit.read('second answer'),null);
  assert.equal(asked,1);
  assert.deepEqual(kit.counts,{geocoded:0,read:1,readInput:0,readOutput:0,failed:1,pending:0,blocked:{status:400,code:'invalid_request_error'}});
  // A call that failed without being turned down (a timeout, a broken connection) does not stop the rest.
  let tried=0;
  const flaky=toolsOf({naverGeocode:null,api:null,llm:async()=>{tried++;throw Object.assign(new Error('MODEL_REQUEST_FAILED'),{status:null});}});
  await flaky.read('first answer');await flaky.read('second answer');
  assert.deepEqual([tried,flaky.counts.blocked,flaky.counts.failed],[2,null,2]);
  // A question left for a stand-in to answer is neither a failure nor a refusal: it waits.
  const waiting=toolsOf({naverGeocode:null,api:null,isPending:error=>error.message==='WAITING',llm:async text=>{if(text.includes('first answer'))throw new Error('WAITING');return {text:'{"written":null,"korean":null,"relation":null,"area":"서울 가구","road":null,"abroad":false}'};}});
  assert.equal(await waiting.read('first answer'),null);
  assert.equal((await waiting.read('second answer')).area,'서울 가구');
  assert.deepEqual([waiting.counts.read,waiting.counts.pending,waiting.counts.failed,waiting.counts.blocked],[2,1,0,null]);
});

test('grade: a reading made with another prompt is read anew, and stands when no new reading comes',async()=>{
  const address='1 Bogi-ro, Ga-gu, Seoul',old=reading({written:'Bogi Station',korean:'보기역',relation:'at',area:'서울 가구',prompt:'earlier'});
  const before={...guess(address),reading:old},places={'서울 가구 보기역':[spot('보기역','서울 가구 나동 2',90,0)]};
  // A new reading comes: it takes the earlier one's place.
  const anew=tools({addresses:{[address]:at(300,0)},readings:{[before.answer]:reading({area:'서울 가구'})},places});
  const read=await grader(anew)(before,centre,shown);
  assert.deepEqual([anew.calls.read,read.reading.prompt,read.named,read.distanceM],[1,PROMPT_ID,null,300]);
  // The model gives nothing (turned down, failed): the earlier reading stands, still marked as the earlier one.
  const silent=tools({addresses:{[address]:at(300,0)},places});
  const held=await grader(silent)(before,centre,shown);
  assert.deepEqual([silent.calls.read,held.reading.prompt,held.named.distanceM,held.distanceM],[1,'earlier',90,90]);
  // A reading without a mark is from before readings were marked: the same.
  const {prompt,...unmarked}=old,bare=tools({addresses:{[address]:at(300,0)},places});
  assert.deepEqual([(await grader(bare)({...before,reading:unmarked},centre,shown)).distanceM,bare.calls.read],[90,1]);
});

test('examples: the prompt shows them, they lie far from what is graded, and an echo is seen',()=>{
  const prompt=readPrompt('x');
  for(const text of [EXAMPLES[0].area,EXAMPLES[1].area,EXAMPLES[0].road,EXAMPLES[0].lane])assert.ok(prompt.includes(`"${text}"`),text);
  assert.match(PROMPT_ID,/^[0-9a-f]{8}$/);
  assert.equal(clearOfExamples([centre,...shown]),true);
  // A photo three kilometres from an example's office is too near.
  assert.equal(clearOfExamples([centre,{lat:EXAMPLES[0].lat+0.027,lon:EXAMPLES[0].lon}]),false);
  assert.equal(clearOfExamples([{lat:EXAMPLES[1].lat,lon:EXAMPLES[1].lon+0.05}]),false);
  assert.equal(echoesExample(reading({area:EXAMPLES[0].area})),true);
  assert.equal(echoesExample(reading({road:`${EXAMPLES[1].area} 보기로`})),true);
  assert.equal(echoesExample(reading({area:'서울 가구 나동',road:'서울 가구 보기로'})),false);
  assert.equal(echoesExample(null),false);
});
