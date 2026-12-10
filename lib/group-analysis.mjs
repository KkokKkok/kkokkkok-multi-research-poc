// Cumulative analysis of a group of photos the service has not analysed before: what
// scripts/analyze-zone.mjs and scripts/verify-zone.mjs do for a research zone, as a background job of
// the cumulative score service (server.mjs), for the photos a caller of POST /api/cumulative names.
//   1. evidence     every photo's single analysis needs its `rules` and `evidence` steps. A record
//                   without evidence is given it first (ensureEvidence: one text call per photo).
//   2. judgement    the evidence left once the high clues are out (gatherZone) goes to a model as text,
//                   once per group, and the answer through the fixed checks (checkAnswer).
//   3. map check    each combination the judgement gave is counted on Kakao Local, within a call budget.
// Differences from the research scripts, all decided for the app path:
//   - no photo is shown to a model: evidence without text that would need two photos compared stays
//     apart, marked `unchecked` (the research results were made the same way where the comparison was
//     left unanswered), and no writing is read again from the photos (scripts/read-zone.mjs);
//   - a clue's unit is the rule sheet's own (ruleOf): no evaluation record raises it;
//   - only the combinations are counted on the map, not every photo's own pattern;
//   - Kakao is asked at most `kakaoGroupMax` times for a group and `kakaoDayMax` times a day. A
//     combination the budget did not reach keeps the model's unit ('budget'), which the score holds
//     back as it does any unverified combination (capOther).
// What is kept, under private-data/group-analysis:
//   groups/<key>/status.json      {state:'done'|'failed', ...}; no file while a job waits or runs
//   groups/<key>/prompt.txt       the judgement prompt
//   groups/<key>/result.json      evidence, combinations, rejected combinations
//   groups/<key>/map-spec.json    the search conditions (the model's answers)
//   groups/<key>/map-check.json   per combination: verdict, count, unit after; no place, no position
//   answers/<prompt sha>.json     a judgement by the prompt it answers: the same prompt is asked once,
//                                 whichever photos it came from
//   kakao-usage.json              {day, calls}
// <key> is the hash of the photos' record ids, so a group is asked about again only when its photos
// change. The photos' positions are used in step 3 only (which candidate is the real place) and are
// never written or sent.
import { readFileSync,writeFileSync,mkdirSync,existsSync,renameSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { gatherZone,judged,zonePrompt,checkAnswer } from './zone-analysis.mjs';
import { askedOf,specPromptOf,featuresOf,patternCounter,describe,membersOf } from './map-check.mjs';

export const GROUP_ANALYSIS_VERSION='group-analysis-v1';
export const LIMITS={kakaoGroupMax:300,kakaoDayMax:3000,specAsks:3,retryMs:10*60*1000,notReadyRetryMs:60*1000};
const sha=text=>createHash('sha256').update(text).digest('hex');
const sorted=ids=>[...ids].map(String).sort();
export const groupKey=ids=>sha(sorted(ids).join('\n')).slice(0,32);

export function groupStore(root){
  const base=resolve(root,'private-data/group-analysis'),directory=ids=>resolve(base,'groups',groupKey(ids));
  const read=path=>existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;
  const put=(path,text)=>{mkdirSync(dirname(path),{recursive:true});const temporary=`${path}.${process.pid}.tmp`;writeFileSync(temporary,text);renameSync(temporary,path);};
  const usagePath=resolve(base,'kakao-usage.json');
  return {
    base,
    read:(ids,name)=>read(resolve(directory(ids),name)),
    save:(ids,name,value)=>put(resolve(directory(ids),name),typeof value==='string'?value:JSON.stringify(value,null,1)),
    answer:promptSha=>read(resolve(base,'answers',`${promptSha}.json`)),
    saveAnswer:(promptSha,value)=>put(resolve(base,'answers',`${promptSha}.json`),JSON.stringify(value,null,1)),
    kakaoUsed:day=>{const usage=read(usagePath);return usage?.day===day?usage.calls:0;},
    addKakao(day,calls){put(usagePath,JSON.stringify({day,calls:this.kakaoUsed(day)+calls}));},
  };
}

const failure=(code,retryMs=null)=>Object.assign(new Error(code),{groupCode:code,retryMs});
const jsonOf=text=>{const clean=String(text).replace(/^﻿/,'');return JSON.parse(clean.slice(clean.indexOf('{'),clean.lastIndexOf('}')+1));};

// One group, start to finish. Returns what status.json then holds. Throws failure(code) for what can be
// named; anything else is a bug or a provider error and is recorded by the caller as it is.
//   ids, centre:{lat,lon}
//   readRun(id) => record | null                       read now, not from a cache
//   ensureEvidence(id,run) => record with `evidence`    null: records without evidence fail the group
//   ask(text) => {text, raw}                            the model; null when there is no credential
//   kakaoFor(budget) => lib/kakao.mjs api               null when there is no key
//   lab: {ruleOf,sameText,normalizeText}
export async function analyseGroup({ids:given,centre,store,readRun,ensureEvidence=null,ask=null,kakaoFor=null,lab,limits=LIMITS,today=()=>new Date().toISOString().slice(0,10)}){
  const ids=sorted(given),calls={model:0,kakao:0},photos=[];
  for(const [order,id] of ids.entries()){
    let run=readRun(id);
    if(!run)throw failure('record_missing');
    if(['queued','processing'].includes(run.service?.state))throw failure('record_not_finished',limits.notReadyRetryMs);
    if(!run.rules)throw failure('record_not_judged');
    if(!run.evidence&&run.clues?.length){
      if(!ensureEvidence)throw failure('no_evidence');
      run=await ensureEvidence(id,run);calls.model++;
      if(!run?.evidence)throw failure('evidence_failed');
    }
    photos.push({index:order+1,runId:id,run:{...run,id}});
  }
  const gathered=gatherZone({photos,judge:()=>lab.ruleOf,sameText:lab.sameText,normalizeText:lab.normalizeText}),{unique}=gathered;
  const shown=judged(unique),prompt=zonePrompt(unique),promptSha256=sha(prompt);
  store.save(ids,'prompt.txt',prompt);
  // A combination needs members no single photo shows together. Fewer than two pieces, or one photo
  // that shows every piece: there is nothing to ask.
  const askable=shown.length>=2&&!photos.some(photo=>shown.every(item=>item.photos.includes(photo.index)));
  let answer={text:'{"combinations":[]}',model:null,usage:null,answeredAt:null},reused=false,combinations=[],rejected=[];
  if(askable){
    const kept=store.answer(promptSha256);
    if(kept){answer=kept;reused=true;}
    else{
      if(!ask)throw failure('no_model');
      const reply=await ask(prompt);calls.model++;
      answer={text:reply.text,model:reply.raw?.responseModel??null,usage:reply.raw?.usage??null,answeredAt:new Date().toISOString()};
    }
    try{({combinations,rejected}=checkAnswer(answer.text,unique));}catch{throw failure('answer_malformed');}
    if(!reused)store.saveAnswer(promptSha256,answer);
  }
  const handledTexts=[...new Set(photos.flatMap(photo=>{const out=gathered.handled(photo.run);return photo.run.clues.filter(clue=>out.has(clue.id)).flatMap(clue=>clue.textTargets||[]);}))];
  const result={schemaVersion:GROUP_ANALYSIS_VERSION,key:groupKey(ids),ids,createdAt:new Date().toISOString(),promptSha256,
    model:{asked:askable,reused,model:answer.model,usage:answer.usage},
    counts:{photos:photos.length,pool:gathered.pool.length,unique:unique.length,shownToModel:shown.length,unchecked:gathered.open.length+gathered.needs.length},handledTexts,
    evidence:unique.map(item=>({id:item.id,key:item.key,isText:item.isText,texts:item.texts,unit:item.unit,class:item.class,photos:item.photos,uncertain:item.uncertain,unchecked:item.unchecked,
      members:item.members.map(member=>({runId:member.runId,photo:member.index,evidenceId:member.evidence.id,clueIds:member.clues.map(clue=>clue.id),details:member.clues.map(clue=>clue.detail)}))})),
    combinations,rejected};
  store.save(ids,'result.json',result);

  // The map is asked when there is a combination to count, and also without one when the photos
  // show something a map might list: every kind of place they show is then laid over each other
  // (the 'places' pattern, as scripts/verify-zone.mjs counts it for a research zone).
  let map='not_needed';
  if(combinations.length||new Set(askedOf(result.evidence).map(entry=>entry.evidenceId)).size>=2){
    const day=today(),budget=Math.min(limits.kakaoGroupMax,limits.kakaoDayMax-store.kakaoUsed(day)),api=budget>0&&kakaoFor?kakaoFor(budget):null;
    if(!kakaoFor)map='no_key';
    else if(!api)map='budget';
    else if(!ask)map='no_model';
    else{
      // The search conditions: asked `specAsks` times, a condition is used when most answers agree.
      const asked=askedOf(result.evidence),specPrompt=specPromptOf(asked,handledTexts),specSha=sha(specPrompt);
      let spec=store.read(ids,'map-spec.json');
      if(spec?.promptSha256!==specSha||!Array.isArray(spec.answers))spec={promptSha256:specSha,answers:[]};
      // The askings do not depend on each other, so they go out together (each took about 36 s on a
      // six-photo group, 2026-12-07).
      const replies=await Promise.all(Array.from({length:Math.max(0,limits.specAsks-spec.answers.length)},()=>ask(specPrompt)));
      calls.model+=replies.length;
      for(const reply of replies){
        let clues;
        try{clues=jsonOf(reply.text).clues;}catch{clues=null;}
        if(!Array.isArray(clues))throw failure('spec_malformed');
        spec.answers.push({answeredAt:new Date().toISOString(),model:reply.raw?.responseModel??null,usage:reply.raw?.usage??null,clues});
      }
      if(replies.length)store.save(ids,'map-spec.json',spec);
      const features=featuresOf(asked,spec.answers),pattern=patternCounter({api,centre}),checked=[];
      for(const combo of combinations){
        const members=membersOf(features,combo.evidenceIds);
        let counted;
        try{counted=await pattern(members);}
        catch(error){
          if(error.code==='kakao_budget')counted={verdict:'budget',note:'지도 호출 상한에 닿아 세지 못했습니다.'};
          else if(error.code==='kakao_failed')counted={verdict:'unverifiable',note:'지도 서비스가 답하지 않아 세지 못했습니다.'};
          else throw error;
        }
        checked.push(keptOf(describe({id:combo.id,kind:'combination',type:combo.type,evidenceIds:combo.evidenceIds},members,combo.unit,counted)));
      }
      // Every kind of place the photos show, laid over each other: counted when they show two kinds
      // or more (one kind alone is what a single clue already says). It sets no unit: it is what a
      // reader of all the photos could look up, shown beside the combinations.
      // Kinds by what a reader would call them: "학교" and "초·중학교" are one sort of place, two chains are two.
      const everything=features.filter(item=>item.role!=='none'),kinds=new Set(everything.filter(item=>item.role==='place').map(item=>item.brand??item.categoryGroup??item.keyword));
      if(kinds.size>=2){
        let counted;
        try{counted=await pattern(everything);}
        catch(error){
          if(error.code==='kakao_budget')counted={verdict:'budget',note:'지도 호출 상한에 닿아 세지 못했습니다.'};
          else if(error.code==='kakao_failed')counted={verdict:'unverifiable',note:'지도 서비스가 답하지 않아 세지 못했습니다.'};
          else throw error;
        }
        checked.push(keptOf(describe({id:'group-places',kind:'places',type:'places',evidenceIds:[...new Set(everything.map(item=>item.evidenceId))]},everything,'city',counted)));
      }
      // Kept: the count and what it was a count of (the kinds searched, by label and map category).
      // Not kept: the candidates (one of them is the place).
      function keptOf(full){
        return {id:full.id,kind:full.kind,type:full.type,evidenceIds:full.evidenceIds,
          features:(full.features??[]).map(feature=>({evidenceId:feature.evidenceId,evidenceIds:feature.evidenceIds??[feature.evidenceId],role:feature.role,label:feature.label??null,brand:feature.brand??null,
            categoryGroup:feature.categoryGroup??null,categoryIncludes:feature.categoryIncludes??[],keyword:feature.keyword??null,photos:feature.photos??[]})),
          standInOnly:full.standInOnly??false,verdict:full.verdict,count:full.count,spreadM:full.spreadM??null,unitBefore:full.unitBefore,unitAfter:full.unitAfter,
          area:full.area??null,upperBound:full.upperBound??null,exact:full.exact??null,decided:full.decided??null,used:full.used??[],absent:full.absent??[],common:full.common??[],
          steps:(full.steps??[]).map(step=>({evidenceId:step.evidenceId??null,label:step.label,count:step.count,skipped:step.skipped})),note:full.note??null};
      }
      calls.kakao=api.calls;store.addKakao(day,api.calls);
      const exhausted=checked.some(item=>item.verdict==='budget');
      store.save(ids,'map-check.json',{schemaVersion:'group-map-check-v1',createdAt:new Date().toISOString(),source:'Kakao Local API',kakaoCalls:api.calls,kakaoBudget:budget,exhausted,asks:spec.answers.length,combinations:checked});
      map=exhausted?'budget':'checked';
    }
  }
  return {state:'done',finishedAt:new Date().toISOString(),promptSha256,combinations:combinations.length,map,calls};
}

// The queue the score service keeps: one group at a time, in the order asked for.
//   lookup(ids)            what the score can use now: {state, analysis?, check?, code?}
//                            done         analysed (analysis, check)
//                            pending      waiting, running, or about to be asked for
//                            failed       the last attempt failed and it is too soon to try again
//                            unavailable  no model credential: nothing new can be analysed
//   request({ids,centre})  asks for the analysis if lookup says pending; returns the state
//   idle()                 resolves when the queue is empty (tests)
// analyse: analyseGroup with everything but ids and centre bound.
export function groupWorker({store,analyse,available=true,limits=LIMITS,now=()=>Date.now(),log=()=>{}}){
  const waiting=[],inFlight=new Set(),idlers=[];
  let working=false;
  function lookup(ids){
    const status=store.read(ids,'status.json');
    if(status?.state==='done'){const analysis=store.read(ids,'result.json');if(analysis)return {state:'done',analysis,check:store.read(ids,'map-check.json'),map:status.map??null};}
    if(inFlight.has(groupKey(ids)))return {state:'pending'};
    if(!available)return {state:'unavailable'};
    if(status?.state==='failed'&&now()-Date.parse(status.at)<(status.retryMs??limits.retryMs))return {state:'failed',code:status.code};
    return {state:'pending'};
  }
  async function pump(){
    if(working)return;
    working=true;
    try{
      while(waiting.length){
        const job=waiting.shift(),key=groupKey(job.ids),started=now();
        try{
          const status=await analyse(job);
          store.save(job.ids,'status.json',status);
          log({group:key,state:'done',photos:job.ids.length,combinations:status.combinations,map:status.map,calls:status.calls,seconds:Math.round((now()-started)/100)/10});
        }catch(error){
          // A code this module gave, or the provider's short one. Never a message: it could hold text of a clue.
          const code=error.groupCode??error.code??'analysis_failed';
          store.save(job.ids,'status.json',{state:'failed',code:String(code),at:new Date(now()).toISOString(),...(error.retryMs?{retryMs:error.retryMs}:{})});
          log({group:key,state:'failed',code:String(code),photos:job.ids.length});
        }
        inFlight.delete(key);
      }
    }finally{working=false;for(const done of idlers.splice(0))done();}
  }
  function request({ids,centre}){
    const {state}=lookup(ids),key=groupKey(ids);
    if(state==='pending'&&!inFlight.has(key)){inFlight.add(key);waiting.push({ids:sorted(ids),centre});void pump();}
    return state;
  }
  return {lookup,request,idle:()=>working||waiting.length?new Promise(done=>idlers.push(done)):Promise.resolve()};
}
