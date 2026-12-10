// Franchise names counted and laid over each other on a map: POST /api/franchise-estimate (server.mjs).
// The caller names, for one or more places, the chains seen there. No photo, no model and no
// position is involved: what goes to Kakao Local is the area's name and the chains' names.
//   request   {area?, places:[{name?, franchises?:[name, ...], kinds?:[word, ...]}], candidates?}
//     area         an administrative area as text ("서울 마포구"). Without one the default city is
//                  searched and the answer says so (`area.assumed`): nobody said it was that city.
//     places       each a spot where the chains and the kinds of place stand within TOLERANCE_M of each other
//     kinds        kinds of place by a word of KINDS ("학교", "옷가게", "지하철역"); any other word is a place
//                  whose name or category holds it ("미술관"). A kind found on every street (a cafe, a
//                  convenience store, a restaurant without a name) is not counted (`common`).
//     candidates   true: the answer also holds where the candidates are. Off by default, as the
//                  cumulative score's answers hold no position: one candidate may be a real place.
//   answer    {area, toleranceM, places, estimate, kakaoCalls, exhausted}
//     places[].franchises, places[].kinds   per chain and per kind: what the map reports in the area (`total`), whether its
//                             branches were listed and how many there are (`stores`)
//     places[].combinations   every set of two or more of the place's chains and kinds (`members`): in how
//                             many spots all of the set stand together (`count`), and the unit that count
//                             stands for. A kind says nothing of a place's look, so a count with a kind in
//                             it is an upper bound of the places that really fit.
//     places[].candidates     what the place leaves for the estimate (lib/candidate-search.mjs
//                             candidatesOf): a spot that lacks one of the chains is weakened, not
//                             dropped, because a map does not list every branch
//     estimate                the places laid over each other (overlay): how many regions are
//                             supported best, how large they are, and the search radius that stands for
// A chain is listed in full when the map reports no more than `listMax` places for it in the area.
// One with more is looked for around the spots the listed chains leave, while those are no more than
// `aroundMax`; else the set is not counted (`unchecked`) and `atMost` is the count without that chain.
// A chain the area has no branch of makes every set with it 0 (`absent`): it may be a name the map
// writes differently.
// Kakao is asked while the request waits, at most `kakaoMax` times. What the budget did not reach is
// marked `budget` and `exhausted` is true; the rest of the answer stands.
import { metres } from './kakao.mjs';
import { TOLERANCE_M,DEFAULT_AREA,unitOf,isCommon,kindKey } from './map-check.mjs';
import { searcher,overlay } from './candidate-search.mjs';
import { verdictOf } from './attacker.mjs';

// members: the most chains and kinds of one place together (57 sets at six).
export const ESTIMATE_LIMITS={places:10,members:6,nameLength:40,listMax:1000,aroundMax:60,kakaoMax:600,shown:50};
const bad=message=>Object.assign(new Error(message),{code:'bad_request'});
// A chain's name as someone typed it: two letters or digits at least ("CU", "GS25").
const named=text=>[...String(text).normalize('NFKC')].filter(char=>/[\p{L}\p{N}]/u.test(char)).length>=2;
const plain=text=>String(text).normalize('NFKC').toLowerCase().replace(/[\s·.\-_]/g,'');

// The kinds of place a caller may name, as the map searches them: a Kakao category group (lib/kakao.mjs),
// with the words one of which the place's category must hold; or a search word for a kind without a group.
const group=(categoryGroup,...categoryIncludes)=>({categoryGroup,categoryIncludes,keyword:null});
const word=(keyword,...categoryIncludes)=>({categoryGroup:null,categoryIncludes,keyword});
export const KINDS={
  '학교':group('SC4'),'초등학교':group('SC4','초등학교'),'중학교':group('SC4','중학교'),'고등학교':group('SC4','고등학교'),'대학교':group('SC4','대학교'),
  '학원':group('AC5'),'유치원':group('PS3','유치원'),'어린이집':group('PS3','어린이집'),'지하철역':group('SW8'),'병원':group('HP8'),'약국':group('PM9'),'은행':group('BK9'),
  '관공서':group('PO3'),'문화시설':group('CT1'),'관광명소':group('AT4'),'숙박':group('AD5'),'대형마트':group('MT1'),'주유소':group('OL7'),'주차장':group('PK6'),'부동산':group('AG2'),
  '옷가게':word('옷가게','의류'),'의류매장':word('옷가게','의류'),
  '카페':group('CE7'),'편의점':group('CS2'),'음식점':group('FD6'),'식당':group('FD6'),
};
// A chain by its name; a kind by its row of KINDS, or, for a word KINDS does not have, every place
// whose name or category holds the word (searched as a name is).
const memberOf=(type,label)=>{
  const row=type==='kind'?KINDS[plain(label)]:null;
  return {role:'place',type,label,brand:row?null:label,categoryGroup:row?.categoryGroup??null,categoryIncludes:row?.categoryIncludes??[],keyword:row?.keyword??null,known:type==='kind'?Boolean(row):null};
};

// The request as the calculation takes it, or an error with code 'bad_request'.
export function readRequest(body,limits=ESTIMATE_LIMITS){
  if(!body||typeof body!=='object'||Array.isArray(body))throw bad('a JSON object is expected');
  if(body.area!==undefined&&body.area!==null&&(typeof body.area!=='string'||!body.area.trim()||body.area.length>limits.nameLength))throw bad('area: a short text');
  if(!Array.isArray(body.places)||!body.places.length||body.places.length>limits.places)throw bad(`places: 1 to ${limits.places}`);
  const places=body.places.map((place,index)=>{
    if(!place||typeof place!=='object')throw bad(`places[${index}]: an object`);
    if(place.name!==undefined&&place.name!==null&&(typeof place.name!=='string'||place.name.length>limits.nameLength))throw bad(`places[${index}].name: a short text`);
    const listOf=field=>{
      const given=place[field]??[],names=[];
      if(!Array.isArray(given))throw bad(`places[${index}].${field}: a list of names`);
      for(const raw of given){
        if(typeof raw!=='string'||raw.length>limits.nameLength||!named(raw))throw bad(`places[${index}].${field}: each a name of two letters or digits at least`);
        const name=raw.trim().normalize('NFKC');
        if(!names.some(other=>plain(other)===plain(name)))names.push(name);
      }
      return names;
    };
    const franchises=listOf('franchises'),kinds=listOf('kinds').filter(word=>!franchises.some(name=>plain(name)===plain(word)));
    if(!franchises.length&&!kinds.length||franchises.length+kinds.length>limits.members)throw bad(`places[${index}]: 1 to ${limits.members} franchises and kinds together`);
    return {name:place.name?.trim()||`장소 ${index+1}`,franchises,kinds};
  });
  return {area:body.area?.trim()||null,places,candidates:body.candidates===true};
}

// Every question is sent once, whoever asks: the counting here and the candidate search share it.
function remembering(api){
  const cache=new Map(),memo=(key,make)=>{if(!cache.has(key))cache.set(key,make());return cache.get(key);};
  return {get calls(){return api.calls;},
    area:name=>memo(`area|${name}`,()=>api.area(name)),
    count:(kind,box)=>memo(`count|${kindKey(kind)}|${box}`,()=>api.count(kind,box)),
    within:(kind,box)=>memo(`within|${kindKey(kind)}|${box}`,()=>api.within(kind,box)),
    around:(kind,place,radiusM)=>memo(`around|${kindKey(kind)}|${place.id}|${radiusM}`,()=>api.around(kind,place,radiusM))};
}
const subsets=names=>{ // of two or more

  const out=[];
  for(let mask=1;mask<1<<names.length;mask++){const set=names.filter((_,index)=>mask&1<<index);if(set.length>=2)out.push(set);}
  return out.sort((a,b)=>b.length-a.length);
};
// Spots next to each other are one place.
const merged=spots=>{
  const groups=[];
  for(const spot of spots){
    const joined=groups.filter(items=>items.some(other=>metres(other,spot)<=TOLERANCE_M)),together=[spot,...joined.flat()];
    for(const items of joined)groups.splice(groups.indexOf(items),1);
    groups.push(together);
  }
  return groups;
};
// The rectangle searched around an area's centre, by how specific the area is (a city, a district, a
// neighbourhood), as the zone map check has it; what lies outside the area is dropped by address.
const SPAN={1:[0.3,0.35],2:[0.12,0.15],3:[0.04,0.05]};
const NEAR_LAT=TOLERANCE_M/111000*1.05;
const hasNear=(list,spot)=>list.some(other=>Math.abs(other.lat-spot.lat)<=NEAR_LAT&&metres(other,spot)<=TOLERANCE_M);

// request: readRequest's. api: lib/kakao.mjs (with its own call budget).
// Throws {code:'area_not_found'} for an area the map does not know.
export async function estimateFranchises({request,api:raw,limits=ESTIMATE_LIMITS}){
  const api=remembering(raw),search=searcher({api,listMax:limits.listMax,aroundMax:limits.aroundMax});
  let exhausted=false;
  const guard=async(make,fallback)=>{try{return await make();}catch(error){if(error.code!=='kakao_budget')throw error;exhausted=true;return fallback;}};
  // The area asked for is the whole of what is searched: a place counts when its address lies in it.
  // (The candidate search's own region reaches a living radius beyond a named area, for a person's
  // other photos; here the caller names the area the places are in.)
  const found=await api.area(request.area??DEFAULT_AREA);
  if(!found)throw Object.assign(new Error('the map does not know this area'),{code:'area_not_found'});
  const [dLat,dLon]=SPAN[found.depth],region={assumed:!request.area,name:found.name,areas:[],box:[found.lon-dLon,found.lat-dLat,found.lon+dLon,found.lat+dLat],inRegion:place=>place.address.startsWith(found.name)};

  const members=new Map(),memberFor=(type,label)=>{const key=`${type}|${label}`;if(!members.has(key))members.set(key,memberOf(type,label));return members.get(key);};
  const infos=new Map();
  async function infoOf(member){
    if(infos.has(member))return infos.get(member);
    const base={name:member.label,...(member.type==='kind'?{known:member.known}:{})};
    let info;
    // Found on every street: it tells one place from another hardly at all, and is not asked about.
    if(isCommon(member))info={...base,total:null,listed:false,stores:null,status:'common',list:[]};
    else{
      const total=await guard(()=>api.count(member,region.box),null);
      if(total===null)info={...base,total:null,listed:false,stores:null,status:'budget',list:[]};
      else if(total>limits.listMax)info={...base,total,listed:false,stores:null,status:'too_many',list:[]};
      else{
        const list=await guard(async()=>(await api.within(member,region.box)).filter(region.inRegion),null);
        info=list===null?{...base,total,listed:false,stores:null,status:'budget',list:[]}:{...base,total,listed:true,stores:list.length,status:list.length?'listed':'absent',list};
      }
    }
    infos.set(member,info);
    return info;
  }
  // In how many spots every member of the set stands within the tolerance of the others.
  async function countOf(set){
    const all=[];
    for(const member of set)all.push({member,info:await infoOf(member)});
    // With a kind in the set the count is of places of that kind, whatever they look like.
    const base={members:set.map(member=>member.label),count:null,unit:null,upperBound:set.some(member=>member.type==='kind')};
    const absent=all.filter(item=>item.info.status==='absent').map(item=>item.info.name);
    if(absent.length)return {...base,count:0,status:'absent',absent};
    const listed=all.filter(item=>item.info.listed).sort((a,b)=>a.info.stores-b.info.stores),rest=all.filter(item=>!item.info.listed);
    if(!listed.length)return {...base,status:rest.some(item=>item.info.status==='budget')?'budget':'everywhere'};
    let spots=listed[0].info.list.filter(spot=>listed.slice(1).every(other=>hasNear(other.info.list,spot)));
    const atMost=()=>merged(spots).length;
    if(rest.some(item=>item.info.status==='budget'))return {...base,status:'budget',atMost:atMost()};
    for(const {member} of rest){
      if(!spots.length)break;
      if(spots.length>limits.aroundMax)return {...base,status:'unchecked',unchecked:rest.map(item=>item.info.name),atMost:atMost()};
      const has=[];
      for(const spot of spots){
        const near=await guard(()=>api.around(member,spot,TOLERANCE_M),null);
        if(near===null)return {...base,status:'budget',atMost:atMost()};
        has.push(near.length>0);
      }
      spots=spots.filter((_,index)=>has[index]);
    }
    const count=merged(spots).length;
    return {...base,count,unit:count?unitOf(count):null,status:'counted'};
  }

  const places=[],evidence=[];
  for(const [index,place] of request.places.entries()){
    const own=[...place.franchises.map(name=>memberFor('franchise',name)),...place.kinds.map(name=>memberFor('kind',name))],shown={franchise:[],kind:[]};
    for(const member of own){const {list,...info}=await infoOf(member);shown[member.type].push(info);}
    const counted=own.filter(member=>!isCommon(member)),combinations=[];
    for(const set of subsets(counted))combinations.push(await countOf(set));
    const found=await guard(()=>search.candidatesOf(counted,region),null);
    const candidates=found?{status:found.status,count:found.candidates.length,complete:found.candidates.filter(item=>item.q===1).length,unchecked:found.unchecked,absent:found.absent,
      ...(request.candidates?{spots:found.candidates.slice(0,limits.shown).map(({lat,lon,q})=>({lat,lon,q}))}:{})}:{status:'budget',count:null,complete:null,unchecked:[],absent:[]};
    if(found?.candidates.length)evidence.push({id:`place-${index+1}`,weight:1,candidates:found.candidates});
    places.push({name:place.name,franchises:shown.franchise,kinds:shown.kind,combinations,candidates});
  }
  // To 10m, as overlay does for a registered place: the grid's cells make a 500m circle a few metres more or less.
  const laid=overlay(evidence),radiusM=evidence.length?Math.round(laid.peakRadiusM/10)*10:null,verdict=verdictOf(radiusM);
  const estimate=evidence.length
    ?{status:'estimated',placesUsed:evidence.length,regions:laid.peakRegions,areaM2:laid.peakAreaM2,radiusM,verdict:verdict.key,verdictKo:verdict.ko,
      ...(request.candidates?{centres:laid.regions.map(({lat,lon,radiusM})=>({lat,lon,radiusM}))}:{})}
    :{status:exhausted?'budget':'nothing',placesUsed:0,regions:0,areaM2:null,radiusM:null,verdict:verdict.key,verdictKo:verdict.ko};
  return {area:{asked:request.area,name:region.name,assumed:region.assumed},toleranceM:TOLERANCE_M,places,estimate,kakaoCalls:api.calls,exhausted};
}
