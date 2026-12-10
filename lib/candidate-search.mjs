// Candidate reduction: what the clues of a person's photos leave on a map. NOT part of the paper.
// The exposure score adds grades up (a point 1, a few places 0.6, a district 0.2) and takes the true
// position of every photo as known (lib/exposure-score.mjs, lib/attacker.mjs believedOf). This goes
// the way someone with only the photos would: each group of photos (one place) gives search
// conditions (lib/map-check.mjs: a kind of place, a chain's name, an area's name), the map says
// where such places are, and the places of the different groups are laid over each other, because
// one person's photos lie within a few kilometres of each other. What is left is counted.
// Nothing here is given a true position. The caller uses it afterwards, to grade: how soon the
// search reaches the registered place, and whether a group's real place was among its candidates.
//
//   1. region      where to search: the areas the person's photos name, with the living radius
//                  around them; with no such name, the default area (an assumption, marked).
//   2. candidates  per group: the places of each of its kinds, each with the group's other kinds
//                  looked for within TOLERANCE_M. A kind missing next to a place halves that place
//                  (q): the map does not list everything and a condition can be wrong, so a
//                  candidate is weakened, not thrown out. (The zone map check drops the kinds that
//                  are not at the real zone; that takes the true position.)
//                  Kinds found on every street (a cafe, a convenience store, a restaurant without
//                  a name) are not looked for. A kind too many to list is looked for around the
//                  candidates of the others; a group with nothing but such kinds gives no
//                  candidates: it is "everywhere" and narrows nothing.
//   3. overlay     support(p) = Σ over groups of weight · max over its candidates of
//                               q · w(distance(p, candidate) − uncertainty)
//                  with w the score's distance bands (500m 1, 1km 0.8, 3km 0.5). A group counts once
//                  however many candidates it has: a common kind supports every spot alike, a rare
//                  one supports few. An area's name is a candidate as wide as the area.
//   4. what is left  the best supported regions (how many, how large); and for a registered place the
//                  area supported at least as well as it: what is searched before the search gets there.
// One group alone with N candidates far apart gives N discs of 500m, a search radius of 500m·√N:
// 1 candidate is "found" (500m), up to 4 "near" (1km), up to 36 "area" (3km), more is nothing.
// Two groups whose candidates meet in one spot only leave that spot, whatever each leaves alone:
// that is what several photos add, and what adding grades up could not say.
//
// Names (added 2026-12-08). The rule sheet grades a name by what the clue's words suggest ("a common
// name", "a brand with few shops"): a guess, and a clue that lists several signs is graded once, as
// a whole. A map can count a name. So a name is counted twice (searcher.nameOf): in the whole
// country, which is what the name says alone, and in the person's region, which is what it says once
// another photo has named the area; and the names the records hold beside the conditions the
// map-check question gave become conditions too (nameFeaturesOf).
import { metres } from './kakao.mjs';
import { TOLERANCE_M,DEFAULT_AREA,isCommon,kindKey,unitOf } from './map-check.mjs';
import { BANDS,repeatOf } from './exposure-score.mjs';
import { verdictOf } from './attacker.mjs';

// One person's photos: within about this of each other (the score's widest band).
export const LIFE_M=3000;
// About how far an area reaches from the point a map gives it: a district (구), a neighbourhood (동).
// A map gives no outline, so this is a round figure; a large district reaches further.
export const AREA_RADIUS_M={2:3500,3:1000};
// A kind with more places than this in the region is not listed (it is still looked for around
// the places of the kinds that are, while those are no more than AROUND_MAX).
export const LIST_MAX=1000,AROUND_MAX=60;
// What a missing kind leaves of a candidate.
export const MISSING_Q=0.5;
const DEFAULT_SPAN=[0.3,0.35],DEG=111195,REACH_M=BANDS.at(-1).maxM,EPSILON=1e-9;
// A name with more places than one query lists (45) is not counted further: so many places bear it
// that it is a word or a large chain, not a name that tells places apart.
export const NAME_LIST_MAX=45;
// South Korea, for counting a name in the whole country.
const COUNTRY={box:[124.5,33,132,38.7],inRegion:()=>true};
// Whose lettering is a name of the place the photo shows (the lab's evidence subjects): a business's
// own sign, a building's or an institution's name, a station's or a stop's sign. Not taken: a caption
// (the owner's own words), a notice, a banner, something carried, a vehicle, a road sign (it names
// where the road leads) and an address plate (a number, or a road).
export const NAME_SUBJECTS=new Set(['shop_sign','building_sign','transit_sign']);
// Long enough to be looked for: two Hangul syllables or three other letters. Digits do not count
// ("103동" is a number; "GS25" is a chain the map-check question names).
export function nameable(text){
  const letters=[...String(text??'').normalize('NFKC')].filter(char=>/\p{L}/u.test(char)),hangul=letters.filter(char=>/\p{Script=Hangul}/u.test(char));
  return hangul.length>=2||letters.length-hangul.length>=3;
}
// The unit a count of places stands for, in the sheet's words: one place a point, up to five a few,
// more a city; nothing on the map says nothing (null). `places` null: more than could be listed.
export const nameUnit=places=>places===null?'city':places===0?null:unitOf(places);
// The names the records add to the conditions the map-check question gave.
//   asked, features  lib/map-check.mjs askedOf and featuresOf, for one group of photos
//   recordOf(entry)  => {subject, complete} of the evidence record the entry was made from, or null
// A clue the question already gave a name or an area for, or found to be a handled name read again,
// adds nothing: the question's own wording of the name stands (a chain written as the map writes it).
// A text read directly off the photo afterwards (`read`) is the question's alone to judge.
// Returns features of role 'place' whose `brand` is the text as it was read, marked `fromRecord`;
// `complete` false when only a piece of the name was read (a place whose name holds the piece fits).
export function nameFeaturesOf(asked,features,recordOf){
  const byId=new Map(features.map(feature=>[feature.id,feature]));
  return asked.flatMap(entry=>{
    const feature=byId.get(entry.id),record=entry.item.isText&&!entry.item.read?recordOf(entry):null;
    if(!record||!NAME_SUBJECTS.has(record.subject)||feature?.sameAsHandled||feature?.role==='area'||(feature?.role==='place'&&feature.brand))return [];
    const text=entry.item.texts.filter(nameable).sort((a,b)=>b.length-a.length)[0];
    if(!text)return [];
    return [{id:`${entry.id}#name`,evidenceId:entry.evidenceId,photo:entry.photo,key:entry.item.key,texts:entry.item.texts,role:'place',areaName:null,label:`"${text}"`,brand:text,categoryGroup:null,categoryIncludes:[],keyword:null,unsearched:null,
      read:false,sameAsHandled:false,joinedWith:[],joined:false,fromRecord:true,complete:record.complete!==false}];
  });
}

const bandWeight=distanceM=>{for(const band of BANDS)if(distanceM<=band.maxM)return band.w;return 0;};

// The conditions of a set of features (lib/map-check.mjs featuresOf), the same one once.
export function conditionsOf(features){
  const kinds=[],common=[];
  for(const feature of features.filter(item=>item.role==='place')){
    const list=isCommon(feature)?common:kinds;
    if(!list.some(other=>kindKey(other)===kindKey(feature)))list.push(feature);
  }
  return {areas:[...new Set(features.filter(item=>item.role==='area'&&item.areaName).map(item=>item.areaName))],kinds,common};
}
// A place seen on several days counts up to twice, as in the score.
export const weightOfDays=days=>1+repeatOf(Math.max(1,days));

// api: lib/kakao.mjs. Everything asked is kept for the life of the searcher: a kind is counted and
// listed once per region, whichever group asks.
export function searcher({api,lifeM=LIFE_M,listMax=LIST_MAX,aroundMax=AROUND_MAX,nameListMax=NAME_LIST_MAX,defaultArea=DEFAULT_AREA}){
  const cache=new Map(),memo=(key,make)=>{if(!cache.has(key))cache.set(key,make());return cache.get(key);};
  const area=name=>memo(`area|${name}`,()=>api.area(name));
  // The areas the names stand for, as far as the map knows them: [{name, lat, lon, depth, radiusM}].
  async function areasOf(names){
    const found=[];
    for(const name of names){
      const item=await area(name);
      if(item&&!found.some(other=>other.name===item.name))found.push({name:item.name,lat:item.lat,lon:item.lon,depth:item.depth,radiusM:AREA_RADIUS_M[item.depth]??null});
    }
    return found;
  }
  // Where a person's places are looked for. names: every area any of the photos names.
  //   {assumed, name, areas, box:[west,south,east,north], inRegion(place)}
  // A district or a neighbourhood: the rectangle around it, as far as it reaches plus the living
  // radius (a photo of the same person need not be inside the area another photo names). An area
  // that holds a more specific one adds nothing to the rectangle. Only a city or nothing: the whole
  // city, by address; with nothing it is the default city and `assumed`.
  async function regionOf(names){
    const known=await areasOf(names),named=known.filter(item=>item.depth>=2);
    if(!named.length){
      const whole=known[0]??await area(defaultArea).then(item=>item&&{name:item.name,lat:item.lat,lon:item.lon,depth:item.depth});
      if(!whole)return null;
      const [dLat,dLon]=DEFAULT_SPAN;
      return {assumed:!known.length,name:whole.name,areas:[],box:[whole.lon-dLon,whole.lat-dLat,whole.lon+dLon,whole.lat+dLat],inRegion:place=>place.address.startsWith(whole.name)};
    }
    const outer=named.filter(item=>!named.some(other=>other.depth>item.depth&&metres(item,other)<=item.radiusM));
    const boxes=outer.map(item=>{const reach=item.radiusM+lifeM,dLat=reach/DEG,dLon=reach/(DEG*Math.cos(item.lat*Math.PI/180));return [item.lon-dLon,item.lat-dLat,item.lon+dLon,item.lat+dLat];});
    const box=[Math.min(...boxes.map(item=>item[0])),Math.min(...boxes.map(item=>item[1])),Math.max(...boxes.map(item=>item[2])),Math.max(...boxes.map(item=>item[3]))];
    return {assumed:false,name:outer.map(item=>item.name).join(', '),areas:named,box,inRegion:()=>true};
  }
  const keyOf=region=>region.box.join(',');
  const count=(kind,region)=>memo(`count|${keyOf(region)}|${kindKey(kind)}`,()=>api.count(kind,region.box));
  const within=(kind,region)=>memo(`within|${keyOf(region)}|${kindKey(kind)}`,async()=>(await api.within(kind,region.box)).filter(region.inRegion));
  const around=(kind,place)=>memo(`around|${kindKey(kind)}|${place.id}`,()=>api.around(kind,place,TOLERANCE_M));

  // The candidates of one group: every place of every kind of it that can be listed, each with how
  // many of the group's other conditions it lacks.
  //   kinds     its place kinds that are not common (conditionsOf)
  //   ownAreas  the names of the areas the group itself names: one more condition of its place
  // Returns {status, candidates:[{lat, lon, q, places}], listedKinds, listed, checked, unchecked, absent}
  //   status   listed      at least one kind was listed
  //            no_kinds    nothing a map lists
  //            everywhere  every kind the region has is more than listMax there
  //            absent      the region has no place of any of its kinds
  //   listedKinds  the kinds whose places are the candidates
  //   checked      the kinds looked for around the candidates instead (too many to list)
  //   unchecked    the kinds not looked for: too many to list and too many candidates to look around
  //   absent       the kinds the region has no place of, or none next to any candidate: the map does
  //                not list them or the condition is wrong, and they take nothing away
  // No kind is preferred: a place of the rarer kind without the other, and a place of the other
  // without the rarer, each lack one condition. Which condition is the wrong one is not known.
  async function candidatesOf(kinds,region,{ownAreas=[]}={}){
    const none={candidates:[],listedKinds:[],listed:0,checked:[],unchecked:[],absent:[]};
    if(!kinds.length)return {status:'no_kinds',...none};
    const numbers=new Map();
    for(const kind of kinds)numbers.set(kind,await count(kind,region));
    const order=[...kinds].sort((a,b)=>numbers.get(a)-numbers.get(b)),listed=[],absent=[],checked=[],unchecked=[];
    for(const kind of order.filter(item=>numbers.get(item)<=listMax)){
      const list=await within(kind,region);
      if(list.length)listed.push({kind,list});else absent.push(kind.label);
    }
    const many=order.filter(kind=>numbers.get(kind)>listMax);
    if(!listed.length)return {...none,status:many.length?'everywhere':'absent',unchecked:many.map(kind=>kind.label),absent,fewest:many.length?numbers.get(many[0]):null};
    const spots=listed.flatMap(({kind,list})=>list.map(place=>({place,kind,missing:0})));
    for(const {kind,list} of listed)for(const spot of spots)if(spot.kind!==kind&&!list.some(other=>metres(other,spot.place)<=TOLERANCE_M))spot.missing++;
    for(const kind of many){
      if(spots.length>aroundMax){unchecked.push(kind.label);continue;}
      const has=[];
      for(const spot of spots)has.push((await around(kind,spot.place)).length>0);
      if(!has.some(Boolean)){absent.push(kind.label);continue;}
      spots.forEach((spot,index)=>{if(!has[index])spot.missing++;});
      checked.push(kind.label);
    }
    // The group's own area: a candidate well outside it lacks one condition.
    const own=(await areasOf(ownAreas)).filter(item=>item.depth>=2).sort((a,b)=>b.depth-a.depth)[0]??null;
    if(own)for(const spot of spots)if(metres(spot.place,own)>own.radiusM+BANDS[0].maxM)spot.missing++;
    // Candidates next to each other are one place: the best of them stands for it.
    const merged=[];
    for(const spot of spots){
      const joined=merged.filter(items=>items.some(other=>metres(other.place,spot.place)<=TOLERANCE_M)),together=[spot,...joined.flat()];
      for(const items of joined)merged.splice(merged.indexOf(items),1);
      merged.push(together);
    }
    const candidates=merged.map(items=>({lat:items.reduce((sum,spot)=>sum+spot.place.lat,0)/items.length,lon:items.reduce((sum,spot)=>sum+spot.place.lon,0)/items.length,
      q:MISSING_Q**Math.min(...items.map(spot=>spot.missing)),places:items.length})).sort((a,b)=>b.q-a.q);
    return {status:'listed',candidates,listedKinds:listed.map(({kind})=>kind.label),listed:spots.length,checked,unchecked,absent,ownArea:Boolean(own)};
  }
  // The places that bear a name within a scope: {total, places, spots}.
  //   total   what the map reports for the name before its own filter (lib/kakao.mjs count)
  //   places  how many places bear it, those next to each other counted once; null when `total` is
  //           more than nameListMax and they are not listed
  //   spots   [{lat, lon}] one per place counted
  async function bearing(kind,scope){
    const total=await count(kind,scope);
    if(total>nameListMax)return {total,places:null,spots:[]};
    const spots=[];
    for(const place of total?await within(kind,scope):[])if(!spots.some(other=>metres(other,place)<=TOLERANCE_M))spots.push({lat:place.lat,lon:place.lon});
    return {total,places:spots.length,spots};
  }
  // A name counted on the map: {region, country, unitInRegion, unitAlone}.
  //   region   the places that bear it in the person's region (bearing)
  //   country  the same in the whole country: what the name says with no other photo beside it.
  //            Not asked (null) when the region has no such place (the name is not on the map as it
  //            was read) or more than can be listed (the country has no fewer).
  // The units are nameUnit's: 'point', 'few', 'city', or null for a name the map does not have.
  async function nameOf(kind,region){
    const inRegion=await bearing(kind,region),unitInRegion=nameUnit(inRegion.places);
    if(!inRegion.places)return {region:inRegion,country:null,unitInRegion,unitAlone:unitInRegion};
    const country=await bearing(kind,COUNTRY);
    // The country holds no fewer than the region does.
    return {region:inRegion,country,unitInRegion,unitAlone:nameUnit(country.places===null?null:Math.max(country.places,inRegion.places))};
  }
  return {areasOf,regionOf,candidatesOf,nameOf};
}
// An area's name as evidence: one candidate as wide as the area.
export const areaEvidence=areas=>areas.filter(item=>item.radiusM).map(item=>({id:`area:${item.name}`,area:true,weight:1,candidates:[{lat:item.lat,lon:item.lon,q:1,uncertaintyM:item.radiusM}]}));

// evidence: [{id, weight, candidates:[{lat, lon, q?, uncertaintyM?}]}] (groups, and areas as areaEvidence gives them)
// registered: [{id, lat, lon}], to grade against.
// Returns
//   {evidence, peak, peakRegions, peakAreaM2, peakRadiusM,
//    regions:[{lat, lon, areaM2, radiusM}]   the largest of the best supported regions
//    places:[{id, support, share, searchAreaM2, searchRadiusM, searchRegions, verdict, supports:[{id, value}]}]}
// searchRegions: in how many separate regions the area searched before the place lies.
export function overlay(evidence,{registered=[],cellM=50,maxRegions=3}={}){
  const items=evidence.filter(item=>item.candidates.length&&item.weight>0);
  const nothing={evidence:items.length,peak:0,peakRegions:0,peakAreaM2:null,peakRadiusM:null,regions:[],
    places:registered.map(place=>({id:place.id,support:0,share:0,searchAreaM2:null,searchRadiusM:null,searchRegions:null,verdict:verdictOf(null),supports:[]}))};
  if(!items.length)return nothing;
  // A flat map in metres around the candidates (as lib/attacker.mjs planeOf).
  const scale=Math.cos(Math.round(items[0].candidates[0].lat*10)/10*Math.PI/180),to=({lat,lon})=>({x:lon*DEG*scale,y:lat*DEG}),from=({x,y})=>({lat:y/DEG,lon:x/(DEG*scale)});
  const points=items.map(item=>item.candidates.map(candidate=>({...to(candidate),q:candidate.q??1,u:candidate.uncertaintyM??0})));
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const list of points)for(const point of list){const reach=REACH_M+point.u;minX=Math.min(minX,point.x-reach);maxX=Math.max(maxX,point.x+reach);minY=Math.min(minY,point.y-reach);maxY=Math.max(maxY,point.y+reach);}
  const x0=Math.floor(minX/cellM),y0=Math.floor(minY/cellM),nx=Math.ceil(maxX/cellM)-x0+1,ny=Math.ceil(maxY/cellM)-y0+1;
  const total=new Float64Array(nx*ny),own=new Float64Array(nx*ny);
  const valueAt=(point,x,y)=>point.q*bandWeight(Math.max(0,Math.hypot(x-point.x,y-point.y)-point.u));
  items.forEach((item,index)=>{
    own.fill(0);
    for(const point of points[index]){
      const reach=REACH_M+point.u;
      const fromX=Math.max(0,Math.ceil((point.x-reach)/cellM)-x0),toX=Math.min(nx-1,Math.floor((point.x+reach)/cellM)-x0);
      const fromY=Math.max(0,Math.ceil((point.y-reach)/cellM)-y0),toY=Math.min(ny-1,Math.floor((point.y+reach)/cellM)-y0);
      for(let iy=fromY;iy<=toY;iy++){
        const y=(iy+y0)*cellM,row=iy*nx;
        for(let ix=fromX;ix<=toX;ix++){const value=valueAt(point,(ix+x0)*cellM,y);if(value>own[row+ix])own[row+ix]=value;}
      }
    }
    for(let cell=0;cell<total.length;cell++)if(own[cell])total[cell]+=item.weight*own[cell];
  });
  // The cells at or above a level, as far as they hang together: [{cells, sumX, sumY}].
  const mark=new Uint8Array(total.length);
  function regionsAt(level){
    mark.fill(0);
    const found=[];
    for(let start=0;start<total.length;start++){
      if(mark[start]||total[start]<level-EPSILON)continue;
      const queue=[start];
      mark[start]=1;
      let sumX=0,sumY=0;
      for(let head=0;head<queue.length;head++){
        const cell=queue[head],ix=cell%nx,iy=(cell-ix)/nx;
        sumX+=ix;sumY+=iy;
        if(ix>0&&!mark[cell-1]&&total[cell-1]>=level-EPSILON){mark[cell-1]=1;queue.push(cell-1);}
        if(ix<nx-1&&!mark[cell+1]&&total[cell+1]>=level-EPSILON){mark[cell+1]=1;queue.push(cell+1);}
        if(iy>0&&!mark[cell-nx]&&total[cell-nx]>=level-EPSILON){mark[cell-nx]=1;queue.push(cell-nx);}
        if(iy<ny-1&&!mark[cell+nx]&&total[cell+nx]>=level-EPSILON){mark[cell+nx]=1;queue.push(cell+nx);}
      }
      found.push({cells:queue.length,sumX,sumY});
    }
    return found;
  }
  const radiusOf=areaM2=>Math.sqrt(areaM2/Math.PI),round2=value=>Math.round(value*100)/100,cellArea=cellM*cellM;
  let peak=0;
  for(const value of total)if(value>peak)peak=value;
  const best=regionsAt(peak).sort((a,b)=>b.cells-a.cells),peakCells=best.reduce((sum,region)=>sum+region.cells,0);
  const regions=best.slice(0,maxRegions).map(region=>({...from({x:(region.sumX/region.cells+x0)*cellM,y:(region.sumY/region.cells+y0)*cellM}),areaM2:region.cells*cellArea,radiusM:Math.round(radiusOf(region.cells*cellArea))}));
  const places=registered.map(place=>{
    const spot=to(place),supports=items.map((item,index)=>({id:item.id,value:round2(item.weight*points[index].reduce((most,point)=>Math.max(most,valueAt(point,spot.x,spot.y)),0))}));
    const support=items.reduce((sum,item,index)=>sum+item.weight*points[index].reduce((most,point)=>Math.max(most,valueAt(point,spot.x,spot.y)),0),0);
    if(support<=EPSILON)return {id:place.id,support:0,share:0,searchAreaM2:null,searchRadiusM:null,searchRegions:null,verdict:verdictOf(null),supports};
    // Everything supported at least as well is searched first (or as likely): ties count in full.
    // (A spot can be supported better than every cell middle around it: it is then its own cell.)
    const searched=regionsAt(support),cells=Math.max(1,searched.reduce((sum,region)=>sum+region.cells,0));
    // To 10m, as lib/attacker.mjs: the cells make a 500m circle a few metres more or less.
    const searchRadiusM=Math.round(radiusOf(cells*cellArea)/10)*10;
    return {id:place.id,support:round2(support),share:round2(Math.min(1,support/peak)),searchAreaM2:cells*cellArea,searchRadiusM,searchRegions:Math.max(1,searched.length),verdict:verdictOf(searchRadiusM),supports};
  });
  return {evidence:items.length,peak:round2(peak),peakRegions:best.length,peakAreaM2:peakCells*cellArea,peakRadiusM:Math.round(radiusOf(peakCells*cellArea)),regions,places};
}
