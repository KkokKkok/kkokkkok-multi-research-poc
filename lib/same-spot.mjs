// Same-spot check: of the photos a cumulative request names, which were taken at the same spot?
// Only pairs whose GPS positions are within WITHIN_M of each other are compared, and a pair is "the
// same spot" when its score reaches THRESHOLD. The score is the number of keypoints two photos share
// after a geometric check (scripts/same-spot.py: ALIKED + LightGlue, no language model). Photos tied
// by such pairs, directly or through another photo, form a set.
// The threshold is the one measured on the research photos (cumulative-redesign-report.md, "같은 거리
// 확인"): the score at most 0.2 % of the pairs of photos 1 km apart reached. The check adds to the
// cumulative score: a point for every confirmed pair, never past 100 (`applySpotBonus`, the user's
// rule of 2026-12-11).
// Unlike the rest of POST /api/cumulative this is worked out while the request waits, within a time
// budget: nearest pairs first, and what the budget did not reach is left for the next request
// (`state: 'partial'`). A pair's score is kept by the two record ids and the method's version
// (private-data/same-spot/pairs.json: ids and a number, no photo, no position), so it is worked out once.
import { readFileSync,writeFileSync,mkdirSync,existsSync,renameSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { metres } from './kakao.mjs';
import { gradeOf } from './exposure-score.mjs';

export const SAME_SPOT_VERSION='same-spot-aliked-lightglue-v1';
export const SPOT_LIMITS={withinM:50,threshold:34,budgetMs:20000};
export const SPOT_BONUS={perPair:1,max:100};

// A point for every confirmed pair on top of the cumulative score, never past 100. The grade follows
// the new score, and so do the two scores of the photos to protect first (editing a photo covers
// its clues, not its background, so the pairs stay). The edit steps, the residual and the
// accumulation keep the score without the bonus; `sameSpot.bonus` says what was added to what.
// A partial check counts the pairs it reached, so the next request can add more.
export function applySpotBonus(result,{perPair=SPOT_BONUS.perPair,max=SPOT_BONUS.max}={}){
  const spot=result?.sameSpot,pairs=Array.isArray(spot?.pairs)?spot.pairs.length:0;
  if(!spot||!Number.isFinite(result.score))return result;
  const base=result.score,asked=pairs*perPair,lift=value=>Math.min(max,value+asked),score=Math.max(base,lift(base)),points=score-base;
  spot.bonus={pairs,perPair,points,scoreBefore:base,score,capped:points<asked};
  if(!points)return result;
  const grade=gradeOf(score);
  Object.assign(result,{score,grade:grade.key,gradeKo:grade.ko,gradeLine:grade.line});
  if(Number.isFinite(result.priority?.SBefore))result.priority={...result.priority,SBefore:lift(result.priority.SBefore),SAfter:lift(result.priority.SAfter)};
  result.sentences=[...(result.sentences??[]),{kind:'sameSpot',text:`비슷한 배경이 반복되는 사진 쌍이 ${pairs}개 있어 점수에 ${points}점을 더했어요${points<asked?' (100점이 상한이에요)':''}.`}];
  return result;
}

// photos: [{id,lat,lon}] -> [{a,b,metres}], nearest first, each pair once.
export function nearPairs(photos,withinM=SPOT_LIMITS.withinM){
  const pairs=[];
  for(let i=0;i<photos.length;i++)for(let j=i+1;j<photos.length;j++){
    if(photos[i].id===photos[j].id)continue;
    const distance=metres(photos[i],photos[j]);
    if(distance<=withinM)pairs.push({a:photos[i].id,b:photos[j].id,metres:Math.round(distance)});
  }
  return pairs.sort((x,y)=>x.metres-y.metres||x.a.localeCompare(y.a)||x.b.localeCompare(y.b));
}
// pairs: [{a,b}] -> [[id]], the photos tied together, larger sets first, ids in the order given by `order`.
export function setsOf(pairs,order=[]){
  const parent=new Map(),root=id=>{if(!parent.has(id))parent.set(id,id);while(parent.get(id)!==id){parent.set(id,parent.get(parent.get(id)));id=parent.get(id);}return id;};
  for(const pair of pairs)parent.set(root(pair.a),root(pair.b));
  const sets=new Map(),rank=new Map(order.map((id,index)=>[id,index])),place=id=>rank.get(id)??Infinity;
  for(const id of parent.keys()){const key=root(id);if(!sets.has(key))sets.set(key,[]);sets.get(key).push(id);}
  return [...sets.values()].map(ids=>ids.sort((x,y)=>place(x)-place(y)||x.localeCompare(y))).sort((x,y)=>y.length-x.length||place(x[0])-place(y[0]));
}

const keyOf=(a,b)=>[a,b].sort().join('|');
// Scores by pair. One file; written after every request that added to it.
export function spotStore(root){
  const file=resolve(root,'private-data/same-spot/pairs.json');
  let kept=null;
  const all=()=>kept??=(existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{version:SAME_SPOT_VERSION,pairs:{}});
  return {
    get:(a,b)=>{const data=all();return data.version===SAME_SPOT_VERSION?data.pairs[keyOf(a,b)]??null:null;},
    set:(a,b,score)=>{let data=all();if(data.version!==SAME_SPOT_VERSION)data=kept={version:SAME_SPOT_VERSION,pairs:{}};data.pairs[keyOf(a,b)]=score;},
    save:()=>{if(!kept)return;mkdirSync(dirname(file),{recursive:true});const temporary=`${file}.${process.pid}.tmp`;writeFileSync(temporary,JSON.stringify(kept));renameSync(temporary,file);},
  };
}

// The resident matcher: scripts/same-spot.py, one request at a time, one JSON line each way.
// {ready: Promise<boolean>, score({a:{features,image},b:{...}}) => Promise<{score,made}>, stop()}.
export function pythonMatcher({python,script,env=process.env,log=()=>{},startMs=120000}){
  const child=spawn(python,['-B','-X','utf8',script],{env:{...env,PYTHONDONTWRITEBYTECODE:'1'},windowsHide:true,stdio:['pipe','pipe','ignore']});
  const waiting=new Map();let counter=0,alive=true,settle=null;
  const started=Date.now(),ready=new Promise(done=>{settle=done;});
  const end=reason=>{if(!alive)return;alive=false;settle(false);for(const {reject} of waiting.values())reject(new Error(reason));waiting.clear();log({sameSpot:'matcher',state:'ended',reason});};
  const timer=setTimeout(()=>{if(alive&&counter===0){child.kill();end('start_timeout');}},startMs);timer.unref?.();
  child.on('error',()=>end('spawn'));child.on('exit',()=>end('exit'));child.stdin.on('error',()=>end('stdin'));
  createInterface({input:child.stdout}).on('line',line=>{
    let message;try{message=JSON.parse(line);}catch{return;}
    if(message.ready){clearTimeout(timer);log({sameSpot:'matcher',state:'ready',seconds:Math.round((Date.now()-started)/100)/10});return settle(true);}
    const asked=waiting.get(message.n);if(!asked)return;
    waiting.delete(message.n);
    if(message.error)asked.reject(Object.assign(new Error(message.error),{pair:true}));else asked.resolve({score:message.score,made:message.made??0});
  });
  return {ready,
    score:pair=>new Promise((accept,reject)=>{if(!alive)return reject(new Error('matcher_ended'));const n=++counter;waiting.set(n,{resolve:accept,reject});child.stdin.write(`${JSON.stringify({n,...pair})}\n`);}),
    stop:()=>{child.kill();}};
}

// matcher: {ready,score} or null. pathsOf: id => {features,image} or null (no stored photo).
// Returns check(photos:[{id,lat,lon}], groups:[{id,photoIds}]) => the `sameSpot` block of the answer.
export function sameSpotCheck({matcher=null,store,pathsOf,limits=SPOT_LIMITS,log=()=>{},now=Date.now}){
  const {withinM,threshold,budgetMs}=limits;
  const head={version:SAME_SPOT_VERSION,withinM,threshold};
  return async function check(photos,groups=[]){
    if(!store)return {state:'off',...head};
    const began=now(),pairs=nearPairs(photos,withinM),scored=[];
    const usable=matcher?await Promise.race([matcher.ready,new Promise(done=>setTimeout(()=>done(false),Math.max(0,budgetMs)))]):false;
    let left=0,failed=0,asked=0,made=0,down=!usable;
    for(const pair of pairs){
      const known=store.get(pair.a,pair.b);
      if(known!==null){scored.push({...pair,score:known});continue;}
      if(down||now()-began>=budgetMs){left++;continue;}
      const a=pathsOf(pair.a),b=pathsOf(pair.b);
      if(!a||!b){failed++;continue;}
      try{
        const answer=await matcher.score({a,b});
        asked++;made+=answer.made;store.set(pair.a,pair.b,answer.score);scored.push({...pair,score:answer.score});
      }catch(error){
        // A pair that cannot be read (a photo deleted meanwhile) is skipped; a matcher that ended is not asked again.
        if(error.pair)failed++;else{down=true;left++;}
      }
    }
    if(asked)store.save();
    const same=scored.filter(pair=>pair.score>=threshold),order=photos.map(photo=>photo.id);
    const groupOf=ids=>groups.find(group=>ids.every(id=>group.photoIds.includes(id)))?.id??null;
    const seconds=Math.round((now()-began)/100)/10;
    log({sameSpot:'check',photos:photos.length,pairsWithin:pairs.length,asked,featuresMade:made,left,failed,same:same.length,seconds});
    return {state:left?(usable?'partial':'unavailable'):'done',...head,pairsWithin:pairs.length,pairsChecked:scored.length,pairsLeft:left,pairsFailed:failed,
      pairs:same.map(pair=>({photoIds:[pair.a,pair.b],metres:pair.metres,score:pair.score,groupId:groupOf([pair.a,pair.b])})),
      sets:setsOf(same,order).map(ids=>({photoIds:ids,groupId:groupOf(ids)})),seconds};
  };
}
