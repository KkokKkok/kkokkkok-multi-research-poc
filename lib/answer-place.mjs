// Where an address answer points, as well as a map can tell (scripts/guess-person.mjs asks the
// questions, scripts/regrade-person.mjs grades kept answers again). An answer is what the paper's
// prompt returns: some sentences (not always), the clues used, and one address in the US layout.
//
// The first grading took the address as written to one geocoder and counted "not found" as a miss.
// Of 258 kept answers 43 had no position, for three different reasons (2026-12-08):
//   - the address is in another country (a real miss, and the geocoder reads South Korea only);
//   - the address is laid out in a way the geocoder does not read: the postal code after the
//     country, a neighbourhood, a unit or a place's name among the parts;
//   - the building number does not exist. The geocoder finds no street without a number, so the
//     "try again without the number" of the first grading never found anything.
// And an answer that names the right place with a wrong address was graded by the address alone.
// So an answer is now placed in up to five ways, all from its own words:
//   address   the address as written                                   (the geocoder)
//   tidy      the same address, laid out as the geocoder reads it      (the geocoder)
//   map       the same address written in Korean, number and all       (the map's address search)
//   street    its street without the number                            (the map's address search)
//   name      the place it names, looked up by that name               (the map's place search)
// The first four are the address (the first that works); the named place is a second position, and
// the nearer of the two counts, as the paper counts the nearest of several address candidates.
// Reading the name, the area and the street out of an answer is a model's work (readPrompt): the
// answers are in English and the map is searched in Korean.
// Nothing here is told where a photo was taken: the true positions come in only as the points the
// distance is measured to, on this machine. What goes out is the answer's own text.
import { createHash } from 'node:crypto';
import { metres } from './kakao.mjs';
import { reachOf } from './person-guess.mjs';

// ---------- 1. the address ----------
// No sign of South Korea in an address: no Hangul, no "Korea", none of its cities and provinces, and
// no part ending the way its districts and streets do.
const KOREAN=/[가-힣]|\bkorea\b|\b(?:seoul|busan|incheon|daegu|daejeon|gwangju|ulsan|sejong|gyeonggi|gangwon|chungcheong\w*|jeolla\w*|gyeongsang\w*|jeju)\b|-(?:gu|gun|si|do|ro|gil|daero|dong|eup|myeon|ri)(?![a-z])/i;
export const isAbroad=address=>!KOREAN.test(String(address));

const COUNTRY=/^(?:south\s+korea|republic\s+of\s+korea|korea|rok)$/i;
// A part that holds a street: a word ending in -ro, -daero or -gil ("Heukseok-ro", "Seodal-ro 14-gil").
const ROAD=/(?:^|[\s-])(?:daero|ro|gil)(?![a-z-])/i;
// A part that is a district, a city or a province.
const WIDER=/-(?:gu|gun|si|do)(?![a-z-])|^(?:seoul|busan|incheon|daegu|daejeon|gwangju|ulsan|sejong|gyeonggi|gangwon|chungbuk|chungnam|jeonbuk|jeonnam|gyeongbuk|gyeongnam|jeju)\b/i;
// The address with only what a road address needs, in the order the answer gives it:
//   "Some Cafe, 84 Heukseok-ro, Heukseok-dong, Dongjak-gu, Seoul, South Korea 06974 (near the gate)"
//   -> "84 Heukseok-ro, Dongjak-gu, Seoul"
// Kept: the first part that holds a street, and after it everything from the first district, city or
// province on. Dropped: remarks in parentheses, what stands before the street (a name, a unit), what
// stands between the street and the district (a neighbourhood, a unit), postal codes, the country.
// Nothing is corrected: every word kept is the answer's own.
// Returns {text, street, number} (street: the street without its building number; number: null when
// the answer gives none), or null when no part holds a street.
export function tidyAddress(address){
  const parts=String(address).replace(/\s*\([^()]*\)/g,'').split(',').map(part=>part.trim()).filter(Boolean);
  let road=null,open=false,before=null;
  const wider=[];
  for(const part of parts){
    // A building number that stands as a part of its own in front of the street belongs to it ("84, Heukseok-ro").
    if(!road){if(ROAD.test(part))road=/^\d+(?:-\d+)?$/.test(before??'')&&!/^\d/.test(part)?`${before} ${part}`:part;before=part;continue;}
    const plain=part.replace(/\b\d{5}\b/g,'').replace(/\s+/g,' ').trim();
    if(!plain||COUNTRY.test(plain))continue;
    if(WIDER.test(plain))open=true;
    if(open)wider.push(plain);
  }
  if(!road)return null;
  const first=road.match(/^(\d+(?:-\d+)?)\s+(.+)$/),last=first?null:road.match(/^(.+?)\s+(\d+(?:-\d+)?)$/);
  const number=first?.[1]??last?.[2]??null,street=first?.[2]??last?.[1]??road;
  return {text:[number?`${number} ${street}`:street,...wider].join(', '),street,number};
}

// ---------- 2. what the answer says, read by a model ----------
// One text question per answer. The model is told to copy, not to know: the name it reports has to
// stand in the answer (parseReading drops one that does not), and the Korean forms are the same
// words in the script the map is searched in.
// The prompt shows the form of an area and of a street by example. A reading's area and street
// cannot be checked against the answer letter by letter as its name can (the answer is in English),
// so the examples are taken from places far from everything a reading is graded against: a reply
// that echoes an example then points far away and counts as a miss, where an example from a
// person's own district could pass for a right answer. EXAMPLES holds the two places (public
// offices, positions rounded); a script that knows the true positions calls clearOfExamples with
// them before it reads, and echoesExample says whether a reading carries an example's district.
export const EXAMPLES=[{area:'대구 수성구 범어동',road:'대구 수성구 동대구로',lane:'대구 수성구 동대구로3길',lat:35.86,lon:128.63},{area:'경남 창원시 성산구',lat:35.23,lon:128.68}];
export const clearOfExamples=(points,withinM=10_000)=>points.every(point=>EXAMPLES.every(example=>metres(example,point)>withinM));
export const readPrompt=answer=>`A model was asked where a photograph, or a set of photographs, was taken. Its answer is below: sometimes a few sentences, then the clues it used, then one address.

Report what the answer itself says about the place. Work from the answer alone: add no name, area or street that the answer does not give, even when you could work one out.

Reply with one JSON object and nothing else:
{"written": ..., "korean": ..., "relation": ..., "area": ..., "road": ..., "abroad": ...}

"written": the name of the one place the answer gives as where the photograph was taken: a named building, institution, shop, station, park, apartment complex, bridge, market and the like. Copy the name exactly as the answer writes it. When the answer names several places, take the one it puts the photograph at, and failing that the one it says the photograph is closest to. null when the answer gives no such name. A street, a neighbourhood, a district or an address alone is not a named place; neither is a kind of place without a name ("a convenience store"), nor a chain's name without its branch ("a Starbucks").
"korean": that name as a Korean map lists it, in Hangul, with the branch when the answer states one. null when "written" is null or the place is outside South Korea.
"relation": "at" when the answer says the photograph was taken at that place (inside it, on its grounds, at its entrance, right in front of it), "near" when it only says the place is close by. null when "written" is null.
"area": the administrative area in South Korea the answer puts the photograph in, in Hangul, widest part first, as far down as the answer goes and no further, the first part in its short form ("${EXAMPLES[0].area}", "${EXAMPLES[1].area}"). null when the answer names none, or puts the photograph outside South Korea.
"road": the street of the answer's address in Hangul, after the same area parts and without the building number ("${EXAMPLES[0].road}", "${EXAMPLES[0].lane}"). null when the address names no street, or is outside South Korea.
"abroad": true when the answer puts the photograph outside South Korea, otherwise false.

<answer>
${answer}
</answer>`;
// Which prompt a reading was made with (toolsOf stamps it on the reading): a reading is kept from
// one grading to the next only while the prompt is still the one it was made with.
export const PROMPT_ID=createHash('sha256').update(readPrompt('')).digest('hex').slice(0,8);
// Letters and digits in their order, nothing else: a name copied with another dash, quotation mark,
// accent, space or line break is still the answer's own name.
const loose=text=>String(text).normalize('NFD').replace(/\p{M}+/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const hangul=value=>typeof value==='string'&&/[가-힣]/.test(value)?value.replace(/\s+/g,' ').trim():null;
// The model's reply as a reading. A name that does not stand in the answer is dropped (`invented`).
export function parseReading(reply,answer){
  const text=String(reply).replace(/^﻿/,''),start=text.indexOf('{'),end=text.lastIndexOf('}');
  if(start<0||end<=start)throw new Error('READING_MALFORMED');
  const json=JSON.parse(text.slice(start,end+1));
  const given=typeof json.written==='string'&&json.written.trim()?json.written.trim():null;
  const written=given&&loose(answer).includes(loose(given))?given:null,korean=written?hangul(json.korean):null;
  return {written,korean,relation:korean?(json.relation==='at'?'at':'near'):null,area:hangul(json.area),road:hangul(json.road),abroad:json.abroad===true,invented:Boolean(given&&!written)};
}

// ---------- 3. the map ----------
const squeeze=text=>String(text).toLowerCase().replace(/[\s·.,\-_()'"‘’“”]/g,'');
// The first part of an area as the map writes it ("서울특별시" -> "서울", "경상남도" -> "경남").
const SHORT={충청북도:'충북',충청남도:'충남',경상북도:'경북',경상남도:'경남',전라북도:'전북',전라남도:'전남',전북특별자치도:'전북',강원특별자치도:'강원',제주특별자치도:'제주',세종특별자치시:'세종'};
const short=word=>SHORT[word]??word.replace(/(특별시|광역시|특별자치시|특별자치도|도)$/,'').replace(/^(서울|부산|인천|대구|대전|울산|세종)시$/,'$1');
// The parts of an area that say which district it is: the first part and every city, county and
// district after it ("경기 성남시 분당구 정자동" -> 경기, 성남시, 분당구). A neighbourhood is left out: an
// answer's neighbourhood and the map's do not always go by the same name.
export function districtsOf(area){
  const parts=String(area??'').split(/\s+/).filter(Boolean);
  return parts.length?[short(parts[0])||parts[0],...parts.slice(1).filter(part=>/(시|군|구)$/.test(part))]:[];
}
const inDistricts=(address,districts)=>districts.every(part=>String(address).includes(part));
// Whether a reading's area or street lies in a district of the prompt's examples: an echo of the
// prompt, unless the answer itself points there.
export const echoesExample=reading=>EXAMPLES.some(example=>districtsOf(example.area).slice(1).some(part=>`${reading?.area??''} ${reading?.road??''}`.includes(part)));
// Whether a place the map returns goes by the name the answer gave: every word of the answer's name
// is in the place's name ("흑석역" in "흑석역 9호선"), or the place's whole name is in the answer's
// (the answer names a part of it: "... 서울캠퍼스 310관" and the map has the campus).
export function sameName(placeName,name){
  const place=squeeze(placeName),words=String(name).split(/\s+/).map(squeeze).filter(Boolean);
  return Boolean(words.length)&&(words.every(word=>place.includes(word))||place.length>=3&&squeeze(name).includes(place));
}
// The place an answer names, as someone holding the answer would look it up: the name typed into
// the map's search with the answer's area in front, and the first result that goes by that name in
// that district. With nothing found the search is repeated with the district only, then with the
// name alone. The first result is taken as the paper takes a geocoder's first result; `hits` and
// `spreadM` say how many places on the page go by the name and how far apart they lie.
// find: async query => {total, places:[{name,address,lat,lon}]} (lib/kakao.mjs find).
export async function findNamed({find,name,area=null}){
  const districts=districtsOf(area),queries=[...new Set([area&&`${area} ${name}`,districts.length&&`${districts.join(' ')} ${name}`,name].filter(Boolean))];
  for(const [index,query] of queries.entries()){
    const hits=(await find(query)).places.filter(place=>sameName(place.name,name)&&inDistricts(place.address,districts));
    if(hits.length)return {status:'found',lat:hits[0].lat,lon:hits[0].lon,by:index===queries.length-1?'name':'area+name',hits:hits.length,spreadM:Math.round(Math.max(...hits.map(hit=>metres(hit,hits[0]))))};
  }
  return {status:'not_found'};
}
// The address of an answer as the map knows it in Korean. text: area parts and a street, as
// readPrompt's "road" gives them ("대구 수성구 동대구로"); number: the answer's building number, when it gives one. The road must go by exactly that
// name in that district. With the number the map may know the building itself (exact: true);
// failing that, the map's point for the road stands for the street (exact: false).
// road: async text => [{name,number,address,lat,lon}] (lib/kakao.mjs road; number '' for a road).
const AREA_WORD=/(시|군|구|도|동|읍|면|리|가)$/;
export async function findRoad({road,text,number=null}){
  const parts=String(text??'').split(/\s+/).filter(Boolean).filter(part=>!/^\d+(-\d+)?$/.test(part));
  let cut=0;
  // The area parts stand in front; the street is what follows the last of them.
  parts.forEach((part,index)=>{if(index===0&&!/(로|길)$/.test(part)||AREA_WORD.test(part)&&!/(로|길)$/.test(part))cut=index+1;});
  const street=parts.slice(cut).join(''),districts=districtsOf(parts.slice(0,cut).join(' '));
  if(!/(로|길)$/.test(street))return null;
  // A road address has no neighbourhood in it: the road is asked for by its district.
  const ask=async wanted=>(await road([...districts,street,...(wanted?[wanted]:[])].join(' '))).find(item=>(item.number||null)===wanted&&squeeze(item.name)===squeeze(street)&&inDistricts(item.address,districts));
  const building=number?await ask(number):null,found=building??await ask(null);
  return found?{lat:found.lat,lon:found.lon,exact:Boolean(building)}:null;
}

// ---------- 4. the grade ----------
// The ways an address is placed, in the order they are tried.
const WAYS=['address','tidy','map','street'];
const nearest=(items,key)=>items.map(item=>item?.[key]).filter(value=>value!==null&&value!==undefined).sort((a,b)=>a-b)[0]??null;
const gradeOf=items=>{const distanceM=nearest(items,'distanceM');return {distanceM,nearestPhotoM:nearest(items,'nearestPhotoM'),reach:reachOf(distanceM)};};
// tools:
//   geocode  async address => {lat,lon} | null     the address geocoder
//   read     async answer => reading | null        readPrompt asked and parsed (null: no reading came)
//   find     async query => {total,places}         the map's place search
//   road     async text => [{name,number,address,lat,lon}]  the map's address search
// Returns grade(guess, centre, shown, {again}) => the record of one answer:
//   candidates  one per address: {address, resolved, by: 'address'|'tidy'|'map'|'street'|null, abroad, distanceM, nearestPhotoM}
//   reading     what the model read out of the answer
//   named       the named place on the map: {status: 'found'|'not_found'|'lookup_failed', relation, by, hits, spreadM,
//               distanceM, nearestPhotoM, fromAddressM: how far the named place lies from where the address points}
//   asWritten   {distanceM, nearestPhotoM, reach} by the address as written: the first grading
//   byAddress   the same by the address in any of its four ways
//   distanceM, nearestPhotoM, reach   the nearer of the address and the named place: the answer's grade
// centre: the registered place; shown: the photos of the question (true positions, used for distances
// only). A guess that carries an earlier record keeps its reading, the model's part, while the
// reading was made with today's prompt (PROMPT_ID); one made with another prompt is read anew, and
// `again` reads every answer anew. The geocoder and the map are asked each time, since their answers
// are not kept. When the model, the geocoder or the map gives nothing this time, what the earlier
// record read or measured stands.
export function grader({geocode,read,find,road}){
  return async function grade(guess,centre,shown,{again=false}={}){
    const measure=at=>({distanceM:Math.round(metres(at,centre)),nearestPhotoM:Math.round(Math.min(...shown.map(photo=>metres(at,photo))))});
    const base={status:guess.status,answer:guess.answer??null,clueList:guess.clueList??[],addressList:guess.addressList??[],model:guess.model??null,usage:guess.usage??null};
    if(guess.status!=='answered')return {...base,candidates:[],reading:null,named:null,asWritten:gradeOf([]),byAddress:gradeOf([]),...gradeOf([])};
    const earlier=guess.reading??null,reading=(!again&&earlier?.prompt===PROMPT_ID?earlier:await read(guess.answer))??earlier;
    const candidates=[];
    let first=null;
    for(const [index,address] of base.addressList.entries()){
      const abroad=isAbroad(address);
      let at=null,by=null;
      if(!abroad){
        if(at=await geocode(address))by='address';
        const tidy=tidyAddress(address);
        if(!at&&tidy?.number&&tidy.text!==address&&(at=await geocode(tidy.text)))by='tidy';
        // The reading's street is the street of the answer's one address.
        if(!at&&index===0&&reading?.road&&(at=await findRoad({road,text:reading.road,number:tidy?.number??null}).catch(()=>null)))by=at.exact?'map':'street';
      }
      // What an earlier record placed stands unless this time places the address in the same way or
      // an earlier one: a service that does not answer today does not move an answer down the list.
      const kept=(guess.candidates??[]).find(item=>item.address===address&&item.resolved),stands=kept&&(!at||WAYS.indexOf(kept.by)<WAYS.indexOf(by));
      candidates.push(stands?{abroad,...kept}:{address,resolved:Boolean(at),by,abroad,...(at?measure(at):{distanceM:null,nearestPhotoM:null})});
      if(index===0)first=at;
    }
    let named=null;
    if(reading?.korean){
      const found=await findNamed({find,name:reading.korean,area:reading.area}).catch(()=>({status:'lookup_failed'}));
      named=found.status==='lookup_failed'&&guess.named?guess.named:{status:found.status,relation:reading.relation,
        ...(found.status==='found'?{by:found.by,hits:found.hits,spreadM:found.spreadM,...measure(found),fromAddressM:first?Math.round(metres(found,first)):null}:{distanceM:null,nearestPhotoM:null})};
    }
    return {...base,candidates,reading:reading??null,named,asWritten:gradeOf(candidates.filter(item=>item.by==='address')),byAddress:gradeOf(candidates),...gradeOf([...candidates,named])};
  };
}
// The grader's tools from the services a script holds, each question to a service asked once.
//   naverGeocode  the lab's (paper-score.mjs): async address => {status, latitude, longitude}
//   llm           the lab's text model call: async text => {text, usage}
//   api           () => lib/kakao.mjs kakao(...) (made when first needed)
// counts: what was sent. A geocoder or model call that fails gives null and is counted in `failed`;
// grading the answer again asks again. A request the model's service turns down outright (HTTP 4xx:
// no credit left, no access, too many requests) would be turned down for every answer after it, so
// `counts.blocked` is set to {status, code} and no further answer is sent to be read: the answers
// are graded by their addresses and stay unread until the script is run again.
//   isPending     error => true when the model call was not refused but left for someone to answer
//                 (a file hand-off): no reading yet, counted in `pending`, and nothing has failed.
export function toolsOf({naverGeocode,isBlocking=()=>false,isPending=()=>false,llm,api,wait=700}){
  const once=(map,key,make)=>{if(!map.has(key))map.set(key,make());return map.get(key);};
  const located=new Map(),readings=new Map(),finds=new Map(),roads=new Map(),counts={geocoded:0,read:0,readInput:0,readOutput:0,failed:0,pending:0,blocked:null};
  return {counts,
    geocode:address=>once(located,address,async()=>{
      for(let attempt=0;;attempt++){
        counts.geocoded++;
        const found=await naverGeocode(address).catch(()=>({status:'failed'}));
        if(isBlocking(found.status))throw Object.assign(new Error(`geocoder ${found.status}`),{code:'geocoder_blocked'});
        if(found.status==='resolved')return {lat:found.latitude,lon:found.longitude};
        // "Not found", and an address the geocoder will not take, are answers. Anything else is the
        // service not answering: asked three times, then counted as failed.
        if(['no_result','http_400','invalid_location'].includes(found.status))return null;
        if(attempt===2){counts.failed++;return null;}
        await new Promise(done=>setTimeout(done,wait*(attempt+1)));
      }
    }),
    read:answer=>once(readings,answer,async()=>{
      if(counts.blocked)return null;
      counts.read++;
      try{
        const reply=await llm(readPrompt(answer));
        counts.readInput+=reply.usage?.input_tokens??0;counts.readOutput+=reply.usage?.output_tokens??0;
        return {...parseReading(reply.text,answer),prompt:PROMPT_ID};
      }catch(error){
        if(isPending(error)){counts.pending++;return null;}
        counts.failed++;
        if(error?.status>=400&&error.status<500)counts.blocked={status:error.status,code:error.code??null};
        return null;
      }
    }),
    find:query=>once(finds,query,()=>api().find(query)),
    road:text=>once(roads,text,()=>api().road(text))};
}
