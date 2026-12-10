import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reachOf,middleOf,subsetOf,curveOf,recordLine,notesOfPhoto,notesQuestion,withoutUsed,readAgainBy } from '../lib/person-guess.mjs';

test('how near a guess came: the score\'s own bands',()=>{
  assert.deepEqual([0,500,501,1000,1001,3000,3001,null].map(reachOf),['place','place','near','near','area','area','miss','miss']);
});

test('the middle answer: an answer without a position is the farthest',()=>{
  const runs=[{distanceM:null},{distanceM:900},{distanceM:200}];
  assert.equal(middleOf(runs).distanceM,900);
  assert.equal(middleOf(runs.slice(0,2)).distanceM,900);
  assert.equal(middleOf([{distanceM:null},{distanceM:null},{distanceM:100}]).distanceM,null);
});

test('photo sets: the same for the same seed, in the photos\' own order',()=>{
  const items=[1,2,3,4,5,6,7,8,9].map(index=>({index}));
  const first=subsetOf(items,4,'person|4|1');
  assert.deepEqual(first,subsetOf(items,4,'person|4|1'));
  assert.equal(first.length,4);
  assert.deepEqual(first.map(item=>item.index),[...first.map(item=>item.index)].sort((a,b)=>a-b));
  assert.equal(new Set(first.map(item=>item.index)).size,4);
  // Another draw is another set (for these seeds), and more than there are is all of them.
  assert.notDeepEqual(first,subsetOf(items,4,'person|4|2'));
  assert.equal(subsetOf(items,20,'x').length,9);
});

test('accumulation curve: one row per state and number of photos',()=>{
  const q=(k,distanceM,nearestPhotoM=distanceM,extra={})=>({state:'masked',k,distanceM,nearestPhotoM,reach:reachOf(distanceM),status:distanceM===null?'refused':'answered',...extra});
  const curve=curveOf([q(1,null),q(1,4000),q(1,2500),q(2,800,90),q(2,null),q(5,300,40,{all:true}),{...q(5,100),state:'original'}]);
  assert.deepEqual(curve.map(row=>[row.state,row.k,row.questions,row.medianM,row.bestM]),[['masked',1,3,4000,2500],['masked',2,2,800,800],['masked',5,1,300,300],['original',5,1,100,100]]);
  assert.deepEqual(curve[0].reaches,{miss:2,area:1,near:0,place:0});
  assert.equal(curve[0].answered,2);
  assert.equal(curve[1].medianPhotoM,90);
  assert.equal(curve[2].all,true);
  // Most sets without a position: no middle distance.
  assert.equal(curveOf([q(3,null),q(3,null),q(3,700)])[0].medianM,null);
});

test('notes without the photo: an evidence record in words holds only its fixed fields and its letters',()=>{
  assert.equal(recordLine({subject:'shop_sign',aspect:'text',text:' 가나  다라 ',textComplete:true}),'shop sign, text: "가나 다라"');
  assert.equal(recordLine({subject:'building_sign',aspect:'text',text:'가나',textComplete:false}),'building sign, text: "가나" (only part of it could be read)');
  assert.equal(recordLine({subject:'scene',aspect:'language',value:'hangul'}),'scene, language: hangul');
  assert.equal(recordLine({subject:'building',aspect:'appearance',color:['red'],material:['brick']}),'building, appearance: red, brick');
  assert.equal(recordLine({subject:'road',aspect:'layout',color:[],material:[]}),'road, layout');
});

test('notes without the photo: the records that are left, or the sentences of the clues that are left',()=>{
  const run={clues:[{id:'c-a',detail:'A sign reads\n"가나".'},{id:'c-b',detail:'A name that is high alone.'},{id:'c-c',detail:'Probably the north of the city.'},{id:'c-d',detail:'A red brick wall.'}],
    evidence:[{id:'ev-0',clueIds:['c-a']},{id:'ev-1',clueIds:['c-b']},{id:'ev-2',clueIds:['c-d']}]};
  // As lib/zone-analysis.mjs poolOf gives them: each with the clues it was made from that are still there.
  const pool=[{evidence:{id:'ev-0',subject:'shop_sign',aspect:'text',text:'가나',textComplete:true},unit:'few',class:'identifier',clues:[{id:'c-a'}]},{evidence:{id:'ev-2',subject:'wall',aspect:'appearance',color:['red'],material:['brick']},unit:'country',class:'structure',clues:[{id:'c-d'}]}];
  const given={index:3,run,pool,out:new Set(['c-b']),rule:clue=>({risk:clue.id==='c-a'?'medium':'low',unit:clue.id==='c-a'?'few':'country',class:'other'})};
  const records=notesOfPhoto('evidence',given);
  assert.deepEqual(records.map(note=>[note.id,note.line,note.risk,note.unit]),[['P3-e0','shop sign, text: "가나"','medium','few'],['P3-e2','wall, appearance: red, brick','low','country']]);
  assert.deepEqual(records.map(note=>note.clueIds),[['c-a'],['c-d']]);
  // The clue that is high alone is out, and so is the clue no evidence record was made from (a guess at the place).
  const sentences=notesOfPhoto('clues',given);
  assert.deepEqual(sentences.map(note=>[note.id,note.line,note.risk]),[['P3-c1','A sign reads "가나".','medium'],['P3-c4','A red brick wall.','low']]);
  const question=notesQuestion('evidence',9,records,'WHERE?');
  assert.match(question,/^The notes below are records of what can be seen in 9 photographs\./);
  assert.ok(question.includes('\nP3-e0: shop sign, text: "가나"\nP3-e2: wall, appearance: red, brick\n\nWHERE?\n\n'));
  assert.match(question,/ids of the records you used \(for example "P3-e2"\), not their text\.$/);
  assert.match(notesQuestion('clues',9,sentences,'WHERE?'),/^The notes below are clues that were written about 9 photographs\./);
  // Asked for the few that did the most: the rest of the question is the same.
  const few=notesQuestion('evidence',9,records,'WHERE?',{top:5});
  assert.ok(few.endsWith('In clue_list, give the ids of the 5 records that did the most to place it, the most important first (for example "P3-e2"), not their text. Give no more than 5 ids.'));
  assert.equal(few.slice(0,few.lastIndexOf('In clue_list')),question.slice(0,question.lastIndexOf('In clue_list')));
});

test('asking again: the notes a guess gave are out, and a text of theirs in every photo',()=>{
  const readAgain=readAgainBy((a,b)=>a===b,text=>text.replace(/\s/g,''));
  const notes=[{id:'P1-e0',text:'가나다 약국'},{id:'P1-e1',text:null},{id:'P2-e0',text:'가나다 약국'},{id:'P2-e1',text:'가나다약국 2층'},{id:'P2-e2',text:'가나'},{id:'P3-e0',text:null}];
  // P9-e9 is no note of the question; P1-e1 has no text, so nothing goes out with it.
  const next=withoutUsed(notes,['P1-e0','P1-e1','P9-e9'],readAgain);
  assert.deepEqual(next.cited,['P1-e0','P1-e1']);
  // The same letters in another photo, and the same letters inside a longer text. A shorter text stays.
  assert.deepEqual(next.sameText,['P2-e0','P2-e1']);
  assert.deepEqual(next.left.map(note=>note.id),['P2-e2','P3-e0']);
  // A short text is out only where it is read the same, not where it stands inside another.
  assert.deepEqual(withoutUsed(notes,['P2-e2'],readAgain).sameText,[]);
});
