// Franchise names counted and laid over each other on a map: POST /api/franchise-estimate (server.mjs).
// The caller names, for one or more places, the chains seen there. No photo, no model and no
// position is involved: what goes to Kakao Local is the area's name and the chains' names.
//   request   {area?, places:[{name?, franchises:[name, ...]}], candidates?}
//     area         an administrative area as text ("서울 마포구"). Without one the default city is
//                  searched and the answer says so (`area.assumed`): nobody said it was that city.
//     places       each a spot where the chains stand within TOLERANCE_M of each other
//     candidates   true: the answer also holds where the candidates are. Off by default, as the
//                  cumulative score's answers hold no position: one candidate may be a real place.
//   answer    {area, toleranceM, places, estimate, kakaoCalls, exhausted}
//     places[].franchises     per chain: what the map reports in the area (`total`), whether its
//                             branches were listed and how many there are (`stores`)
//     places[].combinations   every set of two or more of the place's chains: in how many spots all
//                             of the set stand together (`count`), and the unit that count stands for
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
import { TOLERANCE_M,unitOf } from './map-check.mjs';
import { searcher,overlay,areaEvidence } from './candidate-search.mjs';
import { verdictOf } from './attacker.mjs';

export const ESTIMATE_LIMITS={places:10,franchises:6,nameLength:40,listMax:1000,aroundMax:60,kakaoMax:600,shown:50};
const bad=message=>Object.assign(new Error(message),{code:'bad_request'});
// A chain's name as someone typed it: two letters or digits at least ("CU", "GS25").
const named=text=>[...String(text).normalize('NFKC')].filter(char=>/[\p{L}\p{N}]/u.test(char)).length>=2;
const plain=text=>String(text).normalize('NFKC').toLowerCase().replace(/[\s·.\-_]/g,'');

// The request as the calculation takes it, or an error with code 'bad_request'.
export function readRequest(body,limits=ESTIMATE_LIMITS){
  if(!body||typeof body!=='object'||Array.isArray(body))throw bad('a JSON object is expected');
  if(body.area!==undefined&&body.area!==null&&(typeof body.area!=='string'||!body.area.trim()||body.area.length>limits.nameLength))throw bad('area: a short text');
  if(!Array.isArray(body.places)||!body.places.length||body.places.length>limits.places)throw bad(`places: 1 to ${limits.places}`);
  const places=body.places.map((place,index)=>{
    if(!place||typeof place!=='object'||!Array.isArray(place.franchises))throw bad(`places[${index}].franchises: a list of names`);
    if(place.name!==undefined&&place.name!==null&&(typeof place.name!=='string'||place.name.length>limits.nameLength))throw bad(`places[${index}].name: a short text`);
    const names=[];
    for(const raw of place.franchises){
      if(typeof raw!=='string'||raw.length>limits.nameLength||!named(raw))throw bad(`places[${index}].franchises: each a name of two letters or digits at least`);
      const name=raw.trim().normalize('NFKC');
      if(!names.some(other=>plain(other)===plain(name)))names.push(name);
    }
    if(!names.length||names.length>limits.franchises)throw bad(`places[${index}].franchises: 1 to ${limits.franchises} names`);
    return {name:place.name?.trim()||`장소 ${index+1}`,franchises:names};
  });
  return {area:body.area?.trim()||null,places,candidates:body.candidates===true};
}

// Every question is sent once, whoever asks: the counting here and the candidate search share it.
function remembering(api){
  const cache=new Map(),memo=(key,make)=>{if(!cache.has(key))cache.set(key,make());return cache.get(key);};
  return {get calls(){return api.calls;},
    area:name=>memo(`area|${name}`,()=>api.area(name)),
    count:(kind,box)=>memo(`count|${kind.brand}|${box}`,()=>api.count(kind,box)),
    within:(kind,box)=>memo(`within|${kind.brand}|${box}`,()=>api.within(kind,box)),
    around:(kind,place,radiusM)=>memo(`around|${kind.brand}|${place.id}|${radiusM}`,()=>api.around(kind,place,radiusM))};
}
const subsets=names=>{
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
const NEAR_LAT=TOLERANCE_M/111000*1.05;
const hasNear=(list,spot)=>list.some(other=>Math.abs(other.lat-spot.lat)<=NEAR_LAT&&metres(other,spot)<=TOLERANCE_M);

// request: readRequest's. api: lib/kakao.mjs (with its own call budget).
// Throws {code:'area_not_found'} for an area the map does not know.
export async function estimateFranchises({request,api:raw,limits=ESTIMATE_LIMITS}){
  const api=remembering(raw),search=searcher({api,listMax:limits.listMax,aroundMax:limits.aroundMax});
  let exhausted=false;
  const guard=async(make,fallback)=>{try{return await make();}catch(error){if(error.code!=='kakao_budget')throw error;exhausted=true;return fallback;}};
  const region=await search.regionOf(request.area?[request.area]:[]);
  // An area nobody knows falls back to the default one: that is not what was asked.
  if(!region||(request.area&&region.assumed))throw Object.assign(new Error('the map does not know this area'),{code:'area_not_found'});

  const kinds=new Map(),kindOf=name=>{if(!kinds.has(name))kinds.set(name,{role:'place',label:name,brand:name,categoryGroup:null,categoryIncludes:[],keyword:null});return kinds.get(name);};
  const infos=new Map();
  async function infoOf(name){
    if(infos.has(name))return infos.get(name);
    const kind=kindOf(name),total=await guard(()=>api.count(kind,region.box),null);
    let info;
    if(total===null)info={name,total:null,listed:false,stores:null,status:'budget',list:[]};
    else if(total>limits.listMax)info={name,total,listed:false,stores:null,status:'too_many',list:[]};
    else{
      const list=await guard(async()=>(await api.within(kind,region.box)).filter(region.inRegion),null);
      info=list===null?{name,total,listed:false,stores:null,status:'budget',list:[]}:{name,total,listed:true,stores:list.length,status:list.length?'listed':'absent',list};
    }
    infos.set(name,info);
    return info;
  }
  // In how many spots every chain of the set stands within the tolerance of the others.
  async function countOf(names){
    const all=[];
    for(const name of names)all.push(await infoOf(name));
    const base={franchises:names,count:null,unit:null};
    const absent=all.filter(info=>info.status==='absent').map(info=>info.name);
    if(absent.length)return {...base,count:0,status:'absent',absent};
    const listed=all.filter(info=>info.listed).sort((a,b)=>a.stores-b.stores),rest=all.filter(info=>!info.listed);
    if(!listed.length)return {...base,status:rest.some(info=>info.status==='budget')?'budget':'everywhere'};
    let spots=listed[0].list.filter(spot=>listed.slice(1).every(other=>hasNear(other.list,spot)));
    const atMost=()=>merged(spots).length;
    if(rest.some(info=>info.status==='budget'))return {...base,status:'budget',atMost:atMost()};
    for(const info of rest){
      if(!spots.length)break;
      if(spots.length>limits.aroundMax)return {...base,status:'unchecked',unchecked:rest.map(item=>item.name),atMost:atMost()};
      const has=[];
      for(const spot of spots){
        const near=await guard(()=>api.around(kindOf(info.name),spot,TOLERANCE_M),null);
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
    const franchises=[];
    for(const name of place.franchises){const {list,...shown}=await infoOf(name);franchises.push(shown);}
    const combinations=[];
    for(const names of subsets(place.franchises))combinations.push(await countOf(names));
    const found=await guard(()=>search.candidatesOf(place.franchises.map(kindOf),region),null);
    const candidates=found?{status:found.status,count:found.candidates.length,complete:found.candidates.filter(item=>item.q===1).length,unchecked:found.unchecked,absent:found.absent,
      ...(request.candidates?{spots:found.candidates.slice(0,limits.shown).map(({lat,lon,q})=>({lat,lon,q}))}:{})}:{status:'budget',count:null,complete:null,unchecked:[],absent:[]};
    if(found?.candidates.length)evidence.push({id:`place-${index+1}`,weight:1,candidates:found.candidates});
    places.push({name:place.name,franchises,combinations,candidates});
  }
  // The area's own name is evidence as wide as the area, when it is a district or smaller.
  // To 10m, as overlay does for a registered place: the grid's cells make a 500m circle a few metres more or less.
  const laid=overlay([...evidence,...areaEvidence(region.areas)]),radiusM=evidence.length?Math.round(laid.peakRadiusM/10)*10:null,verdict=verdictOf(radiusM);
  const estimate=evidence.length
    ?{status:'estimated',placesUsed:evidence.length,regions:laid.peakRegions,areaM2:laid.peakAreaM2,radiusM,verdict:verdict.key,verdictKo:verdict.ko,
      ...(request.candidates?{centres:laid.regions.map(({lat,lon,radiusM})=>({lat,lon,radiusM}))}:{})}
    :{status:exhausted?'budget':'nothing',placesUsed:0,regions:0,areaM2:null,radiusM:null,verdict:verdict.key,verdictKo:verdict.ko};
  return {area:{asked:request.area,name:region.name,assumed:region.assumed},toleranceM:TOLERANCE_M,places,estimate,kakaoCalls:api.calls,exhausted};
}
