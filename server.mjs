// Local viewer for the GPS zones. Serves this machine only (127.0.0.1): the data has the photos'
// coordinates and the photos themselves.
//   node server.mjs            http://localhost:3020
//   PORT=3021 node server.mjs   or   node server.mjs --port 3021
import { createServer } from 'node:http';
import { readFileSync,existsSync,readdirSync } from 'node:fs';
import { resolve,dirname,extname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { cumulativeApi } from './lib/cumulative.mjs';
import { groupStore,groupWorker,analyseGroup,LIMITS } from './lib/group-analysis.mjs';
import { personStore,personWorker,checkPerson,CHECK_LIMITS } from './lib/person-check.mjs';
import { toolsOf } from './lib/answer-place.mjs';
import { kakao } from './lib/kakao.mjs';
import { readRequest,estimateFranchises,ESTIMATE_LIMITS } from './lib/franchise-estimate.mjs';
import { spotStore,pythonMatcher,sameSpotCheck,applySpotBonus,SPOT_LIMITS } from './lib/same-spot.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
const portArg=process.argv.indexOf('--port');
const port=Number(portArg>0?process.argv[portArg+1]:process.env.PORT||3020);
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
const send=(response,status,type,body)=>{response.writeHead(status,{'content-type':type,'cache-control':'no-store'});response.end(body);};

// The cumulative score as a call (lib/cumulative.mjs): POST /api/cumulative {place:{lat,lon},photos:[{id,lat,lon,day,edited?}]}.
// The answer also has `sameSpot` (lib/same-spot.mjs, below).
// Records are looked up in the analysis server's data (KKOK_SERVICE_RUNS) and then in the lab's.
process.env.KKOK_LEGACY_ROOT||='C:/KKokKKok/KkokKkok-PoC';
const fromLab=name=>import(pathToFileURL(resolve(lab,'lib',name)).href);
const serviceRuns=resolve(process.env.KKOK_SERVICE_RUNS||'C:/KKokKKok/kkokkkok-local/analysis-research/paper/runs');
const runDirs=[serviceRuns,resolve(lab,'private-data/paper/runs')],rules=await fromLab('paper-rules.mjs'),{normalizeText,sameText}=await fromLab('paper-evidence.mjs');

// Groups of photos nobody analysed yet are analysed in the background (lib/group-analysis.mjs): the
// call that names such a group gets its score at once without the combinations across its photos,
// and a later call gets them. Needs the lab's Claude credential (ANTHROPIC_API_KEY in its .env, which
// the lab's modules load); the map check also needs KAKAO_REST_API_KEY. KKOK_GROUP_ANALYSIS=off
// turns the whole thing off: groups then keep what is already analysed and nothing new is asked.
//   KKOK_KAKAO_GROUP_MAX   Kakao calls for one group, default 300
//   KKOK_KAKAO_DAY_MAX     Kakao calls a day, default 3000
//   KKOK_GROUP_SPEC_ASKS   how often the search conditions are asked for, default 3
const numberOf=(name,fallback)=>{const value=Number(process.env[name]);return Number.isInteger(value)&&value>=0?value:fallback;};
const limits={...LIMITS,kakaoGroupMax:numberOf('KKOK_KAKAO_GROUP_MAX',LIMITS.kakaoGroupMax),kakaoDayMax:numberOf('KKOK_KAKAO_DAY_MAX',LIMITS.kakaoDayMax),specAsks:numberOf('KKOK_GROUP_SPEC_ASKS',LIMITS.specAsks)||LIMITS.specAsks};
const provider=(await fromLab('paper-claude.mjs')).researchProvider(process.env);
const providerReady=provider.name==='claude'&&provider.configured(),modelReady=process.env.KKOK_GROUP_ANALYSIS!=='off'&&providerReady;
const askWith=stageName=>{const stage=provider.stage(stageName);return text=>provider.llm({model:stage.model,reasoningEffort:stage.reasoningEffort,text});};
const readRun=id=>{const file=runDirs.map(directory=>resolve(directory,`${id}.json`)).find(existsSync);return file?JSON.parse(readFileSync(file,'utf8')):null;};
// The evidence step for a record of the analysis server that lacks it (records made before the
// server ran the step itself, or whose step failed). Research records are not written from here.
// A record that finished a moment ago is left alone for now: the analysis server may still be at it.
const EVIDENCE_GRACE_MS=3*60*1000,serviceData=resolve(serviceRuns,'../..');
async function ensureEvidence(id){
  if(!existsSync(resolve(serviceRuns,`${id}.json`))||resolve(serviceData,'paper/runs')!==serviceRuns)return null;
  const {PaperStore}=await fromLab('paper-store.mjs'),{normalizeRunEvidence}=await fromLab('paper-runner.mjs');
  const store=new PaperStore(serviceData),run=store.getRun(id),finished=Date.parse(run?.service?.finishedAt??'');
  if(!run)return null;
  if(Number.isFinite(finished)&&Date.now()-finished<EVIDENCE_GRACE_MS)throw Object.assign(new Error('record_not_finished'),{groupCode:'record_not_finished',retryMs:LIMITS.notReadyRetryMs});
  const stage=provider.stage('evidence');
  return normalizeRunEvidence({store,run,stage,llm:provider.llm});
}
const groups=groupStore(root),hasKakao=Boolean(process.env.KAKAO_REST_API_KEY);
// Short codes and counts only: no clue text, no position.
const groupAnalysis=groupWorker({store:groups,available:modelReady,limits,log:entry=>console.log(JSON.stringify({at:new Date().toISOString(),...entry})),
  analyse:job=>analyseGroup({...job,store:groups,readRun,ensureEvidence,ask:askWith('rules'),kakaoFor:hasKakao?budget=>kakao(process.env,{budget}):null,lab:{ruleOf:rules.ruleOf,sameText,normalizeText},limits})});
// Whether what is left of a person's photos still gives the place away when read together
// (lib/person-check.mjs): asked in the background as well, one text question for all the photos near
// the place, and the answer placed with the lab's geocoder (NAVER_MAPS_CLIENT_ID and _SECRET) and
// Kakao Local. The model gets the records as text: no photo and no position. What goes to the
// geocoder and the map is the answer's own address and name. Experimental and off unless
// KKOK_PERSON_CHECK=on (2026-12-10: it was on by default before): the answer then says
// personCheck {state: 'off'} and no model is asked.
//   KKOK_PERSON_ZONE_M      the radius of a marking place in metres, default 1000: the photos inside it are
//                           read together, and an answer inside it has found the place
//   KKOK_PERSON_NEAR_M      the ring around a marking place in metres, default 3000: an answer outside the
//                           marking place and inside the ring has narrowed it down ('narrowed'). Never
//                           less than the marking place's radius.
//   KKOK_PERSON_QUESTIONS   how often the photos of one person are asked about, default 3
//   KKOK_PERSON_SAFE_ASKS   how many answers must all miss before "not found" is believed, default 3
//   KKOK_PERSON_TOP         how many records the answer is asked to name, default 5
const {cotLocationPrompt}=await fromLab('paper-prompts.mjs'),{extractLists,parseStringList}=await fromLab('paper-pipeline.mjs'),{naverGeocode,isBlocking}=await fromLab('paper-score.mjs');
const checkLimits={...CHECK_LIMITS,kakaoDayMax:limits.kakaoDayMax,zoneM:numberOf('KKOK_PERSON_ZONE_M',0)||CHECK_LIMITS.zoneM,questions:numberOf('KKOK_PERSON_QUESTIONS',0)||CHECK_LIMITS.questions,safeAsks:numberOf('KKOK_PERSON_SAFE_ASKS',0)||CHECK_LIMITS.safeAsks,top:numberOf('KKOK_PERSON_TOP',0)||CHECK_LIMITS.top};
// The question is the lab's address-guess prompt (the paper's) after the records; the answer's two lists are read as the lab reads them.
const checkLab={ruleFor:rules.ruleFor,sameText,normalizeText,addressPrompt:cotLocationPrompt(1),
  parseAnswer:text=>{const lists=extractLists(text);return {clues:parseStringList(lists.clueListRaw)??[],addresses:parseStringList(lists.addressListRaw)??[]};}};
checkLimits.nearM=Math.max(checkLimits.zoneM,numberOf('KKOK_PERSON_NEAR_M',0)||CHECK_LIMITS.nearM);
const persons=personStore(root),checkOn=process.env.KKOK_PERSON_CHECK==='on',checkReady=providerReady&&checkOn;
const personCheck=personWorker({store:persons,available:checkReady,lab:checkLab,limits:checkLimits,log:entry=>console.log(JSON.stringify({at:new Date().toISOString(),check:'person',...entry})),
  check:task=>checkPerson({...task,store:persons,readRun,ensureEvidence,ask:askWith('locator'),lab:checkLab,limits:checkLimits,usage:{used:day=>groups.kakaoUsed(day),add:(day,calls)=>groups.addKakao(day,calls)},
    toolsFor:budget=>{let api=null;const kit=toolsOf({naverGeocode,isBlocking,api:()=>api??=kakao(process.env,{budget}),llm:askWith('rules')});return {...kit,calls:()=>api?.calls??0};}})});
const cumulative=cumulativeApi({root,runDirs,rules,normalizeText,groupAnalysis,personCheck:checkOn?personCheck:null});
// Same-spot check (lib/same-spot.mjs): the photos of a request that were taken within 50 m of each
// other are compared as images, and the answer says which show the same spot (`sameSpot`). No model
// is asked: a resident Python process matches keypoints (scripts/same-spot.py, ALIKED + LightGlue). The
// keypoints are the ones the analysis server keeps beside each photo (<data>/paper/features/<id>.bin);
// a photo without them gets them made, kept there for the analysis server's own records and under
// private-data/same-spot/features for the lab's. Worked out while the request waits, within a budget.
// Off unless a Python with torch and kornia is named:
//   KKOK_SAME_SPOT_PYTHON     the Python to run (default: FEATURES_PYTHON); unset, `sameSpot` is {state:'off'}
//   KKOK_SAME_SPOT=off        turns it off
//   KKOK_SAME_SPOT_BUDGET_MS  how long one request may spend on it, default 20000
//   KKOK_SAME_SPOT_WITHIN_M   how near two photos must be by GPS, default 50
const spotPython=process.env.KKOK_SAME_SPOT==='off'?null:(process.env.KKOK_SAME_SPOT_PYTHON||process.env.FEATURES_PYTHON||null);
const spotLimits={...SPOT_LIMITS,budgetMs:numberOf('KKOK_SAME_SPOT_BUDGET_MS',SPOT_LIMITS.budgetMs),withinM:numberOf('KKOK_SAME_SPOT_WITHIN_M',0)||SPOT_LIMITS.withinM};
const spotLog=entry=>console.log(JSON.stringify({at:new Date().toISOString(),...entry}));
const spotMatcher=spotPython?pythonMatcher({python:spotPython,script:resolve(root,'scripts/same-spot.py'),env:{...process.env,KKOK_LAB_ROOT:lab},log:spotLog}):null;
if(spotMatcher)process.on('exit',()=>spotMatcher.stop());
const spotPaths=id=>{
  const runs=runDirs.find(directory=>existsSync(resolve(directory,`${id}.json`)));
  if(!runs)return null;
  const paper=resolve(runs,'..'),image=resolve(paper,'images',`${id}.jpg`),beside=resolve(paper,'features',`${id}.bin`);
  if(!existsSync(image))return null;
  return {image,features:runs===serviceRuns||existsSync(beside)?beside:resolve(root,'private-data/same-spot/features',`${id}.bin`)};
};
const sameSpot=sameSpotCheck({matcher:spotMatcher,store:spotPython?spotStore(root):null,pathsOf:spotPaths,limits:spotLimits,log:spotLog});
const SAFE_ID=/^[\w-]{1,80}$/;
async function cumulativeWithSpots(body){
  const result=cumulative(body),gone=new Set(result.excluded.missing.map(String));
  const photos=body.photos.filter(photo=>Number.isFinite(photo?.lat)&&Number.isFinite(photo?.lon)&&SAFE_ID.test(String(photo.id))&&!gone.has(String(photo.id))).map(photo=>({id:String(photo.id),lat:photo.lat,lon:photo.lon}));
  // An addition: whatever goes wrong here, the score is answered.
  try{result.sameSpot=await sameSpot(photos,result.groups);}catch{result.sameSpot={state:'failed'};}
  return applySpotBonus(result);
}
// Franchise names counted on the map (lib/franchise-estimate.mjs): POST /api/franchise-estimate
// {area?, places:[{name?, franchises:[...]}], candidates?}. Unlike the cumulative score this asks
// Kakao while the request waits, so an answer can take a while. No photo, no model, no position.
//   KKOK_FRANCHISE_KAKAO_MAX   Kakao calls for one request, default 600; the day's limit is shared
//                              with the group analysis (KKOK_KAKAO_DAY_MAX)
const estimateLimits={...ESTIMATE_LIMITS,kakaoMax:numberOf('KKOK_FRANCHISE_KAKAO_MAX',ESTIMATE_LIMITS.kakaoMax)||ESTIMATE_LIMITS.kakaoMax};
const coded=(code,message)=>Object.assign(new Error(message),{code});
async function franchiseEstimate(body){
  const request=readRequest(body,estimateLimits);
  if(!hasKakao)throw coded('no_kakao_key','KAKAO_REST_API_KEY is not set');
  const day=new Date().toISOString().slice(0,10),budget=Math.min(estimateLimits.kakaoMax,limits.kakaoDayMax-groups.kakaoUsed(day));
  if(budget<=0)throw coded('kakao_budget','the day\'s Kakao calls are used up');
  const api=kakao(process.env,{budget});
  try{return await estimateFranchises({request,api,limits:estimateLimits});}
  finally{if(api.calls)groups.addKakao(day,api.calls);console.log(JSON.stringify({at:new Date().toISOString(),estimate:'franchise',places:request.places.length,kakao:api.calls}));}
}
const STATUS_OF={bad_request:400,area_not_found:404,kakao_budget:429,no_kakao_key:503,kakao_failed:502};
const bodyOf=request=>new Promise((done,fail)=>{let text='';request.on('data',chunk=>{text+=chunk;if(text.length>2e6)fail(Object.assign(new Error('too large'),{code:'bad_request'}));});request.on('end',()=>{try{done(JSON.parse(text));}catch{fail(Object.assign(new Error('not JSON'),{code:'bad_request'}));}});request.on('error',fail);});

createServer((request,response)=>{
  const path=new URL(request.url,'http://localhost').pathname;
  if(path==='/api/cumulative'){
    if(request.method!=='POST')return send(response,405,'application/json','{"error":"POST only"}');
    return void bodyOf(request).then(cumulativeWithSpots).then(result=>send(response,200,'application/json; charset=utf-8',JSON.stringify(result)))
      .catch(error=>send(response,error.code==='bad_request'?400:500,'application/json; charset=utf-8',JSON.stringify({error:error.message})));
  }
  if(path==='/api/franchise-estimate'){
    if(request.method!=='POST')return send(response,405,'application/json','{"error":"POST only"}');
    return void bodyOf(request).then(franchiseEstimate).then(result=>send(response,200,'application/json; charset=utf-8',JSON.stringify(result)))
      .catch(error=>send(response,STATUS_OF[error.code]??500,'application/json; charset=utf-8',JSON.stringify({error:error.code??'failed',message:STATUS_OF[error.code]?error.message:'failed'})));
  }
  if(path==='/api/zones'){
    const file=resolve(root,'private-data/zones.json');
    return existsSync(file)?send(response,200,'application/json; charset=utf-8',readFileSync(file)):send(response,404,'application/json','{"error":"run `npm run zones` first"}');
  }
  // The cumulative analysis of one zone (scripts/analyze-zone.mjs), or null when it was not run yet.
  const analysis=path.match(/^\/api\/analysis\/(G\d+)$/);
  if(analysis){
    const file=resolve(root,'private-data/zone-analysis',analysis[1],'result.json');
    return send(response,200,'application/json; charset=utf-8',existsSync(file)?readFileSync(file):'null');
  }
  // The map check of the zone's combinations (scripts/verify-zone.mjs), or null.
  const mapCheck=path.match(/^\/api\/map-check\/(G\d+)$/);
  if(mapCheck){
    const file=resolve(root,'private-data/zone-analysis',mapCheck[1],'map-check.json');
    return send(response,200,'application/json; charset=utf-8',existsSync(file)?readFileSync(file):'null');
  }
  // The exposure score of every person (scripts/score-exposure.mjs): [result], empty when not run yet.
  if(path==='/api/exposure'){
    const directory=resolve(root,'private-data/exposure');
    const results=existsSync(directory)?readdirSync(directory).filter(name=>name.endsWith('.json')).map(name=>JSON.parse(readFileSync(resolve(directory,name),'utf8'))):[];
    return send(response,200,'application/json; charset=utf-8',JSON.stringify(results));
  }
  const photo=path.match(/^\/photo\/([0-9a-f-]{36})$/);
  if(photo){
    const file=resolve(lab,'private-data/paper/images',`${photo[1]}.jpg`);
    return existsSync(file)?send(response,200,'image/jpeg',readFileSync(file)):send(response,404,'text/plain','not found');
  }
  const name=path==='/'?'index.html':path.slice(1);
  const file=resolve(root,'public',name);
  if(!/^[\w.-]+$/.test(name)||!existsSync(file))return send(response,404,'text/plain','not found');
  send(response,200,TYPES[extname(file)]||'application/octet-stream',readFileSync(file));
}).listen(port,'127.0.0.1',()=>console.log(`zone viewer: http://localhost:${port}  (group analysis: ${modelReady?`on, Kakao ${hasKakao?`at most ${limits.kakaoGroupMax} calls a group, ${limits.kakaoDayMax} a day`:'key missing: no map check'}`:'off: no new group is analysed'}; person check: ${checkReady?`on, ${checkLimits.questions} questions a person at most`:'off'}; same-spot check: ${spotPython?`on, ${spotLimits.withinM} m, ${spotLimits.budgetMs/1000} s a request`:'off'})`));
