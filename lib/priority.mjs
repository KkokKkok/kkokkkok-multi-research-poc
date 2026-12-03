// Which photos to protect first (the app's "꼭 보호 편집이 필요한 사진"): the few photos whose editing
// lowers the score most, and each one's part of that drop. The backend's provisional calculation
// does the same in CumulativePriority.java; the two are kept alike.
//   groups        [[photo id]]: per group, the photos an edit can change, in order
//   exactWithout  (ids:Set) => the score before rounding once those photos are edited
// 1. Candidates: a photo is worth max(its own drop, its group's drop / the group's photos), so a
//    place that takes two photos to hide is not passed over because neither photo lowers the score
//    alone. The MAX_CANDIDATES most worth, in the order given when equal.
// 2. Every set of up to MAX_PICKS candidates is tried: the largest drop, the fewest photos when equal.
// 3. The drop is shared between the chosen photos by their Shapley values (a photo's average gain
//    over every order the photos could be edited in), then handed out in whole points that add up
//    to the drop of the rounded score.
// Returns {before, after, picks:[{id, reduction, share}]}, the largest share first; no picks when
// nothing lowers the score.
export const MAX_PICKS=3,MAX_CANDIDATES=10;
const EPSILON=1e-9;

export function choosePriority(groups,exactWithout){
  const base=exactWithout(new Set()),memo=new Map();
  const drop=ids=>{const key=[...ids].sort().join('|');if(!memo.has(key))memo.set(key,base-exactWithout(new Set(ids)));return memo.get(key);};
  const worth=groups.flatMap(ids=>{const whole=ids.length?drop(ids)/ids.length:0;return ids.map(id=>({id,value:Math.max(drop([id]),whole)}));})
    .filter(item=>item.value>EPSILON);
  const candidates=worth.map((item,order)=>({...item,order})).sort((a,b)=>b.value-a.value||a.order-b.order).slice(0,MAX_CANDIDATES).map(item=>item.id);
  let best=[],bestDrop=0;
  // Smaller sets first, so that a larger one has to lower the score further to be chosen.
  const sized=(size,chosen,from)=>{
    if(chosen.length===size){if(drop(chosen)>bestDrop+EPSILON){best=chosen;bestDrop=drop(chosen);}return;}
    for(let index=from;index<candidates.length;index++)sized(size,[...chosen,candidates[index]],index+1);
  };
  for(let size=1;size<=MAX_PICKS;size++)sized(size,[],0);
  const before=Math.round(base),after=Math.round(base-bestDrop);
  if(!best.length)return {before,after:before,picks:[]};
  const shares=shapley(best,drop);
  const points=apportion(shares,before-after);
  return {before,after,picks:best.map((id,index)=>({id,reduction:points[index],share:Math.round(shares[index]*100)/100,order:index}))
    .sort((a,b)=>b.share-a.share||a.order-b.order).map(({order,...pick})=>pick)};
}

// The average, over every order of `ids`, of what each adds to the drop when it joins those before it.
function shapley(ids,drop){
  const shares=ids.map(()=>0);let orders=0;
  const walk=(done,left)=>{
    if(!left.length){orders++;return;}
    for(const index of left){
      const gain=drop([...done,index].map(i=>ids[i]))-(done.length?drop(done.map(i=>ids[i])):0);
      const rest=left.filter(other=>other!==index);
      shares[index]+=gain*factorial(rest.length);
      walk([...done,index],rest);
    }
  };
  walk([],ids.map((_,index)=>index));
  return shares.map(share=>share/orders);
}
const factorial=n=>n<2?1:n*factorial(n-1);

// `total` whole points in proportion to `shares` (largest remainder; the earlier one when equal).
export function apportion(shares,total){
  const sum=shares.reduce((a,b)=>a+b,0);
  if(total<=0||sum<=EPSILON)return shares.map(()=>0);
  const quotas=shares.map(share=>share*total/sum),points=quotas.map(Math.floor);
  let left=total-points.reduce((a,b)=>a+b,0);
  for(const index of quotas.map((quota,index)=>({index,rest:quota-Math.floor(quota)})).sort((a,b)=>b.rest-a.rest||a.index-b.index).map(item=>item.index)){
    if(left<=0)break;points[index]++;left--;
  }
  return points;
}
