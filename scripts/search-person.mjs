// RESEARCH ONLY. Candidate reduction for one person (lib/candidate-search.mjs): what the photos
// leave on a map once the clues that are high alone are out, for each photo alone, each group of
// photos (a place) alone, and everything together.
//   node --env-file=<lab>/.env scripts/search-person.mjs <folder>|<letter>|--all [--asks 3] [--budget 3000]
//        [--list-max 1000] [--plan] [--names-only] [--record-names]
//   1. conditions  a zone's are the ones its map check already holds (private-data/zone-analysis/
//                  <zone>: result.json, map-read.json, map-spec.json), so nothing is asked again.
//                  A photo outside every zone has none: its evidence (the lab's record, without the
//                  clues that are high alone) is turned into conditions by the same question
//                  (lib/map-check.mjs SPEC_TEMPLATE), asked ASKS times, text only.
//   2. region      the areas any photo of the person names, with the living radius; else Seoul, assumed.
//   2a. names      only with `--names-only` or `--record-names`. Every name among the conditions, and
//                  every name the records hold beside them (the lettering of a sign of a business, a
//                  building or a station, whatever its clue was graded as: lib/candidate-search.mjs
//                  nameFeaturesOf), is counted on the map: in the whole country (what the name says
//                  alone) and in the region (what it says beside the other photos). `--names-only`
//                  stops after this step. With `--record-names` a record's name the region has places
//                  for (45 at most) becomes one more condition of its group. That is off by default:
//                  measured on five persons (2026-12-08) it gave three conditions, all for one person,
//                  and the real place was among the places of one of them.
//   3. candidates  per group and per photo, from Kakao Local. `--budget` is the most requests for one
//                  person; a group the budget did not reach is reported as such.
//   4. overlay     everything together, each group alone, each photo alone.
//   5. grading     only now the true positions are read: how soon the search reaches the registered
//                  place (private-data/places.json), and whether each group's real place was among
//                  its candidates (within TOLERANCE_M + 100 of the group's centre).
// The photos' positions are never sent: Kakao is asked about areas and public places only. Lists of
// places are kept in memory for the run and not written; what is written is counts, radii and the
// best regions (private-data, this machine only).
//   private-data/person-search/<folder>/singles/<runId>/map-spec.json   the conditions of a single photo
//   private-data/person-search/<folder>/names.json    every name with its counts and units
//   private-data/person-search/<folder>/result.json
// What goes to Kakao: area names, kinds of places, and names read off signs of businesses, buildings
// and stations. Never a caption, a notice, a position or anything about the person.
// `--plan` asks nobody: it says how many photos still need their conditions, and how many names there are.
import { readFileSync,writeFileSync,mkdirSync,existsSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gatherZone,rank } from '../lib/zone-analysis.mjs';
import { kakao,metres } from '../lib/kakao.mjs';
import { TOLERANCE_M,askedOf,specPromptOf,featuresOf,kindKey } from '../lib/map-check.mjs';
import { loadPlaces } from '../lib/places.mjs';
import { conditionsOf,searcher,overlay,areaEvidence,weightOfDays,nameFeaturesOf,LIFE_M,LIST_MAX,AROUND_MAX,NAME_LIST_MAX } from '../lib/candidate-search.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
process.env.KKOK_LEGACY_ROOT||='C:/KKokKKok/KkokKkok-PoC';
const fromLab=name=>import(pathToFileURL(resolve(lab,'lib',name)).href);
const {ruleFor}=await fromLab('paper-rules.mjs'),{sameText,normalizeText}=await fromLab('paper-evidence.mjs');
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const sha=text=>createHash('sha256').update(text).digest('hex');

const args=process.argv.slice(2),flag=name=>args.includes(`--${name}`),valueOf=(name,fallback)=>flag(name)?args[args.indexOf(`--${name}`)+1]:fallback;
const ASKS=Number(valueOf('asks',3)),BUDGET=Number(valueOf('budget',3000)),listMax=Number(valueOf('list-max',LIST_MAX)),planOnly=flag('plan'),namesOnly=flag('names-only'),recordNames=flag('record-names')||namesOnly,CELL_M=50;
const zones=readJson(resolve(root,'private-data/zones.json')),{places}=loadPlaces(root);
// A person: the folder's name, or its letter (A is the first folder of places.json).
const folders=flag('all')?places.map(place=>place.folder):[/^[A-Z]$/.test(args[0]??'')?places[args[0].charCodeAt(0)-65]?.folder:args[0]];
if(!folders.every(folder=>places.some(place=>place.folder===folder))||!(ASKS>=1&&BUDGET>=1&&listMax>=1)){
  console.error('usage: node --env-file=<lab>/.env scripts/search-person.mjs <folder>|--all [--asks 3] [--budget 3000] [--list-max 1000] [--plan] [--names-only] [--record-names]');process.exit(2);}
// A person is named by a letter on screen: the folder's name says where the place is.
const letter=folder=>String.fromCharCode(65+places.findIndex(place=>place.folder===folder));

// ---------- the model, for the conditions of single photos ----------
let provider=null;
async function askSpec(prompt){
  if(!provider){
    provider=(await fromLab('paper-claude.mjs')).researchProvider(process.env);
    if(provider.name!=='claude'||!provider.configured(provider.stage('rules'))){console.error(`No Claude credential. ${provider.hint}`);process.exit(2);}
  }
  const stage=provider.stage('rules'),reply=await provider.llm({model:stage.model,reasoningEffort:stage.reasoningEffort,text:prompt});
  const text=reply.text.replace(/^\uFEFF/,''),json=JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1));
  if(!Array.isArray(json.clues))throw new Error('SPEC_MALFORMED');
  return {answeredAt:new Date().toISOString(),model:reply.raw?.responseModel??stage.model,clues:json.clues};
}

// ---------- 1. conditions ----------
// The evidence record an asked clue was made from, as far as naming goes (lib/candidate-search.mjs
// nameFeaturesOf). runs: Map photo index => the lab's record of that photo.
const recordIn=runs=>entry=>{
  const member=entry.item.members?.find(item=>item.photo===entry.photo),record=member?runs.get(entry.photo)?.evidence?.find(item=>item.id===member.evidenceId):null;
  return record?{subject:record.subject,complete:record.textComplete}:null;
};
const runOf=photo=>readJson(resolve(lab,'private-data/paper/runs',`${photo.runId}.json`));
// A zone: as scripts/verify-zone.mjs reads them.
function zoneFeatures(zone){
  const directory=resolve(root,'private-data/zone-analysis',zone.id);
  if(!existsSync(resolve(directory,'result.json'))||!existsSync(resolve(directory,'map-spec.json')))return {features:[],missing:'no_map_check'};
  const result=readJson(resolve(directory,'result.json')),asked=askedOf(result.evidence);
  const readPath=resolve(directory,'map-read.json'),readings=existsSync(readPath)?readJson(readPath).readings:[];
  for(const reading of readings){
    const item={id:reading.id,key:`read|${reading.on}`,isText:true,texts:[reading.text],unit:'city',read:reading};
    asked.push({id:`${reading.id}@${reading.photo}`,evidenceId:reading.id,photo:reading.photo,item,descriptions:[reading.what].filter(Boolean)});
  }
  const handledNames=[...new Set(result.photos.flatMap(photo=>photo.taken.flatMap(clue=>clue.texts??[])))];
  const spec=readJson(resolve(directory,'map-spec.json'));
  if(spec.promptSha256!==sha(specPromptOf(asked,handledNames)))return {features:[],missing:'conditions_out_of_date'};
  return {features:featuresOf(asked,spec.answers),asks:0,asked,recordOf:recordIn(new Map(zone.photos.map(photo=>[photo.index,runOf(photo)])))};
}
// A single photo: its evidence without the clues that are high alone, then the same question.
async function singleFeatures(folder,photo){
  const run={...runOf(photo),id:photo.runId};
  if(!run.rules||!run.evidence)return {features:[],missing:'record_not_ready'};
  const photos=[{index:photo.index,runId:photo.runId,run}],gathered=gatherZone({photos,judge:ruleFor,sameText,normalizeText});
  const evidence=gathered.unique.map(item=>({id:item.id,key:item.key,isText:item.isText,texts:item.texts,unit:item.unit,class:item.class,photos:item.photos,
    members:item.members.map(member=>({runId:member.runId,photo:member.index,evidenceId:member.evidence.id,clueIds:member.clues.map(clue=>clue.id),details:member.clues.map(clue=>clue.detail)}))}));
  const out=gathered.handled(run),handledNames=[...new Set(run.clues.filter(clue=>out.has(clue.id)).flatMap(clue=>clue.textTargets||[]))];
  const asked=askedOf(evidence);
  if(!asked.length)return {features:[],asks:0};
  const prompt=specPromptOf(asked,handledNames),promptSha256=sha(prompt),directory=resolve(root,'private-data/person-search',folder,'singles',photo.runId),path=resolve(directory,'map-spec.json');
  let spec=existsSync(path)?readJson(path):null;
  if(spec?.promptSha256!==promptSha256||!Array.isArray(spec.answers))spec={promptSha256,answers:[]};
  const lacking=Math.max(0,ASKS-spec.answers.length);
  if(lacking&&planOnly)return {features:[],asks:lacking,missing:'conditions_not_asked'};
  if(lacking){
    mkdirSync(directory,{recursive:true});
    writeFileSync(resolve(directory,'map-spec-prompt.txt'),prompt);
    spec.answers.push(...await Promise.all(Array.from({length:lacking},()=>askSpec(prompt))));
    writeFileSync(path,JSON.stringify(spec,null,1));
  }
  return {features:featuresOf(asked,spec.answers),asks:lacking,asked,recordOf:recordIn(new Map([[photo.index,run]]))};
}

async function person(folder){
  const place=places.find(item=>item.folder===folder),name=letter(folder),directory=resolve(root,'private-data/person-search',folder);
  mkdirSync(directory,{recursive:true});
  // The groups: a zone is one place; a photo outside every zone is a place of its own.
  const groups=[...zones.zones.filter(zone=>zone.folder===folder).map(zone=>({id:zone.id,zone:true,photos:zone.photos})),
    ...zones.singles.filter(photo=>photo.folder===folder).map(photo=>({id:`S${photo.index}`,zone:false,photos:[photo]}))];
  let asks=0;
  const singles=groups.filter(group=>!group.zone);
  for(const group of groups.filter(item=>item.zone))Object.assign(group,zoneFeatures(group));
  // The questions of the single photos do not depend on each other: four photos at a time.
  for(let next=0;next<singles.length;next+=4)await Promise.all(singles.slice(next,next+4).map(async group=>Object.assign(group,await singleFeatures(folder,group.photos[0]))));
  for(const group of groups)asks+=group.asks??0;
  const lackingGroups=groups.filter(group=>group.missing);
  // The names the records hold beside the question's conditions (asked nowhere yet).
  for(const group of groups)group.recordNames=recordNames?nameFeaturesOf(group.asked??[],group.features,group.recordOf??(()=>null)):[];
  const named=group=>group.features.filter(item=>item.role==='place'&&item.brand);
  if(planOnly){
    const line={person:name,groups:groups.length,zones:groups.filter(group=>group.zone).length,singles:singles.length,asksNeeded:asks,notReady:lackingGroups.map(group=>group.missing),
      names:{question:new Set(groups.flatMap(group=>named(group).map(item=>`${group.id}|${kindKey(item)}`))).size,record:new Set(groups.flatMap(group=>group.recordNames.map(item=>`${group.id}|${kindKey(item)}`))).size,cutOff:groups.flatMap(group=>group.recordNames).filter(item=>!item.complete).length}};
    console.log(JSON.stringify(line));
    return line;
  }
  for(const group of groups)group.searched=group.features.filter(item=>item.role!=='none');

  // ---------- 2. region, 3. candidates ----------
  const api=kakao(process.env,{budget:BUDGET}),search=searcher({api,listMax});
  const region=await search.regionOf([...new Set(groups.flatMap(group=>conditionsOf(group.searched).areas))]);
  if(!region)throw new Error('the map does not know the default area');
  // ---------- 2a. names ----------
  // Every name once per group, counted in the region and in the country. A name the budget did not
  // reach is listed as such and is no condition. Without `--names-only` or `--record-names` no name
  // is counted and names.json is left as it is.
  const names=[];
  for(const group of recordNames?groups:[]){
    const counts=new Map();
    for(const feature of [...named(group),...group.recordNames]){
      const key=kindKey(feature);
      if(!counts.has(key)){
        let counted=null,failed=null;
        try{counted=await search.nameOf(feature,region);}
        catch(error){if(error.code!=='kakao_budget'&&error.code!=='kakao_failed')throw error;failed=error.code;}
        counts.set(key,{counted,failed});
        names.push({group,feature,counted,failed,photos:new Set()});
      }
      names.find(item=>item.group===group&&kindKey(item.feature)===key).photos.add(feature.photo);
    }
    // A record's name the region has places for is one more condition of its group.
    group.searched.push(...group.recordNames.filter(feature=>counts.get(kindKey(feature)).counted?.region.places>0));
  }
  const centreOf=group=>group.zone?zones.zones.find(zone=>zone.id===group.id).center:{lat:group.photos[0].lat,lon:group.photos[0].lon};
  // The rows of names.json. Only here the true positions are read: whether the place the name was
  // photographed at is among the places that bear it (within TOLERANCE_M + 100 of the group's centre).
  const sheetOf=(group,feature)=>{const entry=group.asked?.find(item=>item.id===feature.id.replace(/#name$/,''));return entry&&!entry.item.read?{unit:entry.item.unit??null,class:entry.item.class??null}:{unit:null,class:null};};
  const nameRows=names.map(({group,feature,counted,failed,photos})=>{
    const centre=centreOf(group),nearestM=counted?.region.spots.length?Math.round(Math.min(...counted.region.spots.map(spot=>metres(spot,centre)))):null,sheet=sheetOf(group,feature);
    return {group:group.id,photos:[...photos].sort((a,b)=>a-b),label:feature.label,source:feature.fromRecord?'record':'question',complete:feature.fromRecord?feature.complete:null,sheet,
      region:counted?{total:counted.region.total,places:counted.region.places}:null,country:counted?.country?{total:counted.country.total,places:counted.country.places}:null,
      unitAlone:counted?.unitAlone??null,unitInRegion:counted?.unitInRegion??null,failed,
      narrower:{alone:Boolean(counted?.unitAlone&&sheet.unit&&rank(counted.unitAlone)<rank(sheet.unit)),inRegion:Boolean(counted?.unitInRegion&&sheet.unit&&rank(counted.unitInRegion)<rank(sheet.unit))},
      condition:Boolean(feature.fromRecord?counted?.region.places>0:true),real:{nearestM,among:nearestM!==null&&nearestM<=TOLERANCE_M+100}};
  });
  const tallyUnits=key=>Object.fromEntries(['point','few','city','none'].map(unit=>[unit,nameRows.filter(row=>(row[key]??'none')===unit).length]));
  const namesLine=!recordNames?null:{all:nameRows.length,fromRecord:nameRows.filter(row=>row.source==='record').length,sheet:Object.fromEntries(['few','city','country','none'].map(unit=>[unit,nameRows.filter(row=>(row.sheet.unit??'none')===unit).length])),
    alone:tallyUnits('unitAlone'),inRegion:tallyUnits('unitInRegion'),narrowerThanSheet:{alone:nameRows.filter(row=>row.narrower.alone).length,inRegion:nameRows.filter(row=>row.narrower.inRegion).length},
    onMap:nameRows.filter(row=>row.unitInRegion).length,realAmong:`${nameRows.filter(row=>row.real.among).length}/${nameRows.filter(row=>row.region?.places>0).length}`,
    recordConditions:nameRows.filter(row=>row.source==='record'&&row.condition).length,notReached:nameRows.filter(row=>row.failed).length};
  if(recordNames)writeFileSync(resolve(directory,'names.json'),JSON.stringify({schemaVersion:'person-names-v1',person:folder,createdAt:new Date().toISOString(),settings:{nameListMax:NAME_LIST_MAX,toleranceM:TOLERANCE_M,recordNames},kakaoCalls:api.calls,
    region:{assumed:region.assumed,name:region.name,areas:region.areas.map(area=>({name:area.name,depth:area.depth}))},names:nameRows},null,1));
  if(namesOnly){
    const line={person:name,kakaoCalls:api.calls,region:{assumed:region.assumed,areas:region.areas.length},names:namesLine};
    console.log(JSON.stringify(line));
    return line;
  }
  async function candidates(features){
    const conditions=conditionsOf(features);
    let found;
    try{found=await search.candidatesOf(conditions.kinds,region,{ownAreas:conditions.areas});}
    catch(error){
      if(error.code!=='kakao_budget'&&error.code!=='kakao_failed')throw error;
      found={status:error.code==='kakao_budget'?'budget':'map_failed',candidates:[],listedKinds:[],listed:0,checked:[],unchecked:[],absent:[]};
    }
    return {...found,conditions,areas:(await search.areasOf(conditions.areas).catch(()=>[])).filter(item=>item.radiusM)};
  }
  for(const group of groups){
    group.found=await candidates(group.searched);
    group.days=new Set(group.photos.map(photo=>photo.day)).size;
    group.perPhoto=[];
    for(const photo of group.photos){
      // A photo's own conditions: a name joined from pieces in several photos belongs to none of them.
      const own=group.zone?group.searched.filter(item=>item.photo===photo.index&&!item.joined):group.searched;
      group.perPhoto.push({photo,found:group.zone?await candidates(own):group.found});
    }
  }

  // ---------- 4. overlay, 5. grading ----------
  const registered=[{id:'place',lat:place.lat,lon:place.lon}],grade=evidence=>overlay(evidence,{registered,cellM:CELL_M});
  const short=result=>{const graded=result.places[0];return {support:graded.support,share:graded.share,searchRadiusM:graded.searchRadiusM,searchRegions:graded.searchRegions,verdict:graded.verdict.key};};
  const evidenceOf=(id,found,days=1)=>[{id,weight:weightOfDays(days),candidates:found.candidates},...areaEvidence(found.areas)];
  const together=grade([...groups.map(group=>({id:group.id,weight:weightOfDays(group.days),candidates:group.found.candidates})),...areaEvidence(region.areas)]);
  // Whether the group's real place is among its candidates.
  const truthOf=(found,centre)=>{
    if(!found.candidates.length)return {nearestM:null,included:false,q:null};
    const nearest=found.candidates.reduce((best,candidate)=>{const distanceM=metres(candidate,centre);return !best||distanceM<best.distanceM?{candidate,distanceM}:best;},null);
    return {nearestM:Math.round(nearest.distanceM),included:nearest.distanceM<=TOLERANCE_M+100,q:nearest.distanceM<=TOLERANCE_M+100?nearest.candidate.q:null};
  };
  const described=found=>({status:found.status,listedKinds:found.listedKinds,listed:found.listed,candidates:found.candidates.length,full:found.candidates.filter(candidate=>candidate.q===1).length,checked:found.checked,unchecked:found.unchecked,absent:found.absent,
    kinds:found.conditions.kinds.map(kind=>kind.label),common:found.conditions.common.map(kind=>kind.label),areas:found.areas.map(area=>({name:area.name,depth:area.depth}))});
  const output={schemaVersion:'person-search-v1',person:folder,createdAt:new Date().toISOString(),state:'noHigh',
    settings:{lifeM:LIFE_M,listMax,aroundMax:AROUND_MAX,nameListMax:NAME_LIST_MAX,recordNames,toleranceM:TOLERANCE_M,cellM:CELL_M,asks:ASKS,kakaoBudget:BUDGET},kakaoCalls:api.calls,names:namesLine,
    region:{assumed:region.assumed,name:region.name,areas:region.areas.map(area=>({name:area.name,depth:area.depth}))},
    groups:groups.map(group=>({id:group.id,zone:group.zone,photos:group.photos.map(photo=>photo.index),days:group.days,missing:group.missing??null,features:group.features.length,searched:group.searched.length,
      ...described(group.found),truth:truthOf(group.found,centreOf(group)),alone:short(grade(evidenceOf(group.id,group.found,group.days)))})),
    photos:groups.flatMap(group=>group.perPhoto.map(({photo,found})=>({index:photo.index,group:group.id,...described(found),truth:truthOf(found,photo),alone:short(grade(evidenceOf(`P${photo.index}`,found)))}))),
    together:{evidence:together.evidence,peak:together.peak,peakRegions:together.peakRegions,peakRadiusM:together.peakRadiusM,regions:together.regions,...short(together),supports:together.places[0].supports}};
  writeFileSync(resolve(directory,'result.json'),JSON.stringify(output,null,1));
  const tally=list=>Object.fromEntries(['found','near','area','none'].map(key=>[key,list.filter(item=>item.alone.verdict===key).length]));
  const far=value=>value===null?Infinity:value,bestOf=list=>list.reduce((best,item)=>!best||far(item.alone.searchRadiusM)<far(best.alone.searchRadiusM)?item:best,null);
  const line={person:name,asks,kakaoCalls:api.calls,region:{assumed:region.assumed,areas:region.areas.length,depth:Math.max(0,...region.areas.map(area=>area.depth))},names:namesLine,
    groups:{all:output.groups.length,listed:output.groups.filter(group=>group.status==='listed').length,everywhere:output.groups.filter(group=>group.status==='everywhere').length,noKinds:output.groups.filter(group=>group.status==='no_kinds').length,
      budget:output.groups.filter(group=>group.status==='budget'||group.status==='map_failed').length,notReady:lackingGroups.length,candidates:output.groups.filter(group=>group.status==='listed').map(group=>group.candidates),
      realPlaceAmong:`${output.groups.filter(group=>group.truth.included).length}/${output.groups.filter(group=>group.status==='listed').length}`},
    photosAlone:{...tally(output.photos),bestRadiusM:bestOf(output.photos)?.alone.searchRadiusM??null},
    groupsAlone:{...tally(output.groups),bestRadiusM:bestOf(output.groups)?.alone.searchRadiusM??null},
    together:{verdict:output.together.verdict,searchRadiusM:output.together.searchRadiusM,searchRegions:output.together.searchRegions,support:output.together.support,peak:output.together.peak,peakRegions:output.together.peakRegions,peakRadiusM:output.together.peakRadiusM}};
  console.log(JSON.stringify(line));
  return line;
}

for(const folder of folders)await person(folder);
