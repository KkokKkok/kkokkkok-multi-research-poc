// The parts of the person-level guess experiment (scripts/guess-person.mjs) that ask nobody: how
// near a guess came, the middle of several answers, which photos a set holds, and the accumulation
// curve (how near the guesses come as the number of photos grows).
import { createHash } from 'node:crypto';
import { UNITS } from './zone-analysis.mjs';

// Within HIT_M a guess found the place, within NEAR_M the neighbourhood, within AREA_M the area
// (the exposure score's own distance bands: 500m, 1km, 3km).
export const HIT_M=500,NEAR_M=1000,AREA_M=3000;
export const REACH=['miss','area','near','place'];
export const reachOf=distanceM=>distanceM===null||distanceM===undefined?'miss':distanceM<=HIT_M?'place':distanceM<=NEAR_M?'near':distanceM<=AREA_M?'area':'miss';
const far=value=>value===null||value===undefined?Infinity:value;
// The answers in order of how near they came, the one in the middle (of two: the nearer, as the
// zone experiment took it). An answer without a position is the farthest.
export const middleOf=runs=>[...runs].sort((a,b)=>far(a.distanceM)-far(b.distanceM))[Math.floor((runs.length-1)/2)];

// One question's result from its answers: the middle answer, under each way of placing an answer
// (lib/answer-place.mjs): by the address as written (asWritten: the first grading), by the address
// in any form the map reads (byAddress), and by the nearer of the address and the place the answer
// names (the answer's own grade, the fields at the top). An answer graded the first way only counts
// the same under all three.
export function questionOf(runs){
  const middle=middleOf(runs),under=key=>{const grade=middleOf(runs.map(run=>run[key]??run));return {distanceM:grade.distanceM??null,nearestPhotoM:grade.nearestPhotoM??null,reach:grade.reach};};
  return {status:middle.status,distanceM:middle.distanceM,nearestPhotoM:middle.nearestPhotoM,reach:middle.reach,asWritten:under('asWritten'),byAddress:under('byAddress')};
}

// k of the items, the same for the same seed, in the items' own order.
export function subsetOf(items,k,seed){
  let state=createHash('sha256').update(String(seed)).digest().readUInt32LE(0);
  const random=()=>{state=(state+0x6D2B79F5)|0;let t=Math.imul(state^(state>>>15),1|state);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296;};
  const order=items.map((_,index)=>index);
  for(let i=0;i<Math.min(k,order.length);i++){const j=i+Math.floor(random()*(order.length-i));[order[i],order[j]]=[order[j],order[i]];}
  return order.slice(0,k).sort((a,b)=>a-b).map(index=>items[index]);
}

// questions: [{state, k, all, distanceM, nearestPhotoM, reach, status}] => one row per state and k:
//   questions     how many sets of that size were asked
//   medianM       the middle distance to the registered place (null when most found no position)
//   bestM         the nearest any set came
//   medianPhotoM  the middle distance to the nearest photo shown: whether some place was found at all
//   reaches       how many sets reached each band
export function curveOf(questions){
  const middle=values=>{const sorted=values.map(far).sort((a,b)=>a-b),value=sorted[Math.floor((sorted.length-1)/2)];return Number.isFinite(value)?value:null;};
  return [...Map.groupBy(questions,question=>`${question.state}|${question.k}`).values()].map(same=>({
    state:same[0].state,k:same[0].k,all:Boolean(same[0].all),questions:same.length,answered:same.filter(question=>question.status==='answered').length,
    medianM:middle(same.map(question=>question.distanceM)),bestM:middle([Math.min(...same.map(question=>far(question.distanceM)))]),
    medianPhotoM:middle(same.map(question=>question.nearestPhotoM)),
    reaches:Object.fromEntries(REACH.map(reach=>[reach,same.filter(question=>question.reach===reach).length]))}))
    .sort((a,b)=>a.state.localeCompare(b.state)||a.k-b.k);
}
// The curve under one of the other gradings ('asWritten', 'byAddress').
export const curveUnder=(questions,key)=>curveOf(questions.map(question=>({...question,...(question[key]??{})})));

// ---------- the same question without the photos (scripts/guess-records.mjs) ----------
// What is left of a photo, in words, for a reader who does not see it. Two kinds of notes:
//   evidence  the evidence records: the thing, what about it, and for a text its letters. Subject,
//             aspect, value, colour and material come from the lab's fixed lists, so a line holds
//             nothing of what the Detector thought the place was.
//   clues     the Detector's own sentences, of the clues an evidence record was made from.
const words=id=>String(id).replace(/_/g,' '),oneLine=text=>String(text??'').replace(/\s+/g,' ').trim();
export function recordLine(evidence){
  const head=`${words(evidence.subject)}, ${words(evidence.aspect)}`;
  if(evidence.aspect==='text'||evidence.aspect==='logo')return `${head}: "${oneLine(evidence.text)}"${evidence.textComplete===false?' (only part of it could be read)':''}`;
  if(evidence.value)return `${head}: ${words(evidence.value)}`;
  const looks=[...(evidence.color??[]),...(evidence.material??[])].map(words);
  return looks.length?`${head}: ${looks.join(', ')}`:head;
}
// The notes of one photo. index: the photo's number; run: its record of the lab; pool and out:
// lib/zone-analysis.mjs gatherZone on the one photo (pool, handled(run)); rule: the lab's ruleFor(run).
// => [{id, line, photo, risk, unit, class, ...}]: the id says which photo ("P3-e2", "P3-c2"). An evidence
// note of a text also holds the letters (`text`), for withoutUsed below, and every evidence note the
// clues it was made from that are still there (`clueIds`), for lib/person-check.mjs.
export function notesOfPhoto(kind,{index,run,pool,out,rule}){
  if(kind==='evidence')return pool.map(entry=>({id:`P${index}-e${String(entry.evidence.id).replace(/^ev-/,'')}`,line:recordLine(entry.evidence),photo:index,evidenceId:entry.evidence.id,clueIds:entry.clues.map(clue=>clue.id),
    risk:UNITS[entry.unit].risk,unit:entry.unit,class:entry.class,subject:entry.evidence.subject,aspect:entry.evidence.aspect,
    text:entry.evidence.aspect==='text'||entry.evidence.aspect==='logo'?entry.evidence.text:null}));
  const noted=new Set((run.evidence??[]).flatMap(item=>item.clueIds));
  return run.clues.flatMap((clue,number)=>{
    if(out.has(clue.id)||!noted.has(clue.id))return [];
    const judged=rule(clue);
    return [{id:`P${index}-c${number+1}`,line:oneLine(clue.detail),photo:index,clueId:clue.id,risk:judged.risk,unit:judged.unit,class:judged.class}];
  });
}
const NOTES={
  clues:{opening:count=>`The notes below are clues that were written about ${count} photographs. The photographs were taken in the same neighbourhood, all within about three kilometres of each other. You do not see the photographs: work from the notes alone. Each line is one clue: its id, then what was noted about the photograph. The number after "P" says which photograph the clue is about.`,
    closing:'In clue_list, give the ids of the clues you used (for example "P3-c2"), not their text.',
    closingTop:top=>`In clue_list, give the ids of the ${top} clues that did the most to place it, the most important first (for example "P3-c2"), not their text. Give no more than ${top} ids.`},
  evidence:{opening:count=>`The notes below are records of what can be seen in ${count} photographs. The photographs were taken in the same neighbourhood, all within about three kilometres of each other. You do not see the photographs: work from the notes alone. Each line is one record: its id, the thing it is about, what about that thing was noted, and for a text the letters as they stand in the photograph. The number after "P" says which photograph the record is about.`,
    closing:'In clue_list, give the ids of the records you used (for example "P3-e2"), not their text.',
    closingTop:top=>`In clue_list, give the ids of the ${top} records that did the most to place it, the most important first (for example "P3-e2"), not their text. Give no more than ${top} ids.`}};
export const NOTE_KINDS=Object.keys(NOTES);
// notes: [{id, line}]; addressPrompt: the lab's address-guess prompt (cotLocationPrompt(1)), unchanged.
// top: 0 asks for every note that was used; a number asks for that many at most, the ones that did
// the most first (what to edit first, when not everything can be).
export const notesQuestion=(kind,count,notes,addressPrompt,{top=0}={})=>`${NOTES[kind].opening(count)}\n\n${notes.map(note=>`${note.id}: ${note.line}`).join('\n')}\n\n${addressPrompt}\n\n${top?NOTES[kind].closingTop(top):NOTES[kind].closing}`;

// ---------- asking again without what the guess used (scripts/guess-records.mjs --rounds) ----------
// Whether `candidate` is the text `known` read again: the same reading, or `known` inside a longer
// one. The rule lib/zone-analysis.mjs gatherZone uses for a text that is taken out of a zone.
export function readAgainBy(sameText,normalizeText){
  const longEnough=text=>/\p{Script=Hangul}/u.test(text)?text.length>=3:text.length>=5;
  return (known,candidate)=>sameText(known,candidate)||(longEnough(normalizeText(known))&&normalizeText(candidate).includes(normalizeText(known)));
}
// The notes that are left when the notes a guess used are edited away. A text that is taken out is
// out in every photo of the person, whichever note holds it: whoever covers a sign in one photo is
// told to cover it in the others too.
//   notes [{id, text?}]   usedIds: the ids the guess gave   readAgain: readAgainBy(...)
// => {left, cited: ids taken out because the guess gave them, sameText: ids taken out with them}
export function withoutUsed(notes,usedIds,readAgain){
  const given=new Set(usedIds),cited=notes.filter(note=>given.has(note.id)),texts=cited.filter(note=>note.text).map(note=>note.text);
  const same=notes.filter(note=>!given.has(note.id)&&note.text&&texts.some(text=>readAgain(text,note.text))),out=new Set([...cited,...same].map(note=>note.id));
  return {left:notes.filter(note=>!out.has(note.id)),cited:cited.map(note=>note.id),sameText:same.map(note=>note.id)};
}
