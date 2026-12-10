// The marking-place check of the cumulative score service. A marking place (마킹 장소) is a place the
// user marked (home, school, work), taken as the area within `zoneM` of the marked point (1 km since
// 2026-12-08; 3 km before). The check: whether what is left of the user's photos taken inside that
// area, once every clue that is high alone is covered, still gives the marking place away when it is
// all read together. ("person" in the names here is from when the unit was called one person's
// photos: it is one marking place of one user.) scripts/guess-records.mjs measured it on the research photos (task 4 of
// cumulative-redesign-report.md); this is the same question as a background job of server.mjs, for
// the photos a caller of POST /api/cumulative names.
//   1. notes      per photo, the evidence records that are left when the photo is read alone
//                 (lib/zone-analysis.mjs gatherZone on the one photo, lib/person-guess.mjs notesOfPhoto
//                 'evidence'), without the records the caller says an edit has covered (`edited`).
//   2. question   the notes as text and the lab's address-guess prompt, asking for the `top` records
//                 that did the most (notesQuestion). No photo, no position, and none of the Detector's
//                 sentences: those hold what it thought the place was.
//   3. grading    where the answer points (lib/answer-place.mjs), against the registered place. The
//                 distance is measured here; what goes out is the answer's own address and name.
//   4. verdict    'exposed' when an answer falls inside the marking place (within `zoneM` of the
//                 marked point): the same circle the photos were gathered by. The records it named,
//                 and the same writing in other photos, are what to edit first. An answer that does
//                 not find the place is not believed alone (measured: one "not found" was contradicted
//                 by a second asking): the question is asked `safeAsks` times in all, and 'safe' needs
//                 every answer to miss. A miss that a failing geocoder, map or model stands behind is
//                 no answer at all: the check fails and is tried again later.
//                 Between the two (2026-12-09): 'narrowed' when no answer falls inside the marking
//                 place but one comes within `nearM` of the marked point (3 km): the place was not
//                 found, its neighbourhood was. Measured on one place: three askings all pointed at
//                 the same spot 1.4 km off, which 'safe' would have called not found. The records
//                 that answer named are given as with 'exposed', and the advice is 'optional':
//                 covering them helps, and nothing says photos must go.
//   5. questions  each state of the notes that is asked about is one question. The photos of a person
//                 are asked about `questions` times at most: when the last question still finds the
//                 place the advice is to take photos out ('remove_photos'), not to edit more, and a
//                 further state is not asked about ('limit'). A state asked about before is answered
//                 from what is kept.
// Differences from the research script, all decided for the app path:
//   (which clues are high alone is judged as the research script judges it and as the single analysis
//   shows it: the lab's ruleFor, the rule sheet with the raise of a clue an address guess found the
//   place by. lib/group-analysis.mjs goes by the sheet alone.)
//   - the photos are numbered in the order of their record ids, so the same photos give the same
//     question whatever order a caller names them in;
//   - a record counts as edited when every clue it was made from is (a caller knows clues, not
//     records);
//   - what to do about a record goes by what it is: letters and marks can be covered ('cover'); the
//     look of a thing and what is true of the whole scene (the language of the signs) cannot, so the
//     photo is what to take out, or to crop ('remove_photo'). `region` says whether the single
//     analysis already has a box for it: most records that are low or medium alone have none (boxes
//     are made for the higher tiers), and such a one is covered by hand;
//   - the answer, its address and the place it names are not kept: only how near it came.
// What is kept, under private-data/person-check/persons/<person>/ (<person>: the hash of the photos'
// record ids and the registered place):
//   rounds.json                  the states asked about, in order: {state, at, verdict, reach}
//   failure.json                 the last failure {code, at, retryMs?}, or null
//   states/<state>/prompt.txt    the question (<state>: the hash of the question)
//   states/<state>/result.json   verdict, how near each answer came, the records to edit first
import { readFileSync,writeFileSync,mkdirSync,existsSync,renameSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { gatherZone } from './zone-analysis.mjs';
import { grader } from './answer-place.mjs';
import { notesOfPhoto,notesQuestion,withoutUsed,readAgainBy } from './person-guess.mjs';

export const PERSON_CHECK_VERSION='person-check-v3';
// questions, safeAsks and top are what task 4 measured with (3 rounds, 5 records); maxRecords is a
// guard only (the largest question measured held 319 records). zoneM is the radius of a marking
// place: which photos are read together, and how near an answer must come to have found it. nearM is
// the ring around it: an answer outside the marking place and within nearM has narrowed it down.
export const CHECK_LIMITS={zoneM:1000,nearM:3000,questions:3,safeAsks:3,top:5,maxRecords:1000,kakaoCheckMax:30,kakaoDayMax:3000,retryMs:10*60*1000,notReadyRetryMs:60*1000};
const sha=text=>createHash('sha256').update(text).digest('hex');
const sorted=ids=>[...ids].map(String).sort();
// The radii are part of the key: what was asked and decided for other radii is not this check's
// (nor what was decided before there was a ring: those keys held no `near`).
export const personKey=(ids,place,zoneM=CHECK_LIMITS.zoneM,nearM=CHECK_LIMITS.nearM)=>sha([...sorted(ids),`@${place.lat.toFixed(5)},${place.lon.toFixed(5)}`,`zone ${zoneM}`,`near ${nearM}`].join('\n')).slice(0,32);

// directory: where under `root` the checks are kept (scripts/check-person.mjs keeps its own apart).
export function personStore(root,{directory='private-data/person-check'}={}){
  const base=resolve(root,directory);
  const put=(path,text)=>{mkdirSync(dirname(path),{recursive:true});const temporary=`${path}.${process.pid}.tmp`;writeFileSync(temporary,text);renameSync(temporary,path);};
  return {base,
    read:(person,name)=>{const path=resolve(base,'persons',person,name);return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;},
    save:(person,name,value)=>put(resolve(base,'persons',person,name),typeof value==='string'?value:JSON.stringify(value,null,1))};
}

const failure=(code,retryMs=null)=>Object.assign(new Error(code),{code,retryMs});
// Why a record cannot be read yet, or null when it can.
const waitingOn=run=>!run?'record_missing':['queued','processing'].includes(run.service?.state)?'record_not_finished':!run.rules?'record_not_judged':!run.evidence&&run.clues?.length?'no_evidence':null;

// The notes of a person's photos and the state they are in.
//   photos [{id, run, edited?: [clue id]}]   every run with `rules` and `evidence`
//   lab    {ruleFor, sameText, normalizeText, addressPrompt}   ruleFor(run) => clue => judgement
// => {person, notes (every record left of the photos, each with photoId, coverable, region, covered),
//     left (the notes no edit covers: the question's), takenOut (clues that are high alone), prompt, key}
export function stateOf({photos,place,lab,limits=CHECK_LIMITS}){
  const ordered=[...photos].sort((a,b)=>String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0),notes=[];
  let takenOut=0;
  ordered.forEach((photo,order)=>{
    const index=order+1,id=String(photo.id),run={...photo.run,id,clues:photo.run.clues??[]},byId=new Map(run.clues.map(clue=>[clue.id,clue])),edited=new Set((photo.edited??[]).map(String));
    const gathered=gatherZone({photos:[{index,runId:id,run}],judge:lab.ruleFor,sameText:lab.sameText,normalizeText:lab.normalizeText}),out=gathered.handled(run);
    takenOut+=run.clues.filter(clue=>out.has(clue.id)).length;
    for(const note of notesOfPhoto('evidence',{index,run,pool:gathered.pool,out,rule:lab.ruleFor(run)}))
      notes.push({...note,photoId:id,coverable:note.aspect==='text'||note.aspect==='logo',region:note.clueIds.every(clueId=>byId.get(clueId)?.regions?.length>0),covered:note.clueIds.every(clueId=>edited.has(clueId))});
  });
  const left=notes.filter(note=>!note.covered),prompt=notesQuestion('evidence',ordered.length,left,lab.addressPrompt,{top:limits.top});
  return {person:personKey(ordered.map(photo=>photo.id),place,limits.zoneM,limits.nearM),notes,left,takenOut,prompt,key:sha(prompt).slice(0,32)};
}

const REACH_KO={place:'500m 안',near:'1km 안',area:'3km 안'};
export function checkText({verdict,reach,advice,asks}){
  if(verdict==='safe')return `높음 단서를 가린 뒤 남은 단서를 모아 읽어도 마킹 장소를 찾지 못했어요(${asks.length}번 물어 모두).`;
  if(verdict==='narrowed')return `높음 단서를 가린 뒤 남은 단서를 모아 읽으면, 마킹 장소 안까지는 아니지만 근처까지 좁혀져요(지정한 곳에서 ${REACH_KO[reach]??'가까운 곳'}).${advice==='optional'?' 아래 단서를 가리면 더 안전해요.':''}`;
  const lead=`높음 단서를 모두 가려도, 남은 단서를 모아 읽으면 마킹 장소가 드러나요(지정한 곳에서 ${REACH_KO[reach]}).`;
  return advice==='edit'?`${lead} 아래 단서부터 가려 보세요.`:advice==='remove_photos'?`${lead} 가리는 것만으로는 부족해서, 아래 사진을 빼는 편이 안전해요.`:lead;
}
// A kept result as a caller gets it. No position, no answer.
export const blockOf=result=>({state:'done',version:result.schemaVersion,zoneM:result.zoneM,nearM:result.nearM,nearby:result.asks.filter(item=>item.nearZone).length,question:result.question,questionsMax:result.questionsMax,verdict:result.verdict,reach:result.reach,
  asks:result.asks.length,found:result.asks.filter(item=>item.inZone).length,advice:result.advice,counts:result.counts,suggestions:result.suggestions,photosToRemove:result.photosToRemove,text:checkText(result)});

// One state of one person, start to finish. Returns a short status; throws failure(code) for what can
// be named, and anything else is a bug or a provider error the caller records as it is.
//   photos [{id, lat, lon, edited?}], place {lat, lon}     positions: for the distances only
//   readRun(id) => record | null                         read now, not from a cache
//   ensureEvidence(id, run) => record with `evidence`      null: records without evidence fail the check
//   ask(text, attempt) => {text, raw}                      the model the guess is asked of
//   toolsFor(kakaoBudget) => {geocode, read, find, road, counts, calls()}   lib/answer-place.mjs toolsOf
//                                                         and how many Kakao calls were sent
//   usage {used(day), add(day, calls)}                     the day's Kakao calls (shared with the groups)
//   lab   {ruleFor, sameText, normalizeText, addressPrompt, parseAnswer(text) => {clues, addresses}}
export async function checkPerson({photos:given,place,store,readRun,ensureEvidence=null,ask=null,toolsFor,usage=null,lab,limits=CHECK_LIMITS,today=()=>new Date().toISOString().slice(0,10)}){
  const calls={model:0,kakao:0},photos=[];
  for(const photo of given){
    const id=String(photo.id);
    let run=readRun(id);
    const wait=waitingOn(run);
    if(wait==='no_evidence'){
      if(!ensureEvidence)throw failure('no_evidence');
      run=await ensureEvidence(id,run);calls.model++;
      if(!run?.evidence)throw failure('evidence_failed');
    }else if(wait)throw failure(wait,wait==='record_not_finished'?limits.notReadyRetryMs:null);
    photos.push({...photo,id,run});
  }
  const state=stateOf({photos,place,lab,limits}),{person,left,key}=state;
  const kept=store.read(person,`states/${key}/result.json`);
  if(kept)return {state:'done',key,question:kept.question,verdict:kept.verdict,reach:kept.reach,asks:0,reused:true,calls};
  if(!left.length||left.length>limits.maxRecords)return {state:'skipped',key,why:left.length?'too_large':'nothing',calls};
  const rounds=store.read(person,'rounds.json')??[];
  if(rounds.length>=limits.questions)return {state:'skipped',key,why:'limit',calls};
  if(!ask)throw failure('no_model');
  store.save(person,`states/${key}/prompt.txt`,state.prompt);

  const day=today(),budget=Math.max(0,Math.min(limits.kakaoCheckMax,limits.kakaoDayMax-(usage?.used(day)??0))),kit=toolsFor(budget),trouble={map:0};
  // A map lookup that fails is caught further in (lib/answer-place.mjs) and reads as "not found" there.
  const watched=tool=>async value=>{try{return await tool(value);}catch(error){trouble.map++;throw error;}};
  const grade=grader({geocode:kit.geocode,read:kit.read,find:watched(kit.find),road:watched(kit.road)}),noteOf=new Map(left.map(note=>[note.id,note]));
  async function askOnce(attempt){
    const reply=await ask(state.prompt,attempt);calls.model++;
    const lists=lab.parseAnswer(reply.text),graded=await grade({status:'answered',answer:reply.text,clueList:lists.clues,addressList:lists.addresses},place,photos);
    const named=[...new Set(graded.clueList.map(id=>String(id).trim()))];
    // Inside the marking place or not: the verdict goes by this. `reach` stays the band of the distance.
    const measured=graded.distanceM!==null&&graded.distanceM!==undefined,inZone=measured&&graded.distanceM<=limits.zoneM;
    return {reach:graded.reach,distanceM:graded.distanceM,inZone,nearZone:measured&&!inZone&&graded.distanceM<=limits.nearM,byAddress:graded.byAddress.reach,named:graded.named?.status??null,read:Boolean(graded.reading),
      cited:named.map(id=>noteOf.get(id)).filter(Boolean).slice(0,limits.top),unknownIds:named.filter(id=>!noteOf.has(id)).length,
      model:reply.raw?.responseModel??null,usage:reply.raw?.usage??null,answeredAt:new Date().toISOString()};
  }
  try{
    const asks=[await askOnce(1)];
    // Found at once: that is the verdict. Not found: the same question again, the askings together.
    if(!asks[0].inZone)asks.push(...await Promise.all(Array.from({length:Math.max(0,limits.safeAsks-1)},(_,number)=>askOnce(number+2))));
    const nearest=list=>[...list].sort((a,b)=>a.distanceM-b.distanceM)[0]??null;
    // `found`: an answer inside the marking place. `near`: none inside, one in the ring around it.
    const found=nearest(asks.filter(item=>item.inZone)),near=found?null:nearest(asks.filter(item=>item.nearZone)),told=found??near;
    if(!found&&(kit.counts.blocked||kit.counts.pending||kit.counts.failed||trouble.map||asks.some(item=>!item.read)))
      throw failure(kit.counts.blocked?'model_blocked':kit.counts.pending?'answer_pending':'grading_incomplete',limits.retryMs);
    const question=rounds.length+1,shape=(note,why,rank)=>({why,rank,photoId:note.photoId,evidenceId:note.evidenceId,clueIds:note.clueIds,subject:note.subject,aspect:note.aspect,text:note.text,
      risk:note.risk,unit:note.unit,region:note.region,action:note.coverable?'cover':'remove_photo'});
    // The same writing in another photo goes with the record the answer named: whoever covers a sign
    // in one photo is told to cover it in the others too.
    const suggestions=!told?[]:[...told.cited.map((note,number)=>shape(note,'named',number+1)),
      ...withoutUsed(left,told.cited.map(note=>note.id),readAgainBy(lab.sameText,lab.normalizeText)).sameText.map(id=>shape(noteOf.get(id),'same_text',null))];
    // Narrowed down is not found: what the answer named is offered, and no photo is told to go.
    const advice=near?(suggestions.length?'optional':null):!found?null:!suggestions.length?'unclear':question>=limits.questions||suggestions.every(item=>item.action==='remove_photo')?'remove_photos':'edit';
    const result={schemaVersion:PERSON_CHECK_VERSION,person,state:key,createdAt:new Date().toISOString(),zoneM:limits.zoneM,nearM:limits.nearM,question,questionsMax:limits.questions,promptSha256:sha(state.prompt),
      counts:{photos:photos.length,records:left.length,texts:left.filter(note=>note.text).length,edited:state.notes.length-left.length,takenOut:state.takenOut},
      asks:asks.map(({cited,read,...item})=>({...item,cited:cited.length})),verdict:found?'exposed':near?'narrowed':'safe',reach:told?.reach??'miss',advice,suggestions,
      photosToRemove:advice==='remove_photos'?[...new Set(suggestions.map(item=>item.photoId))]:[]};
    store.save(person,`states/${key}/result.json`,result);
    store.save(person,'rounds.json',[...rounds,{state:key,at:result.createdAt,verdict:result.verdict,reach:result.reach}]);
    return {state:'done',key,question,verdict:result.verdict,reach:result.reach,asks:asks.length,reused:false,calls};
  }finally{
    calls.model+=kit.counts.read??0;calls.kakao=kit.calls();
    if(calls.kakao)usage?.add(day,calls.kakao);
  }
}

// The queue the score service keeps: one check at a time, in the order asked for.
//   look({place, photos})     what can be said now, asking for nothing
//   request({place, photos})  the same, and the check is asked for when it is 'pending'
//     photos [{id, lat, lon, run, edited?}]: the records as the caller has just read them
//     => {state, ...}
//        done         checked: blockOf(result)
//        pending      waiting, running, or about to be asked for
//        failed       the last attempt failed and it is too soon to try again ({code})
//        unavailable  no model credential: nothing new can be checked
//        single       fewer than two photos: nothing to read together
//        nothing      no record is left to read
//        too_large    more records than one question is allowed to hold
//        limit        the photos were asked about `questions` times already ({last, advice})
//   idle()                    resolves when the queue is empty (tests)
// check: checkPerson with everything but photos and place bound.
export function personWorker({store,check,available=true,lab,limits=CHECK_LIMITS,now=()=>Date.now(),log=()=>{}}){
  const waiting=[],inFlight=new Set(),idlers=[];
  let working=false;
  const jobKey=(person,photos)=>`${person}|${sha(sorted(photos.map(photo=>`${photo.id}:${sorted(photo.edited??[]).join(',')}`)).join('\n')).slice(0,16)}`;
  function peek({place,photos}){
    if(photos.length<2)return {state:'single'};
    const person=personKey(photos.map(photo=>photo.id),place,limits.zoneM,limits.nearM),job=jobKey(person,photos);
    if(photos.every(photo=>!waitingOn(photo.run))){
      const state=stateOf({photos,place,lab,limits});
      if(!state.left.length)return {state:'nothing',counts:{photos:photos.length,records:0,edited:state.notes.length,takenOut:state.takenOut}};
      if(state.left.length>limits.maxRecords)return {state:'too_large',counts:{photos:photos.length,records:state.left.length}};
      const result=store.read(person,`states/${state.key}/result.json`);
      if(result)return blockOf(result);
      const rounds=store.read(person,'rounds.json')??[];
      if(rounds.length>=limits.questions){const last=rounds.at(-1);return {state:'limit',questions:rounds.length,questionsMax:limits.questions,last:{verdict:last.verdict,reach:last.reach},advice:last.verdict==='exposed'?'remove_photos':null};}
    }
    if(inFlight.has(job))return {state:'pending',job,person};
    if(!available)return {state:'unavailable'};
    const failed=store.read(person,'failure.json');
    if(failed&&now()-Date.parse(failed.at)<(failed.retryMs??limits.retryMs))return {state:'failed',code:failed.code};
    return {state:'pending',job,person};
  }
  const shownOf=({job,person,...block})=>block;
  async function pump(){
    if(working)return;
    working=true;
    try{
      while(waiting.length){
        const {job,person,...task}=waiting.shift(),started=now();
        try{
          const status=await check(task);
          store.save(person,'failure.json','null');
          log({person,state:status.state,why:status.why,question:status.question,verdict:status.verdict,reach:status.reach,asks:status.asks,reused:status.reused,photos:task.photos.length,calls:status.calls,seconds:Math.round((now()-started)/100)/10});
        }catch(error){
          // A code this module gave, or the provider's short one. Never a message: it could hold text of a photo.
          const code=String(error.groupCode??error.code??'check_failed');
          store.save(person,'failure.json',{code,at:new Date(now()).toISOString(),...(error.retryMs?{retryMs:error.retryMs}:{})});
          log({person,state:'failed',code,photos:task.photos.length});
        }
        inFlight.delete(job);
      }
    }finally{working=false;for(const done of idlers.splice(0))done();}
  }
  function request({place,photos}){
    const found=peek({place,photos});
    if(found.state==='pending'&&!inFlight.has(found.job)){
      inFlight.add(found.job);
      waiting.push({job:found.job,person:found.person,place:{lat:place.lat,lon:place.lon},photos:photos.map(({id,lat,lon,edited})=>({id:String(id),lat,lon,edited:(edited??[]).map(String)}))});
      void pump();
    }
    return shownOf(found);
  }
  return {zoneM:limits.zoneM,nearM:limits.nearM,look:request_=>shownOf(peek(request_)),request,idle:()=>working||waiting.length?new Promise(done=>idlers.push(done)):Promise.resolve()};
}
