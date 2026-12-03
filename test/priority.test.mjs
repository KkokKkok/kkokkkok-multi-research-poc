import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePriority,apportion } from '../lib/priority.mjs';

// A score from places: a place counts while a photo of it is left; `points` is what it adds.
const scorer=places=>ids=>places.reduce((sum,place)=>sum+(place.photos.some(id=>!ids.has(id))?place.points:0),0);

test('a place two photos show: neither lowers the score alone, both are chosen and share the drop',()=>{
  const places=[{photos:['a','b'],points:40},{photos:['c'],points:10}];
  const result=choosePriority(places.map(place=>place.photos),scorer(places));
  assert.deepEqual([result.before,result.after],[50,0]);
  assert.deepEqual(result.picks,[{id:'a',reduction:20,share:20},{id:'b',reduction:20,share:20},{id:'c',reduction:10,share:10}]);
});
test('no more than three photos, and no photo that adds nothing',()=>{
  const places=[{photos:['a'],points:30},{photos:['b'],points:20},{photos:['c'],points:10},{photos:['d'],points:5},{photos:['e'],points:0}];
  const result=choosePriority(places.map(place=>place.photos),scorer(places));
  assert.deepEqual(result.picks.map(pick=>pick.id),['a','b','c']);
  assert.deepEqual([result.before,result.after],[65,5]);
});
test('fewer photos when more would not lower the score further',()=>{
  const places=[{photos:['a'],points:30},{photos:['b','c','d','e'],points:50}];
  const result=choosePriority(places.map(place=>place.photos),scorer(places));
  assert.deepEqual(result.picks,[{id:'a',reduction:30,share:30}]);
});
test('nothing to choose when no edit lowers the score',()=>{
  assert.deepEqual(choosePriority([['a']],()=>42),{before:42,after:42,picks:[]});
});
test('whole points add up to the rounded drop',()=>{
  assert.deepEqual(apportion([1,1,1],2),[1,1,0]);
  assert.deepEqual(apportion([0.2,0.7,0.1],3),[1,2,0]);
  assert.deepEqual(apportion([1,2],0),[0,0]);
});
