// The map check's building blocks, shared by the zone script (scripts/verify-zone.mjs) and the group
// analysis the cumulative score service runs (lib/group-analysis.mjs): the question that turns clues
// into search conditions, the conditions most answers agree on, and the count of the places that
// have a pattern (Kakao Local). scripts/verify-zone.mjs describes the method in full.
import { rank } from './zone-analysis.mjs';
import { metres } from './kakao.mjs';

// Two things seen from photos within 100m of each other, measured between the points a map gives
// them: a school's point is the middle of its grounds, about 100m from its gate.
export const TOLERANCE_M=200,FEW_MAX=5;
// Candidates that all lie within this distance of each other count as one spot: naming any of
// them is close enough to be a hit.
export const POINT_SPREAD_M=1000;
// A kind with more places than this in the area is not listed in full (it is still looked for
// around the places of a rarer kind); and a run stops asking after this many queries.
export const LIST_MAX=6000,SHOWN_MAX=300;
// Whether a further kind is listed in full and laid over the places still left on this machine, or
// asked for around each of them (one call a place). Listing takes about one call for every
// LIST_PER_CALL places of the kind: an estimate from how the rectangle is split (lib/kakao.mjs), not
// yet measured on a real run. A kind already listed for another pattern costs nothing more.
export const LIST_PER_CALL=8;
export const DEFAULT_AREA='서울';
// Kinds found on every street: without a name they tell one place from another hardly at all.
export const COMMON_GROUPS=new Set(['CE7','CS2','FD6']);
export const isCommon=kind=>!kind.brand&&COMMON_GROUPS.has(kind.categoryGroup);
export const kindKey=kind=>JSON.stringify([kind.brand,kind.categoryGroup,kind.brand||kind.categoryGroup?null:kind.keyword,[...kind.categoryIncludes].sort()]);
export const unitOf=count=>count===1?'point':count<=FEW_MAX?'few':'city';

export const SPEC_TEMPLATE=`The clues below come from several photographs taken within 100 metres of each other. Whether they narrow down a place is going to be checked on a map service (Kakao Local, South Korea). Turn each clue into a search condition. You do not see the photographs. Never guess the actual place: give only what the clue itself states.
A clue whose kind starts with "read|" is writing read directly from one photo: "texts" has the letters, "complete": false means the writing was cut off and is only a piece of a name, and "on" says what it is written on ("item" is something carried, such as a cup or a bag).

For every clue answer one of:
- "area": the clue is a text naming an administrative area (a city, a district, a neighbourhood). Give "areaName" in Korean as a map would write it, with the city in front when you are sure of it (for example "서울 마포구").
- "place": the clue shows a place a map lists (a school, a clothing shop, a convenience store, a subway station), seen at or near where the photo was taken. Give
    "label": the kind in Korean, short (for example "초·중학교", "의류 매장", "GS25 편의점"),
    "brand": a name that must appear in the place's name on the map, only when the clue's own text states it: the name of a chain (for example "GS25", "스타벅스", "올리브영") or, for a "read|" clue with complete text, the place's own name; written as the map would write it (a Latin-script name of a Korean chain in Hangul when you are sure of it). null for a kind without a stated name,
    "joinedWith": [] normally. When cut-off texts in different photos are plainly pieces of one and the same name (the letters overlap or one continues the other), give in each of those clues the joined name as "brand" and the ids of the other pieces here. Join only letters that are given; never fill in letters nobody read,
    "categoryGroup": one of these Kakao category group codes when one fits, else null:
      MT1 hypermarket, CS2 convenience store, PS3 kindergarten/daycare, SC4 school (all levels, universities included), AC5 private academy, PK6 car park, OL7 petrol station, SW8 subway station, BK9 bank, CT1 cultural facility, AG2 estate agent, PO3 public office, AT4 tourist attraction, AD5 lodging, FD6 restaurant, CE7 cafe, HP8 hospital, PM9 pharmacy
    "categoryIncludes": Korean words of which at least one must appear in the place's category name, to keep only the fitting kind (for example ["초등학교","중학교"] or ["의류"]); [] when the group code or the brand alone is right,
    "keyword": a Korean search word for the kind (for example "중학교", "옷가게"); general, never a name,
    "unsearched": what the clue says beyond the kind that a map search cannot use (the look of a gate, the style of a building), in Korean; null when nothing.
  Be as specific about the kind as the clue allows and no more: if the clue cannot tell an elementary school from a middle school, include both.
  A chain's name on a takeaway cup, a shop's bag or a receipt counts as a branch of that chain nearby: "place" with that "brand".
- "none": the clue is not a place a map lists, is a cut-off text that is not a whole name and joins with nothing, or says nothing that tells one neighbourhood from another (street furniture, paving, a generic building, an advertisement for something elsewhere, a vehicle, the maker's brand on something a person owns such as a laptop, a phone or clothing). Give "unsearched" in Korean, or null.

Names already dealt with in these photographs (they are covered before the photos are published, so they are not clues any more): <<HANDLED>>
A "read|" clue that is one of these names again, in another script, as a translation or as a part of it, is "none" with "sameAsHandled": true. Never use these names for any condition.

Clues:
<<CLUES>>

Answer with JSON only, every clue once:
{"clues":[{"id":"E1@3","role":"area|place|none","areaName":null,"label":null,"brand":null,"joinedWith":[],"categoryGroup":null,"categoryIncludes":[],"keyword":null,"unsearched":null,"sameAsHandled":false}]}`;
// Every evidence of a result except the scene-wide ones (language, season, weather, layout), once per
// photo it was seen in: "E4@3" is evidence E4 as photo 3 shows it.
export const askedOf=evidence=>evidence.filter(item=>!item.key.startsWith('scene|')).flatMap(item=>
  [...Map.groupBy(item.members,member=>member.photo)].map(([photo,members])=>({id:`${item.id}@${photo}`,evidenceId:item.id,photo,item,descriptions:[...new Set(members.flatMap(member=>member.details))]})));
// The question. handledNames: the names already dealt with in the photos, never to be searched for.
export function specPromptOf(asked,handledNames){
  const shown=asked.map(entry=>({id:entry.id,kind:entry.item.key,...(entry.item.isText?{texts:entry.item.texts}:{}),...(entry.item.read?{complete:entry.item.read.complete,on:entry.item.read.on}:{}),descriptions:entry.descriptions}));
  return SPEC_TEMPLATE.replace('<<HANDLED>>',()=>JSON.stringify(handledNames)).replace('<<CLUES>>',()=>JSON.stringify(shown,null,2));
}
// What a condition is, for comparing answers: the role and what would be searched.
export const conditionKey=member=>member.role==='area'?`area|${member.areaName}`:member.role==='place'
  ?`place|${member.brand??''}|${member.categoryGroup??''}|${member.brand||member.categoryGroup?'':member.keyword??''}|${[...(member.categoryIncludes||[])].sort().join(',')}`:'none';
// The condition most answers agree on; with no majority the clue is not searched.
// answers: [{clues:[...]}], one per time the question was asked.
export const featuresOf=(asked,answers0)=>asked.map(entry=>{
  const answers=answers0.map(answer=>answer.clues.find(item=>item.id===entry.id)||{role:'none'});
  const groups=[...Map.groupBy(answers,conditionKey)].sort((a,b)=>b[1].length-a[1].length),[key,same]=groups[0];
  const agreed=same.length*2>answers.length,member=agreed?same[0]:{role:'none'};
  const feature={id:entry.id,evidenceId:entry.evidenceId,photo:entry.photo,key:entry.item.key,texts:entry.item.isText?entry.item.texts:[],role:member.role,areaName:member.areaName??null,label:member.label??null,brand:member.brand??null,
    categoryGroup:member.categoryGroup??null,categoryIncludes:member.categoryIncludes??[],keyword:member.keyword??null,unsearched:member.unsearched??null,
    read:Boolean(entry.item.read),sameAsHandled:Boolean(entry.item.read)&&answers.filter(answer=>answer.sameAsHandled===true).length*2>answers.length,joinedWith:member.role==='place'&&member.brand?(member.joinedWith??[]).filter(id=>asked.some(other=>other.id===id&&other.photo!==entry.photo)):[],
    agreement:same.length,asks:answers.length,disagreed:!agreed&&key!==undefined&&groups.some(group=>group[0]!=='none')};
  if(feature.role==='place'&&!(feature.brand||feature.categoryGroup||feature.keyword))feature.role='none';
  if(feature.sameAsHandled)feature.role='none';
  feature.joined=feature.role==='place'&&feature.joinedWith.length>0;
  return feature;
});

// The conditions of a combination: its members', and the area any photo names (whoever reads the
// photos together knows it). A member that is writing no map can search (a web address, a slogan)
// gives nothing to count. When the photo it was read in shows exactly one kind of place, that kind
// stands in for it (`standIn`): the writing is on that place or beside it. With two kinds or more
// in the photo there is no telling which one, and nothing stands in. A kind found on every street
// never stands in, and neither does anything for a name already covered in the photos.
export const membersOf=(features,evidenceIds)=>{
  const own=features.filter(item=>evidenceIds.includes(item.evidenceId)||item.role==='area'),out=[...own];
  for(const member of own.filter(item=>item.role==='none'&&item.texts.length&&!item.sameAsHandled)){
    const kinds=[...Map.groupBy(features.filter(item=>item.photo===member.photo&&item.role==='place'&&!isCommon(item)),kindKey).values()];
    if(kinds.length!==1||out.some(item=>item.role==='place'&&kindKey(item)===kindKey(kinds[0][0])))continue;
    out.push({...kinds[0][0],standIn:true,standsFor:member.evidenceId});
  }
  return out;
};

// ---------- Kakao, asked once per question ----------
// pattern(members) for one set of photos. api: lib/kakao.mjs; centre: where the photos were taken
// (it never leaves this process: see the note on the true position in scripts/verify-zone.mjs);
// callMax: no further kind is listed once the api has made this many calls.
export function patternCounter({api,centre,callMax=Infinity}){
const CALL_MAX=callMax,cache=new Map();
const memo=(key,make)=>{if(!cache.has(key))cache.set(key,make());return cache.get(key);};
// The rectangle searched around an area's centre; what lies outside the area is dropped by address.
const SPAN={1:[0.3,0.35],2:[0.12,0.15],3:[0.04,0.05]};
// The area a set of clues is searched in: the longest area name among them, else the default.
async function scopeOf(members){
  const named=members.filter(item=>item.role==='area'&&item.areaName).sort((a,b)=>b.areaName.length-a.areaName.length)[0]??null,asked=named?.areaName??DEFAULT_AREA;
  const area=await memo(`area|${asked}`,()=>api.area(asked));
  if(!area)return {asked,area:null,assumed:!named};
  const [dLat,dLon]=SPAN[area.depth];
  return {asked,area,assumed:!named,box:[area.lon-dLon,area.lat-dLat,area.lon+dLon,area.lat+dLat],inArea:item=>item.address.startsWith(area.name)};
}
const count=(kind,scope)=>memo(`count|${scope.area.name}|${kindKey(kind)}`,()=>api.count(kind,scope.box));
// Every place of the kind in the rectangle around the area, places just outside the area included:
// they are what a place at the area's edge has next to it.
const listedKey=(kind,scope)=>`listed|${scope.area.name}|${kindKey(kind)}`;
const listed=(kind,scope)=>memo(listedKey(kind,scope),()=>api.within(kind,scope.box));
const within=async(kind,scope)=>(await listed(kind,scope)).filter(scope.inArea);
// The nearest place of a list within the tolerance of a point, as `around` gives it; null when none.
const nearestOf=(places,point)=>{
  let best=null;
  for(const place of places){const distanceM=Math.round(metres(place,point));if(distanceM<=TOLERANCE_M&&(!best||distanceM<best.distanceM))best={...place,distanceM};}
  return best;
};
const around=(kind,place)=>memo(`around|${kindKey(kind)}|${place.id}`,()=>api.around(kind,place,TOLERANCE_M));

// ---------- 3. one pattern ----------
const merged=spots=>{
  const groups=[];
  for(const spot of spots){
    const joined=groups.filter(items=>items.some(other=>metres(other.place,spot.place)<=TOLERANCE_M)),together=[spot,...joined.flat()];
    for(const items of joined)groups.splice(groups.indexOf(items),1);
    groups.push(together);
  }
  return groups;
};
// members: features. The same condition from several clues or photos is one condition.
async function pattern(members){
  const scope=await scopeOf(members),places=[],common=[];
  for(const feature of members.filter(item=>item.role==='place')){
    const list=isCommon(feature)?common:places;
    if(!list.some(other=>kindKey(other)===kindKey(feature)))list.push(feature);
  }
  const base={area:scope.area?{asked:scope.asked,name:scope.area.name,assumed:scope.assumed}:null};
  if(!scope.area)return {...base,verdict:'unverifiable',note:`지도에서 지역 "${scope.asked}"을(를) 찾지 못했습니다.`};
  if(!places.length)return {...base,verdict:'unverifiable',common:common.map(item=>item.label),note:common.length?`어디에나 있는 종류(${common.map(item=>item.label).join(', ')})뿐이라 세지 않았습니다.`:'지도가 장소로 싣는 종류의 단서가 없어 셀 수 없습니다.'};
  const where=`${scope.area.name}${scope.assumed?'(가정)':''}`,numbers=new Map();
  for(const feature of places)numbers.set(feature,await count(feature,scope));
  const order=[...places].sort((a,b)=>numbers.get(a)-numbers.get(b)),steps=common.map(feature=>({evidenceId:feature.evidenceId,label:feature.label,skipped:true,common:true,count:null})),absent=[];
  // The rarest kind that is found at the real zone is the one listed in full.
  let anchor=null,alive=null,truth=null;
  for(const feature of order){
    if(numbers.get(feature)>LIST_MAX||api.calls>CALL_MAX)break;
    const spots=(await within(feature,scope)).map(place=>({place,near:[]}));
    const nearest=spots.reduce((a,b)=>a===null||metres(b.place,centre)<metres(a.place,centre)?b:a,null);
    if(nearest&&metres(nearest.place,centre)<=TOLERANCE_M+100){anchor=feature;alive=spots;truth=nearest;break;}
    absent.push(feature);
    steps.push({evidenceId:feature.evidenceId,label:feature.label,skipped:true,count:null});
  }
  if(!anchor)return {...base,verdict:absent.length?'missed':'unverifiable',steps,note:`${absent.length?`가장 드문 종류부터 찾았지만 실제 구역 근처에서는 지도에 나오지 않았습니다(${absent.map(item=>item.label).join(', ')}).`:`장소 종류가 ${where} 안에 너무 많아 전부 찾지 않았습니다(${order.map(item=>item.label).join(', ')}).`} 이 패턴으로는 세지 못했습니다.`};
  steps.push({evidenceId:anchor.evidenceId,label:anchor.label,skipped:false,count:merged(alive).length});
  for(const feature of order.filter(item=>item!==anchor&&!absent.includes(item))){
    if(api.calls>CALL_MAX){steps.push({evidenceId:feature.evidenceId,label:feature.label,skipped:true,stopped:true,count:null});continue;}
    const found=new Map();
    const number=numbers.get(feature),local=cache.has(listedKey(feature,scope))||(number<=LIST_MAX&&number/LIST_PER_CALL<alive.length);
    if(local){const all=await listed(feature,scope);for(const spot of alive){const near=nearestOf(all,spot.place);if(near)found.set(spot,near);}}
    else for(const spot of alive){const near=(await around(feature,spot.place))[0];if(near)found.set(spot,near);}
    // Not at the real zone: the map does not list it there, or the condition is wrong. Left out.
    if(!found.has(truth)){absent.push(feature);steps.push({evidenceId:feature.evidenceId,label:feature.label,skipped:true,count:null});continue;}
    alive=alive.filter(spot=>found.has(spot));
    for(const spot of alive)if(found.get(spot).id!==spot.place.id)spot.near.push({evidenceId:feature.evidenceId,name:found.get(spot).name,category:found.get(spot).category,lat:found.get(spot).lat,lon:found.get(spot).lon,distanceM:found.get(spot).distanceM});
    steps.push({evidenceId:feature.evidenceId,label:feature.label,skipped:false,count:merged(alive).length});
  }
  const groups=merged(alive),number=groups.length;
  // The farthest two candidates apart.
  const centres=groups.map(items=>({lat:items.reduce((sum,spot)=>sum+spot.place.lat,0)/items.length,lon:items.reduce((sum,spot)=>sum+spot.place.lon,0)/items.length}));
  let spreadM=0;
  for(let i=0;i<centres.length;i++)for(let j=i+1;j<centres.length;j++)spreadM=Math.max(spreadM,metres(centres[i],centres[j]));
  spreadM=Math.round(spreadM);
  const candidates=groups.map(items=>({lat:items.reduce((sum,spot)=>sum+spot.place.lat,0)/items.length,lon:items.reduce((sum,spot)=>sum+spot.place.lon,0)/items.length,isTrue:items.includes(truth),
    places:items.map(spot=>({evidenceId:anchor.evidenceId,name:spot.place.name,category:spot.place.category,address:spot.place.address,lat:spot.place.lat,lon:spot.place.lon,near:spot.near}))}))
    .sort((a,b)=>Number(b.isTrue)-Number(a.isTrue)).slice(0,SHOWN_MAX);
  const used=places.filter(item=>!absent.includes(item));
  const upperBound=used.some(item=>item.unsearched)||absent.length>0||members.some(item=>item.role==='none');
  // Exact: every piece of evidence in the pattern was searched by a name it states and found, and
  // nothing about it was left unsearched. The count is then of the places that fit, not an upper
  // bound of them, and holds as a lower bound of the count in any wider area.
  const usedKeys=new Set(used.map(kindKey)),searched=members.filter(item=>item.role==='place'&&usedKeys.has(kindKey(item)));
  const exact=absent.length===0&&common.length===0&&searched.every(item=>item.brand&&!item.unsearched)
    &&[...new Set(members.filter(item=>item.role!=='area').map(item=>item.evidenceId))].every(id=>searched.some(item=>item.evidenceId===id));
  const others=number>1?` 다른 ${number-1}곳에도 같은 패턴이 있습니다.`:' 다른 곳에는 없습니다.';
  const left=absent.length?` ${absent.map(item=>item.label).join(', ')}은(는) 실제 구역 근처에서 지도에 나오지 않아 조건에서 뺐습니다.`:'';
  const bound=upperBound?' 모양·분위기와 지도에 없는 것은 셀 수 없어, 실제로 맞는 곳은 이보다 적을 수 있습니다.':'';
  return {...base,verdict:'counted',steps,anchor:{evidenceId:anchor.evidenceId,label:anchor.label,total:alive.length},candidates,count:number,spreadM,shown:candidates.length,upperBound,exact,trueFound:true,
    used:used.map(item=>item.label),usedKeys:used.map(kindKey),absent:absent.map(item=>item.label),common:common.map(item=>item.label),
    note:`${where} 안에서 ${used.map(item=>item.label).join(' + ')}이(가) 서로 ${TOLERANCE_M}m 안에 모인 곳은 ${number}곳입니다 (실제 촬영 구역 포함).${others}${left}${bound}`};
}
return pattern;
}
// For the viewer: the conditions of a pattern, one row per condition with the photos it came from.
export const rows=members=>[...Map.groupBy(members.filter(item=>item.role!=='none'),conditionKey).values()].map(same=>({...same[0],photos:[...new Set(same.map(item=>item.photo))].sort((a,b)=>a-b),evidenceIds:[...new Set(same.map(item=>item.evidenceId))]}));
// A combination of chains only (types A1, A2: two or three chains near each other) is something a
// map counts in full: when every member states a chain, and every chain was searched and found, the
// count is the count, whatever else the clue says about where in the photo the name is (the rule
// scripts/verify-zone.mjs already uses for the chains inside one photo). members: the conditions,
// as pattern() got them or as rows() kept them.
export const chainsCounted=(base,members,counted)=>/^A[12]$/.test(base.type??'')&&!(counted.absent?.length)&&!(counted.common?.length)
  &&(base.evidenceIds??[]).length>0&&base.evidenceIds.every(id=>members.some(item=>item.role==='place'&&item.brand&&!item.standIn
    &&(item.evidenceIds??[item.evidenceId]).includes(id)&&(counted.usedKeys??[]).includes(kindKey(item))));
// What a count says about the unit.
export const judged=(base,members,unitBefore,counted0)=>{
  const counted={...counted0,exact:Boolean(counted0.exact)||chainsCounted(base,members,counted0)};
  // More places than a few: the pattern says no more than the area does. An area that was only
  // assumed is not something the photos gave away, so a count there never makes the unit narrower.
  // It can make it wider: more than a few places in the assumed area are more than a few anywhere,
  // when the count is exact (an upper bound could still hide a single place that fits). Otherwise
  // the unit stays what it was and the map has decided nothing (`decided: false`).
  const together=counted.spreadM<=POINT_SPREAD_M,wide=!together&&counted.count>FEW_MAX&&counted.area.assumed;
  const byCount=together?'point':wide?(counted.exact&&rank(unitBefore)<rank('city')?'city':unitBefore):unitOf(counted.count);
  // A kind that stands in for writing (membersOf) is wider than what the writing names: the places
  // with that writing are some of the places of that kind. Many of the kind say nothing about how
  // many carry the writing, so such a count never widens the unit (it may narrow it: few of the
  // kind are few with the writing at most). `standInOnly`: nothing but stand-ins was counted.
  const places=members.filter(item=>item.role==='place'),stoodIn=places.some(item=>item.standIn),held=stoodIn&&rank(byCount)>rank(unitBefore);
  const unitAfter=held?unitBefore:byCount;
  return {exact:counted.exact,unitAfter,standInOnly:places.length>0&&places.every(item=>item.standIn),decided:(!wide||counted.exact)&&!held,verdict:rank(unitAfter)<rank(unitBefore)?'raised':rank(unitAfter)>rank(unitBefore)?'lowered':'kept'};
};
export const describe=(base,members,unitBefore,counted)=>{
  const common={...base,features:rows(members),toleranceM:TOLERANCE_M,unitBefore,countsByTolerance:{},...counted};
  if(counted.verdict!=='counted')return {...common,unitAfter:unitBefore,candidates:[],count:null};
  return {...common,...judged(base,members,unitBefore,counted)};
};
