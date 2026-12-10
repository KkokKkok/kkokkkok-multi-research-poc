// RESEARCH ONLY. The app path's person check (lib/person-check.mjs, what server.mjs runs in the
// background) on a research person, to see that it gives what scripts/guess-records.mjs measured.
//   node --env-file=<lab>/.env scripts/check-person.mjs <folder>|<letter>|--all [--plan] [--replay|--handoff] [--rounds 1] [--budget 30]
//   --plan     asks nobody: per person, whether the app path's notes are the records the research
//              script's notes are, and how many photos lie outside the marking place, beyond limits.zoneM of the place (the app path
//              leaves those out).
//   --replay   asks no model: the answers `guess-records.mjs --top 5` kept (result.evidence.top5.json)
//              are given again when the state asked about holds exactly the records of one of its
//              rounds, with the photo numbers in the ids changed to the app path's (the app path
//              numbers the photos by record id). The reading of the answer is the kept one too. The
//              geocoder and the map are asked for real. A replayed answer was given to the same
//              records in another order: it shows that the path works, not what a model says to it.
//              A kept answer is one asking and is given once: when it does not find the marking
//              place the check asks again, there is nothing kept to give, and the state ends as
//              'failed' with code kept_answer_given (2026-12-08; before, the one answer was given
//              three times and read as three askings that all missed).
//   --handoff  the lab's file hand-off: requests under private-data/person-check-research/_requests,
//              exit code 4 while one waits.
//   both       the kept answers first, each once; what they do not cover (a question no kept answer
//              was given to, the second and third asking of one) is handed off. What the stand-in
//              answers is read by a stand-in too.
//   neither    the lab's Claude provider (a paid call).
//   --rounds N after a state that finds the place, every record its result names is taken as edited
//              (the clues it was made from) and the next state is checked: N states at most.
// A run starts the person afresh: what an earlier run of this script kept for the person is removed
// first (private-data/person-check-research, this script's own; the service's checks are elsewhere).
// Prints letters and numbers only.
import { readFileSync,existsSync,rmSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { gatherZone } from '../lib/zone-analysis.mjs';
import { kakao,metres } from '../lib/kakao.mjs';
import { loadPlaces } from '../lib/places.mjs';
import { toolsOf,clearOfExamples } from '../lib/answer-place.mjs';
import { notesOfPhoto,withoutUsed,readAgainBy } from '../lib/person-guess.mjs';
import { personStore,checkPerson,stateOf,CHECK_LIMITS } from '../lib/person-check.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
process.env.KKOK_LEGACY_ROOT||='C:/KKokKKok/KkokKkok-PoC';
const fromLab=name=>import(pathToFileURL(resolve(lab,'lib',name)).href);
const {ruleFor}=await fromLab('paper-rules.mjs'),{sameText,normalizeText}=await fromLab('paper-evidence.mjs'),{cotLocationPrompt}=await fromLab('paper-prompts.mjs'),
  {extractLists,parseStringList}=await fromLab('paper-pipeline.mjs'),{naverGeocode,isBlocking}=await fromLab('paper-score.mjs');
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));

const args=process.argv.slice(2),flag=name=>args.includes(`--${name}`),valueOf=(name,fallback)=>flag(name)?args[args.indexOf(`--${name}`)+1]:fallback;
const ROUNDS=Number(valueOf('rounds',1)),BUDGET=Number(valueOf('budget',CHECK_LIMITS.kakaoCheckMax)),planOnly=flag('plan'),replay=flag('replay'),handoff=flag('handoff');
const zones=readJson(resolve(root,'private-data/zones.json')),{places}=loadPlaces(root);
const folders=flag('all')?places.map(place=>place.folder):[/^[A-Z]$/.test(args[0]??'')?places[args[0].charCodeAt(0)-65]?.folder:args[0]];
if(!folders.every(folder=>places.some(place=>place.folder===folder))||!(ROUNDS>=1&&BUDGET>=0)){
  console.error('usage: node --env-file=<lab>/.env scripts/check-person.mjs <folder>|<letter>|--all [--plan] [--replay|--handoff] [--rounds 1] [--budget 30]');process.exit(2);}
const letter=folder=>String.fromCharCode(65+places.findIndex(place=>place.folder===folder));
const checkLab={ruleFor,sameText,normalizeText,addressPrompt:cotLocationPrompt(1),
  parseAnswer:text=>{const lists=extractLists(text);return {clues:parseStringList(lists.clueListRaw)??[],addresses:parseStringList(lists.addressListRaw)??[]};}};
const limits={...CHECK_LIMITS,kakaoCheckMax:BUDGET,questions:Math.max(CHECK_LIMITS.questions,ROUNDS)},store=personStore(root,{directory:'private-data/person-check-research'});
const recordOf=note=>`${note.runId}|${note.evidenceId}`;

// ---------- the research script's notes and rounds (scripts/guess-records.mjs --top 5) ----------
const readAgain=readAgainBy(sameText,normalizeText);
function researchOf(folder,members){
  const notes=members.flatMap(photo=>{
    const run={...readJson(resolve(lab,'private-data/paper/runs',`${photo.runId}.json`)),id:photo.runId};
    if(!run.rules||!run.evidence)return [];
    const gathered=gatherZone({photos:[{index:photo.index,runId:photo.runId,run}],judge:ruleFor,sameText,normalizeText});
    return notesOfPhoto('evidence',{index:photo.index,run,pool:gathered.pool,out:gathered.handled(run),rule:ruleFor(run)}).map(note=>({...note,runId:photo.runId}));
  });
  const file=resolve(root,'private-data/person-records-guess',folder,'result.evidence.top5.json'),kept=existsSync(file)?readJson(file):null,rounds=[];
  let left=notes;
  for(const round of kept?.rounds??[]){
    const run=round.runs[0];
    rounds.push({round:round.round,records:new Set(left.map(recordOf)),answer:run.answer,reading:run.reading,reach:round.result.reach,distanceM:round.result.distanceM});
    left=withoutUsed(left,run.used.slice(0,kept.top).map(item=>item.id),readAgain).left;
  }
  return {notes,rounds};
}

// ---------- the model ----------
const STAND_IN='claude-fable-5-2',requests=resolve(root,'private-data/person-check-research/_requests');
const {handoffLlm,HANDOFF_PENDING}=handoff?await fromLab('paper-handoff.mjs'):{};
const pending=error=>handoff&&error?.message===HANDOFF_PENDING;
let provider=null,standIn=null;
async function llm(text,stageName,attempt=1){
  if(handoff)return {text:(await (standIn??=handoffLlm(requests))({model:STAND_IN,text,attempt})).text,raw:{responseModel:`${STAND_IN} (hand-off)`,usage:null}};
  if(!provider){
    provider=(await fromLab('paper-claude.mjs')).researchProvider(process.env);
    if(provider.name!=='claude'||!provider.configured(provider.stage(stageName))){console.error(`No Claude credential. ${provider.hint}`);process.exit(2);}
  }
  const stage=provider.stage(stageName);
  return provider.llm({model:stage.model,reasoningEffort:stage.reasoningEffort,text,attempt});
}
// The kept answers as a model: which round a question is of is told by the records it holds.
function replayOf(research,appIndex,researchIndex){
  const given=[],renumber=text=>String(text).replace(/\bP(\d+)-e(\w+)/g,(whole,index,rest)=>{const runId=researchIndex.get(Number(index));return runId&&appIndex.has(runId)?`P${appIndex.get(runId)}-e${rest}`:whole;});
  const runOfIndex=new Map([...appIndex].map(([runId,index])=>[index,runId]));
  return {given,
    ask:async prompt=>{
      const asked=new Set([...prompt.matchAll(/^P(\d+)-e(\w+): /gm)].map(match=>`${runOfIndex.get(Number(match[1]))}|ev-${match[2]}`));
      const round=research.rounds.find(item=>item.records.size===asked.size&&[...asked].every(record=>item.records.has(record)));
      if(!round)throw Object.assign(new Error('no kept answer'),{code:'no_kept_answer'});
      if(given.some(item=>item.round===round.round))throw Object.assign(new Error('the kept answer was given already'),{code:'kept_answer_given'});
      const answer=renumber(round.answer);
      given.push({round:round.round,answer,reading:round.reading});
      return {text:answer,raw:{responseModel:'replay',usage:null}};
    },
    read:async text=>{
      const kept=given.find(item=>text.includes(item.answer))?.reading;
      if(!kept)throw Object.assign(new Error('no kept reading'),{code:'no_kept_reading'});
      const {written,korean,relation,area,road,abroad}=kept;
      return {text:JSON.stringify({written,korean,relation,area,road,abroad}),usage:null};
    }};
}

let kakaoCalls=0,waiting=0;
async function person(folder){
  const place=places.find(item=>item.folder===folder),centre={lat:place.lat,lon:place.lon},name=letter(folder);
  const members=[...zones.zones.filter(zone=>zone.folder===folder).flatMap(zone=>zone.photos),...zones.singles.filter(photo=>photo.folder===folder)].sort((a,b)=>a.index-b.index);
  const runs=new Map(members.map(photo=>[photo.runId,readJson(resolve(lab,'private-data/paper/runs',`${photo.runId}.json`))]));
  // As lib/cumulative.mjs picks them: the judged photos inside the marking place.
  const near=members.filter(photo=>runs.get(photo.runId).rules&&metres(photo,centre)<=limits.zoneM),ready=near.filter(photo=>runs.get(photo.runId).evidence);
  const research=researchOf(folder,members),state=stateOf({photos:ready.map(photo=>({id:photo.runId,run:runs.get(photo.runId)})),place:centre,lab:checkLab,limits});
  const appRecords=new Set(state.notes.map(note=>`${note.photoId}|${note.evidenceId}`)),researchRecords=new Set(research.notes.map(recordOf));
  const plan={person:name,photos:members.length,far:members.length-members.filter(photo=>metres(photo,centre)<=limits.zoneM).length,withoutEvidence:near.length-ready.length,
    records:{app:appRecords.size,research:researchRecords.size,onlyApp:[...appRecords].filter(record=>!researchRecords.has(record)).length,onlyResearch:[...researchRecords].filter(record=>!appRecords.has(record)).length},
    takenOut:state.takenOut,cannotBeCovered:state.notes.filter(note=>!note.coverable).length,withoutBox:state.notes.filter(note=>!note.region).length,promptChars:state.prompt.length,keptRounds:research.rounds.length};
  if(planOnly){console.log(JSON.stringify(plan));return;}
  if(!clearOfExamples([centre,...members]))throw new Error('a place or a photo lies within 10 km of an example in the reading prompt (lib/answer-place.mjs EXAMPLES)');
  rmSync(resolve(store.base,'persons',state.person),{recursive:true,force:true});
  const order=[...near.map(photo=>photo.runId)].sort(),appIndex=new Map(order.map((runId,index)=>[runId,index+1])),researchIndex=new Map(members.map(photo=>[photo.index,photo.runId]));
  const kept=replay?replayOf(research,appIndex,researchIndex):null,edited=new Map(),states=[];
  // With both flags: where nothing kept can be given, the stand-in is asked.
  const fresh=error=>handoff&&['no_kept_answer','kept_answer_given','no_kept_reading'].includes(error?.code);
  const ask=kept?async(text,attempt)=>{try{return await kept.ask(text);}catch(error){if(!fresh(error))throw error;return llm(text,'locator',attempt);}}:(text,attempt)=>llm(text,'locator',attempt);
  const read=kept?async text=>{try{return await kept.read(text);}catch(error){if(!fresh(error))throw error;return llm(text,'rules');}}:text=>llm(text,'rules');
  for(let round=1;round<=ROUNDS;round++){
    let api=null,status;
    const toolsFor=budget=>{const kit=toolsOf({naverGeocode,isBlocking,isPending:pending,api:()=>api??=kakao(process.env,{budget}),llm:read});return {...kit,calls:()=>api?.calls??0};};
    try{
      status=await checkPerson({photos:near.map(photo=>({id:photo.runId,lat:photo.lat,lon:photo.lon,edited:[...(edited.get(photo.runId)??[])]})),place:centre,store,readRun:id=>runs.get(id)??null,
        ask,toolsFor,lab:checkLab,limits});
    }catch(error){
      if(pending(error)||error.code==='answer_pending'){waiting++;states.push({state:'waiting'});break;}
      // With a kept answer missing: how many records the state holds, against the research round's.
      const asked=stateOf({photos:ready.map(photo=>({id:photo.runId,run:runs.get(photo.runId),edited:[...(edited.get(photo.runId)??[])]})),place:centre,lab:checkLab,limits}).left;
      states.push({state:'failed',code:String(error.code??'check_failed'),records:asked.length,...(kept?{researchRecords:research.rounds[round-1]?.records.size??null,keptDistanceM:kept.given.length?research.rounds.find(item=>item.round===kept.given.at(-1).round)?.distanceM??null:null}:{})});break;
    }finally{kakaoCalls+=api?.calls??0;}
    if(status.state!=='done'){states.push({state:status.state,why:status.why});break;}
    const result=store.read(state.person,`states/${status.key}/result.json`),replayed=kept?.given.at(-1)?.round??null,before=research.rounds.find(item=>item.round===replayed);
    states.push({question:result.question,records:result.counts.records,edited:result.counts.edited,verdict:result.verdict,reach:result.reach,distanceM:result.asks.map(item=>item.distanceM),asks:result.asks.length,advice:result.advice,
      named:result.suggestions.filter(item=>item.why==='named').length,sameText:result.suggestions.filter(item=>item.why==='same_text').length,cover:result.suggestions.filter(item=>item.action==='cover').length,
      takeOut:result.suggestions.filter(item=>item.action==='remove_photo').length,suggestedPhotos:new Set(result.suggestions.map(item=>item.photoId)).size,photosToRemove:result.photosToRemove.length,unknownIds:result.asks.map(item=>item.unknownIds),
      ...(kept?{replayedRound:replayed,research:{reach:before?.reach??null,distanceM:before?.distanceM??null}}:{})});
    if(result.verdict==='safe'||!result.suggestions.length)break;
    for(const item of result.suggestions)edited.set(item.photoId,new Set([...(edited.get(item.photoId)??[]),...item.clueIds]));
  }
  console.log(JSON.stringify({...plan,states}));
}

for(const folder of folders)await person(folder);
if(!planOnly)console.error(JSON.stringify({kakaoCalls,waiting}));
if(waiting){console.error(`${waiting} person(s) wait for a stand-in under ${requests} (the lab's paper-handoff.mjs handoffBrief says what to tell it).`);process.exit(4);}
