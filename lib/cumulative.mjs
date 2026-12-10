// The cumulative exposure score as a call: what scripts/score-exposure.mjs works out per folder, for
// the photos and the registered place a caller names (the backend's cumulative run).
//   run({place:{lat,lon}, photos:[{id,lat,lon,day,index?,edited?}]})
// `id` is a single-photo record's id (the analysis server's inspection id, or a lab run id); the
// record is looked up in `runDirs`, first hit wins. A photo needs the single analysis's `rules` step.
// Groups are the photos within 100m of each other (complete linkage, as the lab's zones). Combinations
// across photos come from a zone analysis already made (private-data/zone-analysis) when a group is
// exactly the photos of an analysed zone. Any other group of two or more photos is looked up in
// `groupAnalysis` (lib/group-analysis.mjs, a background job of the service): analysed there, its
// combinations count as a zone's do; not yet, it is asked for and the group has none for now
// (`analysed: false`, `crossStatus: 'pending'`), so the same request a little later gives more.
// Without `groupAnalysis` such a group has none (`crossStatus: 'off'`).
// A group also lists, per photo, the clues that narrow the place (`photos[].clues`, see cluesOf).
// `accumulation` sets the score against what one photo gives by itself (exposure-score.mjs).
// `priority` names the photos to protect first (lib/priority.mjs). Editing a photo is taken to cover
// every clue of it that has a region; a clue without one (the whole frame) stays.
// `personCheck` says whether what is left of the photos, once the clues that are high alone are
// covered, still gives the place away when it is all read together (lib/person-check.mjs, a background
// job of the service like the groups'): the photos inside the marking place (within the check's radius of the marked point), read together.
// Not checked yet, it is asked for (`state: 'pending'`) and the same request a little later has it.
// A photo may name the clues an edit of it has covered (`edited: [clue id]`): the check is then of
// what those edits leave. Without `personCheck` the block is `{state: 'off'}`.
// Nothing is asked of a model or a map here: the answer is what is kept at the time of the call.
// No position is returned.
import { readFileSync,existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { STRENGTH,UNIT_KO,score,sentences,suggestEdits,residual,capOther,accumulation,accumulationText } from './exposure-score.mjs';
import { metres } from './kakao.mjs';
import { choosePriority } from './priority.mjs';
import { CHECK_LIMITS } from './person-check.mjs';

export const CUMULATIVE_VERSION='exposure-score-v5';
const RADIUS_M=100;
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));

// Complete linkage: two clusters are joined while every pair of their photos is within RADIUS_M.
export function linkPhotos(photos){
  let clusters=photos.map(photo=>[photo]);
  const far=(a,b)=>Math.max(...a.flatMap(x=>b.map(y=>metres(x,y))));
  for(;;){
    let best=null;
    for(let i=0;i<clusters.length;i++)for(let j=i+1;j<clusters.length;j++){const d=far(clusters[i],clusters[j]);if(d<=RADIUS_M&&(!best||d<best.d))best={i,j,d};}
    if(!best)return clusters;
    clusters=[...clusters.filter((_,index)=>index!==best.i&&index!==best.j),[...clusters[best.i],...clusters[best.j]]];
  }
}

// rules: the lab's paper-rules.mjs ({ruleOf,allCombinations,RULE_CLASSES}); normalizeText: the lab's.
// groupAnalysis: {lookup(ids) => {state,analysis?,check?,code?}, request({ids,centre}) => state} or null.
// personCheck: {request({place,photos:[{id,lat,lon,run,edited}]}) => {state,...}} or null.
// A name cut to 24 characters at a space when there is one, so a word is not cut in half.
export function short(value){
  if(value.length<=24)return value;
  const space=value.lastIndexOf(' ',24);
  return `${(space>=12?value.slice(0,space):value.slice(0,24)).trim()}…`;
}
// What an older record's clue category means, in Korean. Records analysed before the rule step have only the
// detector's category, often in English ("Landmark Building"); the first matching key names it. Order matters:
// the more specific words come first.
const CATEGORY_KO=[
  [/landmark/,'랜드마크 건물'],[/skyline|high-?rise/,'고층 건물'],[/bridge|elevated/,'다리'],[/embankment/,'제방'],
  [/waterway|stream|river|water/,'하천·물가'],[/sculpture|public art/,'조형물'],[/flag/,'국기'],
  [/phone/,'전화번호'],[/opening hours|operating hours/,'영업시간 안내'],[/menu|price|currency/,'메뉴·가격'],
  [/brand|franchise|chain|business name/,'상호·브랜드'],[/financial/,'금융기관 간판'],
  [/traffic|speed limit|road sign|directional|wayfinding|distance/,'교통·안내 표지'],
  [/sign|banner|poster|notice|sticker|pictogram/,'간판·게시물'],[/language|script|text/,'글자·언어'],
  [/building number|numeric/,'건물 번호'],[/storefront|facade|architecture|building/,'건물 외관'],
  [/interior/,'실내 모습'],[/vegetation|plant|tree/,'식생'],[/wildlife|animal/,'동물'],
  [/vehicle|transport|bus|car/,'차량'],[/path|cycling|walking|pedestrian/,'산책로·자전거길'],
  [/pavement|paving|road|street|surface|marking|ground/,'도로·바닥'],[/furniture|utility|infrastructure|safety/,'거리 시설물'],
  [/lighting|time of day|shadow/,'조명·시간대'],[/weather|season|climate/,'날씨·계절'],[/clothing/,'옷차림'],
  [/food|cuisine|produce|packaging|stall|vendor|market/,'음식·시장'],[/terrain|topograph/,'지형'],
  [/location estimate|likely location/,'추정 위치'],[/cultur|media|decoration|product|appliance/,'생활 단서'],
  [/urban|setting|layout|density/,'도시 환경'],
];
export function categoryKo(category){
  const value=String(category??'').trim();
  if(!value)return null;
  if(/[가-힣]/.test(value))return value;
  const lower=value.toLowerCase();
  return CATEGORY_KO.find(([pattern])=>pattern.test(lower))?.[1]??null;
}

export function cumulativeApi({root,runDirs,rules:{ruleOf,allCombinations,RULE_CLASSES},normalizeText,groupAnalysis=null,personCheck=null}){
  // Records are read once per call, not kept between calls: a record changes while its photo is
  // being analysed, and one that was missing a moment ago may be there now.
  let runOf=new Map();
  const runFor=id=>{
    if(!runOf.has(id)){const file=runDirs.map(directory=>resolve(directory,`${id}.json`)).find(existsSync);runOf.set(id,file?readJson(file):null);}
    return runOf.get(id);
  };
  // As scripts/score-exposure.mjs: a clue as a candidate, and a combination within one photo.
  const textOf=clue=>(clue.textTargets||[]).find(text=>normalizeText(text).length>=2)??null;
  const targetOf=(runId,clue)=>{const text=textOf(clue);return text?`text|${normalizeText(text)}`:`${runId}|${clue.id}`;};
  // What a clue that is not writing is called, in Korean: the card wording the single analysis made for it
  // (run.display.clues[id].label, kept only while it belongs to the record's current rules), or else the
  // rule class. The detector's English object names are not said: a person reading the result can't use them.
  const wordingOf=(run,clue)=>{
    const display=run?.display;
    if(!display||(display.rulesCreatedAt??null)!==(run.rules?.createdAt??null))return null;
    const label=display.clues?.[clue.id]?.label;
    return typeof label==='string'&&label.trim()?label.trim():null;
  };
  // Most clues have no card wording (it is made for the clues a photo's result lists, and only since 2026-12-08),
  // but the rule step said in a short Korean phrase what each one is ("대학 캠퍼스 건물 로비라는 시설 유형").
  // A record from before the rule step has its category only, named in Korean by categoryKo().
  const situationOf=clue=>{const value=String(ruleOf(clue).situation??'').trim();return /[가-힣]/.test(value)?value:null;};
  const describedOf=(run,clue)=>wordingOf(run,clue)??situationOf(clue)??categoryKo(clue.category);
  const classOf=clue=>RULE_CLASSES[ruleOf(clue).class]??'기타';
  const whatOf=(run,clue)=>describedOf(run,clue)??`${classOf(clue)} 단서`;
  const labelOf=(run,clue)=>{const text=textOf(clue);if(text)return `'${text}' 글자`;return whatOf(run,clue);};
  function candidatesOf(runId,run){
    const byId=new Map(run.clues.map(clue=>[clue.id,clue]));
    const clues=run.clues.map(clue=>{const unit=ruleOf(clue).unit;return {s:STRENGTH[unit]??0,unit,targets:[targetOf(runId,clue)],label:labelOf(run,clue),fixed:!(clue.regions?.length),clueIds:[clue.id],text:textOf(clue),what:whatOf(run,clue)};}).filter(candidate=>candidate.s>0);
    const combos=allCombinations(run).filter(combo=>combo.type!=='guess').map(combo=>{
      const members=combo.clueIds.map(id=>byId.get(id)).filter(Boolean);
      const {unit,capped}=combo.type==='other'?capOther(combo.unit,members.map(clue=>ruleOf(clue).unit)):{unit:combo.unit,capped:false};
      return {s:STRENGTH[unit]??0,unit,unitByModel:combo.unit,capped,targets:members.map(clue=>targetOf(runId,clue)),label:`${members.map(clue=>labelOf(run,clue)).join(' + ')}${members.length>1?' 조합':''}${capped?'(검증 전)':''}`,fixed:members.every(clue=>!(clue.regions?.length)),clueIds:combo.clueIds,combination:combo.type,
        texts:members.map(textOf).filter(Boolean),what:members.map(clue=>whatOf(run,clue)).join(' + ')};
    }).filter(candidate=>candidate.s>0);
    return [...clues,...combos];
  }
  // The clues of a photo that narrow the place, one entry per clue (a caller shows them per photo).
  // `editable` says whether the clue has a region an edit can cover.
  // `s` and `unit` are the strongest the clue reaches in this photo: its own, or those of a combination
  // within the photo it is part of (then `combination` is that combination's type). A clue that narrows
  // nothing either way is left out, so a photo has an entry exactly when it has a candidate.
  function cluesOf(runId,run,candidates){
    return run.clues.map(clue=>{
      const mine=candidates.filter(candidate=>candidate.clueIds.includes(clue.id));
      if(!mine.length)return null;
      const best=mine.reduce((top,candidate)=>candidate.s>top.s?candidate:top);
      return {clueId:clue.id,key:targetOf(runId,clue),label:labelOf(run,clue),text:textOf(clue),s:best.s,unit:best.unit,combination:best.combination??null,editable:Boolean(clue.regions?.length)};
    }).filter(Boolean);
  }
  function nameOf(group,number){
    const all=group.photos.flatMap(photo=>photo.candidates),L=Math.max(0,...all.map(candidate=>candidate.s));
    if(!L)return `장소 ${number}`;
    const deciding=all.filter(candidate=>candidate.s===L),singles=deciding.filter(candidate=>!candidate.combination);
    const text=singles.find(candidate=>candidate.text)?.text??deciding.flatMap(candidate=>candidate.texts??[candidate.text]).find(Boolean);
    if(text)return short(text);
    // Named by what the clue is ("조명 켜진 돔 건물"), or by its rule class ("기타 단서") when nothing says more.
    return short((singles[0]??deciding[0]).what);
  }
  // The zone analysis already made for exactly these photos, if any.
  const zonesPath=resolve(root,'private-data/zones.json'),zones=existsSync(zonesPath)?readJson(zonesPath).zones:[];
  const zoneOf=ids=>zones.find(zone=>zone.photos.length===ids.length&&zone.photos.every(photo=>ids.includes(photo.runId)))??null;
  // The combinations across photos of an analysis (a zone's result.json or a group's) as candidates
  // of the score, each with the unit the map check counted when it did (check: map-check.json).
  // indexOf: the analysis's own number of a photo => the photo's number in this call.
  // What a map count found, as a sentence for a warning: the kinds that were counted and how many
  // spots hold them all. Null when nothing was counted.
  // The kinds of place a count is of, each once and the narrowest of its sort: beside "초·중학교"
  // a plain "학교" says nothing more (the same map category with fewer or no sub-kinds named), and
  // beside "투썸플레이스" neither does "투썸". Only the wording: what was counted is unchanged.
  function kindsOf(seen){
    // Counted by nothing but a kind standing in for writing: the count is not of what the combination names, so it is not said.
    if(seen?.standInOnly)return [];
    const features=(seen?.features??[]).filter(feature=>feature.role==='place'&&feature.label);
    const counted=(seen?.steps??[]).filter(step=>!step.skipped&&Number.isFinite(step.count))
      .map(step=>features.find(feature=>feature.label===step.label&&(feature.evidenceId===step.evidenceId||(feature.evidenceIds??[]).includes(step.evidenceId)))??features.find(feature=>feature.label===step.label)??{label:step.label});
    const sort=feature=>feature.categoryGroup??feature.keyword??null,subs=feature=>feature.categoryIncludes??[],brand=feature=>feature.brand??'';
    // b says everything a says and more.
    const narrower=(b,a)=>b!==a&&sort(a)&&sort(a)===sort(b)&&(
      brand(a)===brand(b)?(subs(b).length>0&&(subs(a).length===0||(subs(b).length<subs(a).length&&subs(b).every(name=>subs(a).includes(name))))):
      (!brand(a)&&brand(b)&&subs(a).length===0)||(brand(a)&&brand(b).length>brand(a).length&&brand(b).includes(brand(a))));
    return [...new Set(counted.filter(a=>!counted.some(b=>narrower(b,a))).map(feature=>feature.label))];
  }
  const countLine=(map,kinds)=>{
    if(!map||!Number.isFinite(map.count))return null;
    if(!kinds.length)return null;
    const where=map.area?`${map.area} 안에서 `:'';
    return `지도에서 세어 보니 ${where}${kinds.length>1?`${kinds.join(', ')} 모두가 200m 안에 함께 있는 곳`:`'${kinds[0]}'에 해당하는 곳`}은 ${map.upperBound?'최대 ':''}${map.count}곳이에요.${map.areaAssumed?' (사진에 지역 단서가 없어 범위를 가정했어요)':''}`;
  };
  // The same in two short sentences, for a screen with room for one paragraph: at most three kinds by name.
  const shortLine=(map,kinds)=>{
    if(!map||!Number.isFinite(map.count)||!kinds.length)return null;
    const SHOWN_KINDS=3,names=`${kinds.slice(0,SHOWN_KINDS).join(', ')}${kinds.length>SHOWN_KINDS?` 외 ${kinds.length-SHOWN_KINDS}가지`:''}`;
    const what=kinds.length>1?`${names} 모두가 있는 곳`:`'${kinds[0]}'에 해당하는 곳`,where=map.area?`${map.area}${map.areaAssumed?'(가정)':''}에서 `:'';
    return `사진을 함께 보면 ${what}으로 좁혀져요. 지도에서 세면 ${where}${map.upperBound?'최대 ':''}${map.count}곳이에요.`;
  };
  const detailOf=(reason,map,seen)=>[reason?`${String(reason).replace(/[.。\s]+$/,'')}.`:null,countLine(map,kindsOf(seen))].filter(Boolean);
  // `upperBound`: the real number may be smaller. Not so for a count taken as exact (chains all found).
  const mapOf=seen=>seen?{verdict:seen.verdict,decided:['raised','kept','lowered'].includes(seen.verdict)&&seen.decided!==false,count:seen.count??null,area:seen.area?.name??null,areaAssumed:seen.area?.assumed??null,upperBound:seen.exact?false:seen.upperBound??null,
    steps:(seen.steps??[]).map(step=>({label:step.label,count:step.count??null,skipped:Boolean(step.skipped)})),note:seen.note??null}:null;
  // Every kind of place the photos of the analysis show, laid over each other (the research zones'
  // map check keeps it as its 'places' pattern; the group analysis of new photos does not count it).
  function placesFrom(check,indexOf){
    const seen=check?.combinations.find(item=>item.kind==='places')??null,map=mapOf(seen);
    if(!map||!Number.isFinite(map.count))return null;
    const photos=[...new Set((seen.features??[]).filter(feature=>feature.role==='place').flatMap(feature=>feature.photos??[]))].map(indexOf).filter(Number.isFinite).sort((a,b)=>a-b);
    // Said only when two kinds or more were really counted together: one kind alone is what a single clue already says
    // (the others may have been left out: found on every street, or not on the map near the place).
    const kinds=kindsOf(seen),several=kinds.length>=2;
    return {map,photos,line:several?countLine(map,kinds):null,short:several?shortLine(map,kinds):null};
  }
  function crossFrom(analysis,check,indexOf){
    const evidence=new Map(analysis.evidence.map(item=>[item.id,item]));
    const keysOf=item=>[...new Set(item.members.flatMap(member=>{const run=runFor(member.runId);return member.clueIds.map(id=>targetOf(member.runId,run.clues.find(clue=>clue.id===id)));}))];
    // A member as a person would say it: writing by its letters; anything else by the kind of place
    // the map check took it for ("학교 모습"), else by the rule sheet's word for its class. The
    // record's own key ("gate|appearance") is the Detector's English and is not shown.
    const CLASS_KO={structure:'건물·구조물',chain:'상호',landmark:'눈에 띄는 장소',address:'주소',scene:'풍경'};
    const named=(item,seen)=>{
      if(item.isText)return `'${item.texts[0]}' 글자`;
      const place=(seen?.features??[]).find(feature=>feature.role==='place'&&feature.label&&(feature.evidenceId===item.id||(feature.evidenceIds??[]).includes(item.id)));
      return place?`${place.label} 모습`:`${CLASS_KO[item.class]??'보이는 것'} 모습`;
    };
    const cross=analysis.combinations.map(combo=>{
      const members=combo.evidenceIds.map(id=>evidence.get(id)),seen=check?.combinations.find(item=>item.id===combo.id)??null,counted=seen&&['raised','kept','lowered'].includes(seen.verdict)&&seen.decided!==false?seen:null;
      // What the map check found for the combination, counted or not: no place and no position.
      const map=seen?{verdict:seen.verdict,decided:Boolean(counted),count:seen.count??null,area:seen.area?.name??null,areaAssumed:seen.area?.assumed??null,upperBound:seen.exact?false:seen.upperBound??null,
        steps:(seen.steps??[]).map(step=>({label:step.label,count:step.count??null,skipped:Boolean(step.skipped)})),note:seen.note??null}:null;
      const {unit,capped}=counted?{unit:counted.unitAfter,capped:false}:combo.type==='other'?capOther(combo.unit,members.map(item=>item.unit)):{unit:combo.unit,capped:false};
      return {s:STRENGTH[unit]??0,unit,unitByModel:combo.unit,capped,unitSource:counted?'map':'model',map,type:combo.type,reason:combo.reason,photos:combo.photos.map(indexOf).filter(Number.isFinite).sort((a,b)=>a-b),
        requires:members.map(keysOf),labels:members.map(item=>named(item,seen)),label:`${members.map(item=>named(item,seen)).join(' + ')} 조합${capped?'(검증 전)':''}`,detail:detailOf(combo.reason,map,seen),short:shortLine(map,kindsOf(seen)),fixed:false};
    }).filter(candidate=>candidate.s>0);
    return cross;
  }
  // How far the map check of an analysis went: 'checked', 'budget' (the call budget ran out before
  // every combination was counted), 'not_checked', or null when there was nothing to check.
  const mapStateOf=(analysis,check)=>!analysis.combinations.length?null:!check?'not_checked':check.exhausted?'budget':'checked';
  // members: the group's photos in this call ({id,index,...}).
  function crossOfZone(zone,members){
    const directory=resolve(root,'private-data/zone-analysis',zone.id),resultPath=resolve(directory,'result.json');
    if(!existsSync(resultPath))return null;
    const analysis=readJson(resultPath),checkPath=resolve(directory,'map-check.json'),check=existsSync(checkPath)?readJson(checkPath):null;
    const indexOf=local=>members.find(member=>member.id===zone.photos.find(photo=>photo.index===local)?.runId)?.index;
    return {cross:crossFrom(analysis,check,indexOf),places:placesFrom(check,indexOf),analysed:true,crossStatus:'done',crossMap:mapStateOf(analysis,check)};
  }
  function crossOfGroup(members,centre){
    if(members.length<2)return {cross:[],analysed:false,crossStatus:'single',crossMap:null};
    if(!groupAnalysis)return {cross:[],analysed:false,crossStatus:'off',crossMap:null};
    const ids=members.map(member=>member.id),found=groupAnalysis.lookup(ids);
    if(found.state==='done'){
      const indexOf=local=>members.find(member=>member.id===found.analysis.ids[local-1])?.index;
      return {cross:crossFrom(found.analysis,found.check,indexOf),places:placesFrom(found.check,indexOf),analysed:true,crossStatus:'done',crossMap:mapStateOf(found.analysis,found.check)};
    }
    const state=found.state==='pending'?groupAnalysis.request({ids,centre}):found.state;
    return {cross:[],analysed:false,crossStatus:state,crossMap:null};
  }
  const unitOfL=L=>Object.keys(STRENGTH).find(unit=>STRENGTH[unit]===L)??null;

  return function run({place,photos}){
    const valid=value=>Number.isFinite(value?.lat)&&Number.isFinite(value?.lon);
    if(!valid(place))throw Object.assign(new Error('place needs lat and lon'),{code:'bad_request'});
    if(!Array.isArray(photos)||!photos.length)throw Object.assign(new Error('photos is empty'),{code:'bad_request'});
    runOf=new Map();
    const missing=[],noGps=[],notJudged=[],usable=[];
    photos.forEach((photo,order)=>{
      const run=runFor(String(photo.id));
      if(!run)return missing.push(photo.id);
      if(!valid(photo))return noGps.push(photo.id);
      if(!run.rules)notJudged.push(photo.id);
      usable.push({id:String(photo.id),index:photo.index??order+1,day:photo.day??null,lat:photo.lat,lon:photo.lon,run,edited:Array.isArray(photo.edited)?photo.edited.map(String):[]});
    });
    let counter=0;
    const groups=linkPhotos(usable).map(members=>{
      const ids=members.map(member=>member.id),zone=members.length>1?zoneOf(ids):null;
      const ordered=zone?zone.photos.map(photo=>members.find(member=>member.id===photo.runId)):members;
      const centre=zone?.center??{lat:members.reduce((sum,member)=>sum+member.lat,0)/members.length,lon:members.reduce((sum,member)=>sum+member.lon,0)/members.length};
      const group={id:zone?.id??`P${++counter}`,...((zone&&crossOfZone(zone,members))??crossOfGroup(members,centre)),
        photos:ordered.map(member=>{const candidates=candidatesOf(member.id,member.run);return {id:member.id,index:member.index,day:member.day,candidates,clues:cluesOf(member.id,member.run,candidates)};})};
      // The same writing read in several photos is named once, as the first photo reads it.
      const named=new Map();
      for(const photo of group.photos)for(const clue of photo.clues){if(!named.has(clue.key))named.set(clue.key,clue.label);clue.label=named.get(clue.key);}
      return {...group,name:nameOf(group,counter||1),distanceM:Math.round(metres(centre,place))};
    });
    const result=score(groups),withCross=score(groups,{cross:true});
    // A photo an edit can change has a candidate that can be covered; edited, it keeps the ones that cannot.
    const edited=ids=>score(groups.map(group=>({...group,photos:group.photos.map(photo=>ids.has(photo.id)?{...photo,candidates:photo.candidates.filter(candidate=>candidate.fixed)}:photo)}))).exact;
    const priority=choosePriority(groups.map(group=>group.photos.filter(photo=>photo.candidates.some(candidate=>!candidate.fixed)).map(photo=>photo.id)),edited);
    const excluded={noClue:result.groups.reduce((sum,group)=>sum+group.unlinked,0),noGps:noGps.length};
    // What one photo gives by itself against all of them, as they are and once the document's edit
    // plan is applied (`residual`): what having several photos adds, and what reading them together adds.
    const left=residual(groups),now=accumulation(groups);
    const after={alone:left.alone,together:left.S,grade:left.grade,added:left.S-left.alone.score,cross:left.SCross-left.S};
    // The photos of the marking place: the judged ones inside it, within the check's radius of the
    // marked point (the question tells its reader that the photos are of one neighbourhood).
    const zoneM=personCheck?.zoneM??CHECK_LIMITS.zoneM,near=usable.filter(photo=>photo.run.rules&&metres(photo,place)<=zoneM);
    // The check is an addition: a record it cannot read must not take the score down with it.
    let checked={state:'off'};
    if(personCheck){try{checked=personCheck.request({place,photos:near.map(({id,lat,lon,run,edited})=>({id,lat,lon,run,edited}))});}catch{checked={state:'failed',code:'check_error'};}}
    return {schemaVersion:'cumulative-api-v1',algorithmVersion:CUMULATIVE_VERSION,createdAt:new Date().toISOString(),
      score:result.S,grade:result.grade.key,gradeKo:result.grade.ko,gradeLine:result.grade.line,A:result.A,B:result.B,m:result.m,
      withCross:{score:withCross.S,grade:withCross.grade.key,A:withCross.A,B:withCross.B,m:withCross.m},
      sentences:sentences(result,excluded),edits:suggestEdits(groups,{cross:true,maxSteps:50}),residual:left,
      accumulation:{...now,text:accumulationText(now),afterEdits:{steps:left.steps,...after,text:accumulationText(after,{edited:true})}},
      priority:{SBefore:priority.before,SAfter:priority.after,photos:priority.picks},
      personCheck:{...checked,zoneM,nearM:personCheck?.nearM??CHECK_LIMITS.nearM,photoIds:near.map(photo=>photo.id),excluded:{far:usable.filter(photo=>metres(photo,place)>zoneM).length}},
      groups:result.groups.map((group,index)=>{
        const crossed=withCross.groups[index];
        return {id:group.id,name:group.name,photoIds:group.photos.map(photo=>photo.id),photos:group.photos.map(photo=>({id:photo.id,clues:photo.clues})),L:group.L,unit:unitOfL(group.L),unitKo:UNIT_KO[unitOfL(group.L)]??'단서 없음',
          LCross:crossed.L,crossLifts:crossed.crossLifts,analysed:group.analysed,crossStatus:group.crossStatus,crossMap:group.crossMap,places:group.places??null,k:group.k,w:group.w,band:group.band,
          repeat:Math.round(group.a*100)/100,share:Math.round(group.share*100)/100,deciding:[...new Set(group.deciding.map(candidate=>candidate.label))],
          cross:group.cross.map(candidate=>({type:candidate.type,unit:candidate.unit,unitByModel:candidate.unitByModel,capped:candidate.capped,unitSource:candidate.unitSource,map:candidate.map,photos:candidate.photos,members:candidate.labels,label:candidate.label,reason:candidate.reason,detail:candidate.detail,short:candidate.short??null}))};
      }),
      crossAnalysis:Object.fromEntries(['done','pending','failed','unavailable'].map(state=>[state,result.groups.filter(group=>group.crossStatus===state).length])),
      excluded:{...excluded,missing,noGpsIds:noGps,notJudged}};
  };
}
