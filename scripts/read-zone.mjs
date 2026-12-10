// Reading a zone's photos for names: what is written on signs, logos, cups and bags, read from the
// photo itself. The single-photo analysis keeps a description of each clue, and a description often
// leaves the letters out ("a round teal logo sign"); a chain's name or a piece of a name is what a
// map can be searched for.
//   node scripts/read-zone.mjs G1                 the covered photos and the question
//   node --env-file=<lab>/.env scripts/read-zone.mjs G1 --api     ask Claude, READS times per photo
//   node scripts/read-zone.mjs G1 --assemble      read-answer-<n>.json -> map-read.json
// The clues the photo's own analysis already answers for (high, alone or in a combination) are
// covered with grey before the photo is read, and a text they hold is dropped wherever it is read
// again in the zone: the cumulative analysis is about what is left after those.
// A reading is kept only when every reader gave it for that photo; when one reader read more
// letters than another, the letters both read are kept and the text counts as a fragment.
//   private-data/zone-analysis/<zone>/read/<index>.jpg      covered photo (EXIF removed)
//   private-data/zone-analysis/<zone>/read-prompt.txt       the question
//   private-data/zone-analysis/<zone>/read-answer-<n>.json  one reader's answer
//   private-data/zone-analysis/<zone>/map-read.json         the readings kept
import { readFileSync,writeFileSync,mkdirSync,existsSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
const legacy=resolve(process.env.KKOK_LEGACY_ROOT||'C:/KKokKKok/KkokKkok-PoC');
const sharp=createRequire(resolve(legacy,'package.json'))('sharp');
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const READS=2,SIDE=1600,PAD=0.01;

const zoneId=process.argv[2],mode=process.argv.includes('--api')?'api':process.argv.includes('--assemble')?'assemble':'prepare';
const zone=readJson(resolve(root,'private-data/zones.json')).zones.find(item=>item.id===zoneId);
const directory=resolve(root,'private-data/zone-analysis',zoneId||'');
if(!zone||!existsSync(resolve(directory,'result.json'))){console.error('usage: node scripts/read-zone.mjs <zone id> [--api|--assemble]');process.exit(2);}
const result=readJson(resolve(directory,'result.json'));
mkdirSync(resolve(directory,'read'),{recursive:true});

export const READ_PROMPT=`You are shown one photograph. Some parts may be covered with plain grey rectangles: ignore them and do not guess what is under them.
List every piece of writing or logo in the photograph that names a business, a brand, an institution, a building or a place: shop signs, logos on walls and doors, names printed on cups, bags, receipts, uniforms, banners, vehicles and screens.
- Give the letters exactly as they appear, in their own script. Do not translate, complete or correct them.
- When the writing is cut off by the edge of the photo, by an object or by a grey rectangle, give only the letters that can be seen and set "complete" to false.
- Give nothing you cannot actually read. A logo without readable letters is given only when the brand is unmistakable from the logo itself; then "text" is the brand's name and "fromLogo" is true.
- Leave out captions, stickers and dates added on top of the photo afterwards, clock times, prices, and generic words that name nothing ("OPEN", "EXIT", "화장실").
- Never say where the photo was taken.

Answer with JSON only:
{"items":[{"text":"...","on":"sign|building|item|vehicle|screen|other","complete":true,"fromLogo":false,"what":"a short description in English of the thing the writing is on"}]}
"on" is "item" for something a person carries or that stands on a table (a cup, a bag, a receipt), "sign" for a shop's or institution's own sign, "building" for letters on a building. An empty list when there is nothing.`;
writeFileSync(resolve(directory,'read-prompt.txt'),READ_PROMPT);

// Letters only, for comparing two readings.
const plain=text=>String(text??'').toUpperCase().replace(/[^0-9A-Z\u3131-\u318E\uAC00-\uD7A3]/g,'');
// The photo with the handled clues covered, small enough to send.
const covered=async photo=>{
  const file=resolve(lab,'private-data/paper/images',`${photo.runId}.jpg`);
  const upright=await sharp(readFileSync(file)).rotate().resize({width:SIDE,height:SIDE,fit:'inside',withoutEnlargement:true}).toBuffer({resolveWithObject:true});
  const {width,height}=upright.info,boxes=photo.taken.flatMap(clue=>clue.regions??[]).map(region=>region.bbox).filter(Boolean);
  const patches=boxes.map(([x0,y0,x1,y1])=>{
    const left=Math.max(0,Math.floor((x0-PAD)*width)),top=Math.max(0,Math.floor((y0-PAD)*height));
    const w=Math.min(width-left,Math.ceil((x1-x0+2*PAD)*width)),h=Math.min(height-top,Math.ceil((y1-y0+2*PAD)*height));
    return w>0&&h>0?{input:{create:{width:w,height:h,channels:3,background:'#808080'}},left,top}:null;
  }).filter(Boolean);
  const bytes=await sharp(upright.data).composite(patches).jpeg({quality:85}).toBuffer();
  writeFileSync(resolve(directory,'read',`${photo.index}.jpg`),bytes);
  return {bytes,patches:patches.length};
};

const answerPath=number=>resolve(directory,`read-answer-${number}.json`);
if(mode==='prepare'){
  const made=[];
  for(const photo of result.photos)made.push({index:photo.index,covered:(await covered(photo)).patches});
  console.log(JSON.stringify({zone:zoneId,photos:made}));
}
if(mode==='api'){
  const provider=(await import(pathToFileURL(resolve(lab,'lib/paper-claude.mjs')).href)).researchProvider(process.env),stage=provider.stage('rules');
  if(provider.name!=='claude'||!provider.configured(stage)){console.error(`No Claude credential. ${provider.hint}`);process.exit(2);}
  for(let number=1;number<=READS;number++){
    if(existsSync(answerPath(number)))continue;
    const photos=[];
    for(const photo of result.photos){
      let reply;
      try{reply=await provider.llm({model:stage.model,reasoningEffort:stage.reasoningEffort,text:READ_PROMPT,imageBytes:(await covered(photo)).bytes});}
      catch(error){console.error(JSON.stringify({zone:zoneId,status:'failed',step:'read',error:error.message,httpStatus:error.status??null}));process.exit(1);}
      const text=reply.text.replace(/^\uFEFF/,'');
      photos.push({index:photo.index,items:JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1)).items??[]});
    }
    writeFileSync(answerPath(number),JSON.stringify({model:stage.model,answeredAt:new Date().toISOString(),photos},null,1));
  }
}
if(mode!=='prepare'){
  const answers=[];
  for(let number=1;existsSync(answerPath(number));number++)answers.push(readJson(answerPath(number)));
  if(answers.length<READS){console.error(`readers: ${answers.length}/${READS}`);process.exit(1);}
  // A text a handled clue holds is out for the whole zone.
  const handled=result.photos.flatMap(photo=>photo.taken.flatMap(clue=>clue.texts??[])).map(plain).filter(text=>text.length>=2);
  const isHandled=text=>handled.some(known=>known.includes(text)||text.includes(known));
  const readings=[],dropped=[];
  for(const photo of result.photos){
    const lists=answers.map(answer=>(answer.photos.find(item=>item.index===photo.index)?.items??[]).filter(item=>plain(item.text).length>=2));
    const [first,...rest]=lists,seen=new Set();
    for(const item of first){
      // The letters every reader gave: the shortest of the matching readings.
      let text=item.text,same=true,complete=item.complete!==false,found=true;
      for(const other of rest){
        const match=other.find(candidate=>plain(candidate.text).includes(plain(text))||plain(text).includes(plain(candidate.text)));
        if(!match){found=false;break;}
        if(plain(match.text)!==plain(text))same=false;
        if(plain(match.text).length<plain(text).length)text=match.text;
        complete&&=match.complete!==false;
      }
      if(!found||seen.has(plain(text)))continue;
      seen.add(plain(text));
      if(isHandled(plain(text))){dropped.push({photo:photo.index,text,why:'handled'});continue;}
      readings.push({id:`R${readings.length+1}`,photo:photo.index,text,on:item.on??'other',complete:complete&&same,fromLogo:item.fromLogo===true,what:item.what??''});
    }
  }
  writeFileSync(resolve(directory,'map-read.json'),JSON.stringify({schemaVersion:'zone-read-v1',zone:zoneId,createdAt:new Date().toISOString(),readers:answers.length,models:answers.map(answer=>answer.model??null),
    given:answers.map(answer=>answer.photos.reduce((sum,photo)=>sum+(photo.items?.length??0),0)),readings,dropped},null,1));
  console.log(JSON.stringify({zone:zoneId,readers:answers.length,kept:readings.map(item=>`${item.photo}: ${item.text}${item.complete?'':' (조각)'} [${item.on}]`),dropped:dropped.length}));
}
