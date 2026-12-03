// The cumulative exposure score as a call: what scripts/score-exposure.mjs works out per folder, for
// the photos and the registered place a caller names (the backend's cumulative run).
//   run({place:{lat,lon}, photos:[{id,lat,lon,day,index?}]})
// `id` is a single-photo record's id (the analysis server's inspection id, or a lab run id); the
// record is looked up in `runDirs`, first hit wins. A photo needs the single analysis's `rules` step.
// Groups are the photos within 100m of each other (complete linkage, as the lab's zones). Combinations
// across photos come from a zone analysis already made (private-data/zone-analysis) when a group is
// exactly the photos of an analysed zone; otherwise the group has none (`analysed: false`).
// A group also lists, per photo, the clues that narrow the place (`photos[].clues`, see cluesOf).
// `priority` names the photos to protect first (lib/priority.mjs). Editing a photo is taken to cover
// every clue of it that has a region; a clue without one (the whole frame) stays.
// Nothing is asked of a model or a map here. No position is returned.
import { readFileSync,existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { STRENGTH,UNIT_KO,score,sentences,suggestEdits,residual,capOther } from './exposure-score.mjs';
import { metres } from './kakao.mjs';
import { choosePriority } from './priority.mjs';

export const CUMULATIVE_VERSION='exposure-score-v4';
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
export function cumulativeApi({root,runDirs,rules:{ruleOf,allCombinations,RULE_CLASSES},normalizeText}){
  const runOf=new Map();
  const runFor=id=>{
    if(!runOf.has(id)){const file=runDirs.map(directory=>resolve(directory,`${id}.json`)).find(existsSync);runOf.set(id,file?readJson(file):null);}
    return runOf.get(id);
  };
  // As scripts/score-exposure.mjs: a clue as a candidate, and a combination within one photo.
  const textOf=clue=>(clue.textTargets||[]).find(text=>normalizeText(text).length>=2)??null;
  const targetOf=(runId,clue)=>{const text=textOf(clue);return text?`text|${normalizeText(text)}`:`${runId}|${clue.id}`;};
  const whatOf=clue=>clue.objectTargets?.[0]??clue.category;
  const labelOf=clue=>{const text=textOf(clue);if(text)return `'${text}' 글자`;const rule=ruleOf(clue);return `${RULE_CLASSES[rule.class]??'기타'} 단서(${whatOf(clue)})`;};
  function candidatesOf(runId,run){
    const byId=new Map(run.clues.map(clue=>[clue.id,clue]));
    const clues=run.clues.map(clue=>{const unit=ruleOf(clue).unit;return {s:STRENGTH[unit]??0,unit,targets:[targetOf(runId,clue)],label:labelOf(clue),fixed:!(clue.regions?.length),clueIds:[clue.id],text:textOf(clue),what:whatOf(clue)};}).filter(candidate=>candidate.s>0);
    const combos=allCombinations(run).filter(combo=>combo.type!=='guess').map(combo=>{
      const members=combo.clueIds.map(id=>byId.get(id)).filter(Boolean);
      const {unit,capped}=combo.type==='other'?capOther(combo.unit,members.map(clue=>ruleOf(clue).unit)):{unit:combo.unit,capped:false};
      return {s:STRENGTH[unit]??0,unit,unitByModel:combo.unit,capped,targets:members.map(clue=>targetOf(runId,clue)),label:`조합 ${combo.type}${capped?'(검증 전)':''}(${members.map(labelOf).join(' + ')})`,fixed:members.every(clue=>!(clue.regions?.length)),clueIds:combo.clueIds,combination:combo.type,
        texts:members.map(textOf).filter(Boolean),what:members.map(whatOf).join(' + ')};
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
      return {clueId:clue.id,key:targetOf(runId,clue),label:labelOf(clue),text:textOf(clue),s:best.s,unit:best.unit,combination:best.combination??null,editable:Boolean(clue.regions?.length)};
    }).filter(Boolean);
  }
  function nameOf(group,number){
    const all=group.photos.flatMap(photo=>photo.candidates),L=Math.max(0,...all.map(candidate=>candidate.s));
    if(!L)return `장소 ${number}`;
    const deciding=all.filter(candidate=>candidate.s===L),singles=deciding.filter(candidate=>!candidate.combination);
    const text=singles.find(candidate=>candidate.text)?.text??deciding.flatMap(candidate=>candidate.texts??[candidate.text]).find(Boolean);
    const short=value=>value.length>24?`${value.slice(0,24)}…`:value;
    return text?short(text):`${short((singles[0]??deciding[0]).what)}이(가) 보이는 곳`;
  }
  // The zone analysis already made for exactly these photos, if any.
  const zonesPath=resolve(root,'private-data/zones.json'),zones=existsSync(zonesPath)?readJson(zonesPath).zones:[];
  const zoneOf=ids=>zones.find(zone=>zone.photos.length===ids.length&&zone.photos.every(photo=>ids.includes(photo.runId)))??null;
  function crossOf(zone){
    const directory=resolve(root,'private-data/zone-analysis',zone.id),resultPath=resolve(directory,'result.json');
    if(!existsSync(resultPath))return {cross:[],analysed:false};
    const analysis=readJson(resultPath),checkPath=resolve(directory,'map-check.json'),check=existsSync(checkPath)?readJson(checkPath):null;
    const evidence=new Map(analysis.evidence.map(item=>[item.id,item]));
    const keysOf=item=>[...new Set(item.members.flatMap(member=>{const run=runFor(member.runId);return member.clueIds.map(id=>targetOf(member.runId,run.clues.find(clue=>clue.id===id)));}))];
    const named=item=>item.isText?`'${item.texts[0]}' 글자`:item.key.split('|').slice(0,2).join(' ');
    const cross=analysis.combinations.map(combo=>{
      const members=combo.evidenceIds.map(id=>evidence.get(id)),counted=check?.combinations.find(item=>item.id===combo.id&&['raised','kept','lowered'].includes(item.verdict));
      const {unit,capped}=counted?{unit:counted.unitAfter,capped:false}:combo.type==='other'?capOther(combo.unit,members.map(item=>item.unit)):{unit:combo.unit,capped:false};
      return {s:STRENGTH[unit]??0,unit,unitByModel:combo.unit,capped,unitSource:counted?'map':'model',type:combo.type,reason:combo.reason,photos:combo.photos,
        requires:members.map(keysOf),labels:members.map(named),label:`사진 간 조합 ${combo.type}${capped?'(검증 전)':''}(${members.map(named).join(' + ')})`,fixed:false};
    }).filter(candidate=>candidate.s>0);
    return {cross,analysed:true};
  }
  const unitOfL=L=>Object.keys(STRENGTH).find(unit=>STRENGTH[unit]===L)??null;

  return function run({place,photos}){
    const valid=value=>Number.isFinite(value?.lat)&&Number.isFinite(value?.lon);
    if(!valid(place))throw Object.assign(new Error('place needs lat and lon'),{code:'bad_request'});
    if(!Array.isArray(photos)||!photos.length)throw Object.assign(new Error('photos is empty'),{code:'bad_request'});
    const missing=[],noGps=[],notJudged=[],usable=[];
    photos.forEach((photo,order)=>{
      const run=runFor(String(photo.id));
      if(!run)return missing.push(photo.id);
      if(!valid(photo))return noGps.push(photo.id);
      if(!run.rules)notJudged.push(photo.id);
      usable.push({id:String(photo.id),index:photo.index??order+1,day:photo.day??null,lat:photo.lat,lon:photo.lon,run});
    });
    let counter=0;
    const groups=linkPhotos(usable).map(members=>{
      const ids=members.map(member=>member.id),zone=members.length>1?zoneOf(ids):null;
      const ordered=zone?zone.photos.map(photo=>members.find(member=>member.id===photo.runId)):members;
      const centre=zone?.center??{lat:members.reduce((sum,member)=>sum+member.lat,0)/members.length,lon:members.reduce((sum,member)=>sum+member.lon,0)/members.length};
      const group={id:zone?.id??`P${++counter}`,...(zone?crossOf(zone):{cross:[],analysed:false}),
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
    return {schemaVersion:'cumulative-api-v1',algorithmVersion:CUMULATIVE_VERSION,createdAt:new Date().toISOString(),
      score:result.S,grade:result.grade.key,gradeKo:result.grade.ko,gradeLine:result.grade.line,A:result.A,B:result.B,m:result.m,
      withCross:{score:withCross.S,grade:withCross.grade.key,A:withCross.A,B:withCross.B,m:withCross.m},
      sentences:sentences(result,excluded),edits:suggestEdits(groups,{cross:true,maxSteps:50}),residual:residual(groups),
      priority:{SBefore:priority.before,SAfter:priority.after,photos:priority.picks},
      groups:result.groups.map((group,index)=>{
        const crossed=withCross.groups[index];
        return {id:group.id,name:group.name,photoIds:group.photos.map(photo=>photo.id),photos:group.photos.map(photo=>({id:photo.id,clues:photo.clues})),L:group.L,unit:unitOfL(group.L),unitKo:UNIT_KO[unitOfL(group.L)]??'단서 없음',
          LCross:crossed.L,crossLifts:crossed.crossLifts,analysed:group.analysed,k:group.k,w:group.w,band:group.band,
          repeat:Math.round(group.a*100)/100,share:Math.round(group.share*100)/100,deciding:[...new Set(group.deciding.map(candidate=>candidate.label))],
          cross:group.cross.map(candidate=>({type:candidate.type,unit:candidate.unit,unitByModel:candidate.unitByModel,capped:candidate.capped,unitSource:candidate.unitSource,photos:candidate.photos,members:candidate.labels,reason:candidate.reason}))};
      }),
      excluded:{...excluded,missing,noGpsIds:noGps,notJudged}};
  };
}
