// Map check of a zone: how many places really have the pattern its photos show, and how much
// reading the photos together shrinks that number.
//   node --env-file=<lab>/.env scripts/verify-zone.mjs G1 [--asks 3]
//   node scripts/verify-zone.mjs G1 --reuse     step 4 only, on the counts already kept (no calls)
//   1. Claude turns every clue left in the zone into a search condition: an area written in a clue
//      ("마포구"), a kind of place (school, clothing shop) with the chain's name when the clue states
//      one (GS25), or nothing searchable. It sees the clue texts only.
//      A clue is asked about once per photo it was seen in, with that photo's own description: the
//      zone's evidence joins low clues of one kind (a school gate and a shop door are both "gate"),
//      and a joined description gives a mixed condition.
//      The question is asked ASKS times and a condition is used only when most answers agree on it.
//      Kept in map-spec.json.
//      Writing read from the photos themselves (read-zone.mjs, map-read.json) is asked about as
//      well: a chain's or a place's name, and pieces of one name seen in different photos, which
//      are joined. A joined name belongs to no single photo, so it is left out of the per-photo
//      patterns and counts only when the photos are read together.
//   2. Patterns counted on Kakao Local:
//        photo        the place clues of one photo, for every photo: what one photo narrows down to
//        places       every place clue of the zone, laid over each other one at a time
//        combination  each combination the zone judgement gave, with its own members
//      A pattern is searched in the area its own clues name. With no such clue it is Seoul, which
//      is an assumption (nothing in the photos says so) and is marked as such.
//   3. For a pattern, each kind's number in the area is asked first (one query). The rarest kind
//      is listed in full, and the other kinds are looked for around each of those places, rarest
//      first, on the places still left. Kinds found everywhere (cafes, convenience stores,
//      restaurants without a name) take nothing away and are not looked for. A place that has them all within TOLERANCE_M is a
//      candidate; candidates next to each other are one place.
//   4. Narrowing: the fewest candidates any one photo leaves, against the candidates all photos
//      leave together. That ratio is what reading the photos together adds.
//      The count also sets the unit: 1 = a single point (high), 2-5 = a few places (medium), more =
//      the area as a whole (low); candidates all within POINT_SPREAD_M of each other are a point.
//      Then photo by photo: what the photo reaches alone (its own analysis, and its own count on
//      the map) against what the zone reaches. A photo that the zone places more narrowly than
//      it is placed alone is `raised`: that is what reading the photos together adds. `spread`
//      names the photos the zone's risk comes from (they reach the zone's unit alone, by their
//      count on the map or their own analysis) and the photos that take it on.
//      A photo's own combinations were graded by the rule sheet ("three chains together: a point").
//      A combination of chains only (types A1, A2) is something a map can count in full: when every
//      member's chain was searched and found, the photo's count replaces the sheet's grade
//      (`regrade: 'map'`): the sheet's rule is a rule of thumb, the count is the count.
//      When a member's chain is not on the map the count says nothing about the whole combination
//      and the sheet's grade stays (`regrade: 'partial'`). Other types rest on what a map cannot
//      search (a building number, a skyline, the look of a place) and keep the sheet's grade.
// A kind that is not found at the real zone (the map does not list that shop, or the condition is
// wrong) is left out of the pattern and reported; this uses the true position, on this machine only,
// and keeps a bad condition from throwing the real place out. An attacker cannot do this.
// What an appearance says (a granite gate, a historic hall) cannot be searched, so only the kind of
// place is counted and the count is an upper bound: the real number is that or fewer.
// The photos' coordinates are never sent. Kakao is asked about the area and about public places in it.
//   private-data/zone-analysis/<zone>/map-spec-prompt.txt   the question
//   private-data/zone-analysis/<zone>/map-spec.json    the search conditions (Claude's answers)
//   private-data/zone-analysis/<zone>/map-check.json   the candidates and the adjusted risk
import { readFileSync,writeFileSync,existsSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { UNITS,RISK_KO,rank,narrowest,ruleBasis,spreadOf } from '../lib/zone-analysis.mjs';
import { kakao } from '../lib/kakao.mjs';
import { TOLERANCE_M,FEW_MAX,POINT_SPREAD_M,unitOf,kindKey,askedOf,specPromptOf,featuresOf,patternCounter,rows,describe,membersOf,judged } from '../lib/map-check.mjs';
// A run stops listing further kinds after this many queries.
const CALL_MAX=20000;

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
process.env.KKOK_LEGACY_ROOT||='C:/KKokKKok/KkokKkok-PoC';
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
// How many times the conditions are asked for (--asks N).
const ASKS=process.argv.includes('--asks')?Number(process.argv[process.argv.indexOf('--asks')+1]):3;

const zoneId=process.argv[2];
const zone=readJson(resolve(root,'private-data/zones.json')).zones.find(item=>item.id===zoneId);
const directory=resolve(root,'private-data/zone-analysis',zoneId||'');
if(!zone||!existsSync(resolve(directory,'result.json'))){console.error('usage: node --env-file=<lab>/.env scripts/verify-zone.mjs <zone id>   (run analyze-zone.mjs first)');process.exit(2);}
const result=readJson(resolve(directory,'result.json')),evidence=new Map(result.evidence.map(item=>[item.id,item]));

// ---------- 1. search conditions ----------
const asked=askedOf(result.evidence);
// Writing read from the photos themselves, one clue each. Not evidence of the zone judgement: it has no unit of its own.
const readPath=resolve(directory,'map-read.json'),readings=existsSync(readPath)?readJson(readPath).readings:[];
for(const reading of readings){
  const item={id:reading.id,key:`read|${reading.on}`,isText:true,texts:[reading.text],unit:'city',read:reading};
  evidence.set(item.id,item);
  asked.push({id:`${reading.id}@${reading.photo}`,evidenceId:reading.id,photo:reading.photo,item,descriptions:[reading.what].filter(Boolean)});
}
const handledNames=[...new Set(result.photos.flatMap(photo=>photo.taken.flatMap(clue=>clue.texts??[])))];
const specPrompt=specPromptOf(asked,handledNames),specSha=createHash('sha256').update(specPrompt).digest('hex');
const specPath=resolve(directory,'map-spec.json');
writeFileSync(resolve(directory,'map-spec-prompt.txt'),specPrompt);
let spec=existsSync(specPath)?readJson(specPath):null;
if(spec?.promptSha256!==specSha||!Array.isArray(spec.answers))spec={promptSha256:specSha,answers:[]};
if(process.argv.includes('--prompt-only')){console.log(JSON.stringify({zone:zoneId,clues:asked.length,readings:readings.length,answers:spec.answers.length}));process.exit(0);}
// --reuse: step 4 again on the counts kept in map-check.json, asking neither Claude nor Kakao (after
// a change to the zone analysis or to step 4 itself).
if(process.argv.includes('--reuse')){
  const kept=resolve(directory,'map-check.json');
  if(!existsSync(kept)){console.error('--reuse needs a map-check.json from an earlier run');process.exit(2);}
  // What each kept count says about the unit is worked out again as well (lib/map-check.mjs judged).
  const old=readJson(kept);
  old.combinations=old.combinations.map(combo=>combo.count===null?combo:{...combo,...judged(combo,combo.features,combo.unitBefore,combo)});
  const output=conclude(old.perPhoto,old.combinations,{kakaoCalls:old.kakaoCalls,specModel:old.specModel,conditions:old.conditions});
  writeFileSync(kept,JSON.stringify(output,null,1));
  console.log(output.statement);
  process.exit(0);
}
if(asked.length&&spec.answers.length<ASKS){
  const provider=(await import(pathToFileURL(resolve(lab,'lib/paper-claude.mjs')).href)).researchProvider(process.env),stage=provider.stage('rules');
  if(provider.name!=='claude'||!provider.configured(stage)){console.error(`No Claude credential. ${provider.hint}`);process.exit(2);}
  while(spec.answers.length<ASKS){
    let reply;
    try{reply=await provider.llm({model:stage.model,reasoningEffort:stage.reasoningEffort,text:specPrompt});}
    catch(error){console.error(JSON.stringify({zone:zoneId,status:'failed',step:'spec',error:error.message,code:error.code??null,httpStatus:error.status??null}));process.exit(1);}
    const text=reply.text.replace(/^\uFEFF/,''),json=JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1));
    spec.answers.push({answeredAt:new Date().toISOString(),model:reply.raw?.responseModel??stage.model,clues:json.clues});
    writeFileSync(specPath,JSON.stringify(spec,null,1));
  }
}
const features=featuresOf(asked,spec.answers);

// ---------- 2. Kakao, asked once per question ----------
const api=kakao(),centre={lat:zone.center.lat,lon:zone.center.lon},pattern=patternCounter({api,centre,callMax:CALL_MAX});
const unitOfMembers=members=>narrowest([...new Set(members.map(item=>item.evidenceId))].map(id=>evidence.get(id).unit));

// What one photo narrows down to, for every photo that shows a place a map lists.
const perPhoto=[];
for(const photo of zone.photos){
  const members=features.filter(item=>item.photo===photo.index&&item.role!=='none'&&!item.joined);
  if(!members.some(item=>item.role==='place')){const own=result.photos.find(item=>item.index===photo.index);perPhoto.push({index:photo.index,ruleUnit:own.unit,clueUnit:own.clueUnit,regrade:'none',count:null,verdict:'none',area:null,labels:[],note:'지도에 실리는 장소 단서가 없습니다.'});continue;}
  const counted=await pattern(members);
  // Whether the map checked the photo's own combinations: every member clue searched and found.
  const own=result.photos.find(item=>item.index===photo.index),narrowing=own.combinations.filter(combo=>rank(combo.unit)<rank(own.clueUnit));
  const ofClue=clueId=>members.filter(feature=>evidence.get(feature.evidenceId).members?.some(member=>member.photo===photo.index&&member.clueIds.includes(clueId)));
  const found=feature=>(counted.usedKeys??[]).includes(kindKey(feature));
  // A member clue's chains: all found, some missing from the map, or none stated.
  const clueState=clueId=>{const chains=ofClue(clueId).filter(feature=>feature.role==='place'&&feature.brand);return !chains.length?'unsearched':chains.every(found)?'found':'missing';};
  const chainsOnly=narrowing.every(combo=>/^A[12]$/.test(combo.type)),states=narrowing.flatMap(combo=>combo.clueIds.map(clueState));
  const regrade=!narrowing.length||!chainsOnly||counted.verdict!=='counted'?'none':states.every(state=>state==='found')?'map':states.some(state=>state==='missing')?'partial':'none';
  perPhoto.push({index:photo.index,ruleUnit:own.unit,clueUnit:own.clueUnit,regrade,count:counted.count??null,spreadM:counted.spreadM??null,verdict:counted.verdict,area:counted.area,labels:rows(members).filter(item=>item.role==='place').map(item=>item.label),used:counted.used??[],steps:counted.steps??[],note:counted.note});
}
const combinations=[];
// Every place clue of the zone, laid over each other.
const everything=features.filter(item=>item.role!=='none');
if(everything.some(item=>item.role==='place'))
  combinations.push(describe({id:'zone-places',kind:'places',type:'places',evidenceIds:[...new Set(everything.map(item=>item.evidenceId))],claim:'구역의 사진들에 나온 장소 단서를 전부 겹쳤을 때'},everything,unitOfMembers(everything),await pattern(everything)));
// Each combination the zone judgement gave, with its members' conditions (membersOf).
for(const combo of result.combinations){
  const members=membersOf(features,combo.evidenceIds);
  combinations.push(describe({id:combo.id,kind:'combination',type:combo.type,evidenceIds:combo.evidenceIds,claim:combo.reason},members,combo.unit,await pattern(members)));
}

// ---------- 4. narrowing, and the zone's risk worked out again ----------
// perPhoto and combinations as steps 2-3 make them, or as a map-check.json kept from before (--reuse).
// meta: {kakaoCalls,specModel,conditions}. Returns what map-check.json holds.
function conclude(perPhoto,combinations,meta){
  // The fewest candidates one photo leaves, against what all photos leave together.
  const together=combinations.find(combo=>combo.kind==='places'&&combo.count!==null)??null;
  const alone=perPhoto.filter(item=>item.count!==null).reduce((a,b)=>a===null||b.count<a.count?b:a,null);
  const narrowing=together?{together:together.count,spreadM:together.spreadM,gathered:together.spreadM<=POINT_SPREAD_M,area:together.area,bestPhoto:alone?{index:alone.index,count:alone.count,spreadM:alone.spreadM,area:alone.area}:null,
    factor:alone&&together.count?Number((alone.count/together.count).toFixed(2)):null}:null;
  // A pattern counts only while it is narrower than each of its members.
  const standing=combinations.filter(combo=>rank(combo.unitAfter)<rank(narrowest(combo.evidenceIds.map(id=>evidence.get(id).unit))));
  // What one photo's own count says: nothing when the area was only assumed and many places are left.
  const mapUnit=item=>item.count===null?null:item.spreadM<=POINT_SPREAD_M?'point':item.count>FEW_MAX&&item.area.assumed?null:unitOf(item.count);
  for(const item of perPhoto)item.unitAlone=narrowest([item.regrade==='map'?item.clueUnit:item.ruleUnit,mapUnit(item)].filter(Boolean));
  const unitAfter=narrowest([result.clueUnit,...perPhoto.map(item=>item.unitAlone),...standing.map(combo=>combo.unitAfter)]);
  const regraded=perPhoto.filter(item=>item.regrade==='map'&&item.unitAlone!==item.ruleUnit);
  // What a photo rests on: its count on the map when that is what places it, else its own analysis.
  for(const item of perPhoto){
    const own=result.photos.find(photo=>photo.index===item.index),fromRule=item.regrade==='map'?item.clueUnit:item.ruleUnit,fromMap=mapUnit(item);
    item.unitTogether=unitAfter;item.raised=rank(unitAfter)<rank(item.unitAlone);
    item.basis=fromMap===item.unitAlone&&rank(fromMap)<rank(fromRule)?{kind:'map',count:item.count,area:item.area}:ruleBasis(own,item.unitAlone);
  }
  const lifted=perPhoto.filter(item=>item.raised),raised=lifted.length>0;
  // What places the zone that narrowly: one photo alone, or only the photos together.
  const strongest=perPhoto.reduce((a,b)=>a===null||rank(b.unitAlone)<rank(a.unitAlone)?b:a,null);
  const raisedBy=strongest&&rank(strongest.unitAlone)<=rank(unitAfter)?{kind:'photo',index:strongest.index}:{kind:'together'};
  // Which photos the risk comes from and which take it on; the patterns across photos that reach the zone's unit too.
  // A combination's photos are its members' (its searched features leave out what a map cannot search).
  const photosOf=combo=>[...new Set(combo.kind==='places'?(combo.features||[]).flatMap(feature=>feature.photos||[]):combo.evidenceIds.flatMap(id=>evidence.get(id)?.photos??[]))].sort((a,b)=>a-b);
  const counted=combo=>combo.count===null?'지도로 셀 수 없음':combo.count<=FEW_MAX||rank(combo.unitAfter)<rank(combo.unitBefore)?`지도 ${combo.count}곳`:`지도로는 ${combo.count}곳, 모델 판정 유지`;
  const spread=spreadOf({zoneUnit:unitAfter,units:perPhoto,combinations:standing.map(combo=>({id:combo.id,type:combo.type,unit:combo.unitAfter,photos:photosOf(combo),
    label:`사진 ${photosOf(combo).join('·')}의 ${combo.kind==='places'?'장소 단서를 전부 겹친 것':combo.type==='other'?'규칙표 밖 조합(other)':`조합 ${combo.type}`}(${counted(combo)})`}))});
  const regradedLine=regraded.length?` 사진 한 장 안의 조합을 지도로 다시 매겼습니다(${regraded.map(item=>`사진 ${item.index}: 규칙표 ${UNITS[item.ruleUnit].ko} → 지도 ${item.count}곳, ${UNITS[item.unitAlone].ko}`).join(', ')}).`:'';
  const liftedLine=regradedLine+(raised?` 사진 ${perPhoto.length}장 중 ${lifted.length}장은 혼자일 때보다 더 좁혀집니다(${lifted.map(item=>`사진 ${item.index}: ${UNITS[item.unitAlone].ko} → ${UNITS[item.unitTogether].ko}`).join(', ')}). ${spread.cause}`:' 어느 사진도 혼자일 때보다 더 좁혀지지 않습니다.');
  const risk=unit=>`${RISK_KO[UNITS[unit].risk]}(${UNITS[unit].ko})`;
  const distance=m=>m>=1000?`${(m/1000).toFixed(1)}km`:`${m}m`;
  const place=area=>`${area.name}${area.assumed?'(가정)':''}`;
  let statement;
  if(!together)statement=`지도로 셀 수 있는 장소 단서의 조합이 없습니다. 구역의 위험도는 ${risk(unitAfter)}입니다.${liftedLine}`;
  else{
    const shrink=!narrowing.bestPhoto?`사진 한 장만으로는 지도에서 셀 수 있는 것이 없었고, 사진들의 장소 단서를 전부 겹치면 ${place(together.area)}에서 ${together.count}곳이 남습니다.`
      :narrowing.factor>1?`사진 한 장으로 가장 좁힌 것은 사진 ${narrowing.bestPhoto.index}의 ${place(narrowing.bestPhoto.area)} ${narrowing.bestPhoto.count}곳인데, 사진들을 겹치면 ${place(together.area)} ${together.count}곳으로 줄어듭니다(${narrowing.factor}배).`
      :`사진들의 장소 단서를 전부 겹쳐도 ${place(together.area)} ${together.count}곳으로, 사진 ${narrowing.bestPhoto.index} 한 장(${narrowing.bestPhoto.count}곳)보다 줄지 않습니다.`;
    const far=together.count>1?` 남은 ${together.count}곳은 서로 가장 멀리 ${distance(together.spreadM)} 떨어져 있어, ${together.spreadM<=POINT_SPREAD_M?`${distance(POINT_SPREAD_M)} 안에 모여 있습니다. 어느 곳을 짚어도 맞힌 것으로 봅니다.`:`${distance(POINT_SPREAD_M)} 안에 모여 있지 않습니다.`}`:'';
    statement=`${shrink}${far} 구역의 위험도는 ${risk(result.zoneUnit)} → ${risk(unitAfter)}${unitAfter===result.zoneUnit?' (변화 없음)':''}입니다.${liftedLine}`;
  }
  return {schemaVersion:'zone-map-check-v4',zone:zoneId,createdAt:new Date().toISOString(),source:'Kakao Local API',kakaoCalls:meta.kakaoCalls,toleranceM:TOLERANCE_M,fewMax:FEW_MAX,pointSpreadM:POINT_SPREAD_M,specModel:meta.specModel,
    conditions:meta.conditions,perPhoto,narrowing,combinations,zoneUnitBefore:result.zoneUnit,zoneUnitAfter:unitAfter,zoneRiskAfter:UNITS[unitAfter].risk,raisedAfter:raised,raisedBy,raisedPhotos:lifted.map(item=>item.index),regradedPhotos:regraded.map(item=>item.index),spread,statement};
}
const searched=features.filter(item=>item.role!=='none');
const output=conclude(perPhoto,combinations,{kakaoCalls:api.calls,specModel:spec.answers[0]?.model??null,
  conditions:{asks:ASKS,clues:features.length,searched:searched.length,readings:readings.length,readSearched:searched.filter(item=>item.read).length,readHandled:features.filter(item=>item.sameAsHandled).length,joined:[...new Set(features.filter(item=>item.joined).map(item=>item.brand))],unanimous:searched.filter(item=>item.agreement===item.asks).length,disagreed:features.filter(item=>item.disagreed).length}});
writeFileSync(resolve(directory,'map-check.json'),JSON.stringify(output,null,1));
const place=area=>`${area.name}${area.assumed?'(가정)':''}`;
console.log(JSON.stringify({zone:zoneId,kakaoCalls:api.calls,conditions:output.conditions,zoneUnit:`${result.zoneUnit}->${output.zoneUnitAfter}`,raisedAfter:output.raisedAfter,narrowing:output.narrowing,
  perPhoto:perPhoto.map(item=>`${item.index}: ${item.count===null?item.verdict:`${item.count}곳 ${place(item.area)}`} [${item.labels.join(', ')}]`),
  combinations:combinations.map(combo=>({id:combo.id,verdict:combo.verdict,count:combo.count,area:combo.area&&place(combo.area),unit:`${combo.unitBefore}->${combo.unitAfter}`,
    steps:(combo.steps||[]).map(step=>`${step.label}${step.skipped?' 뺌':` → ${step.count}곳`}`)}))},null,1));
console.log(output.statement);
