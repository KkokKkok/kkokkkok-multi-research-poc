// Prepared-data bundles for the app's local backend, one per zone whose photos show a combination of
// places the map check counted (franchise names standing together, a school beside a clothing shop):
// example data for the cumulative analysis. Like scripts/export-app-seed.mjs, for chosen zones only,
// and each bundle is a place of its own in the app, named as its folder is.
//   node scripts/export-combination-seed.mjs <seed folder> <zone>=<area name> [<zone>=<area name> ...]
//   e.g.  node scripts/export-combination-seed.mjs C:/seed G1=<동 이름> G3=<구 이름>
// Writes <seed folder>/테스트_<area name>_장소조합발견예시/
//   manifest.json                     one place (the zone's centre, 100 m) with the zone's photos linked
//   photos/<run id>.jpg               the lab's analysis image of the photo
//   analysis/runs/<run id>.json       the single-photo record, marked as a finished service inspection
//   analysis/images/<run id>.jpg      (both go into the analysis server's data folder)
//   combinations.json                 what the map check counted for the zone: labels and counts only
// The area name is the caller's: zones.json holds no area name that could be told apart from a
// person's folder. A photo that is in another bundle already (the same inspection id) is not loaded
// twice by the backend: the place is added and the photo linked to it as well.
// The bundle holds real photos and their positions: it is not for a public repository. Prints counts only.
import { readFileSync,writeFileSync,existsSync,mkdirSync,copyFileSync,rmSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
const [target,...pairs]=process.argv.slice(2);
const asked=pairs.map(pair=>/^([^=]+)=(.+)$/.exec(pair)).map(match=>match&&{zone:match[1].trim(),area:match[2].trim()});
if(!target||!asked.length||asked.some(item=>!item||/[\\/:*?"<>|]/.test(item.area))){
  console.error('usage: node scripts/export-combination-seed.mjs <seed folder> <zone>=<area name> [...]');process.exit(2);}
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const zones=readJson(resolve(root,'private-data/zones.json')).zones;
const COUNTED=new Set(['raised','kept','lowered']);
export const folderOf=area=>`테스트_${area}_장소조합발견예시`;

let failed=false;
for(const {zone:id,area} of asked){
  const zone=zones.find(item=>item.id===id),from=resolve(root,'private-data/zone-analysis',id,'map-check.json');
  if(!zone||!existsSync(from)){console.error(`${id}: no such zone, or the map check has not been run for it`);failed=true;continue;}
  const counted=(readJson(from).combinations??[]).filter(item=>COUNTED.has(item.verdict)&&Number.isFinite(item.count));
  if(!counted.length){console.error(`${id}: the map check counted no combination`);failed=true;continue;}
  const name=folderOf(area),out=resolve(target,name);
  rmSync(out,{recursive:true,force:true});
  for(const directory of ['photos','analysis/runs','analysis/images'])mkdirSync(resolve(out,directory),{recursive:true});
  const photos=[];let skipped=0;
  for(const photo of zone.photos){
    const record=resolve(lab,'private-data/paper/runs',`${photo.runId}.json`),image=resolve(lab,'private-data/paper/images',`${photo.runId}.jpg`);
    if(!existsSync(record)||!existsSync(image)){skipped++;continue;}
    const run=readJson(record),at=run.updatedAt??run.createdAt;
    // The analysis server reads a record's state from `service`; the lab's own records have none.
    writeFileSync(resolve(out,'analysis/runs',`${photo.runId}.json`),JSON.stringify({...run,service:{state:'completed',receivedAt:run.createdAt,startedAt:run.createdAt,finishedAt:at,seededFrom:'multi-research'}}));
    copyFileSync(image,resolve(out,'analysis/images',`${photo.runId}.jpg`));
    copyFileSync(image,resolve(out,'photos',`${photo.runId}.jpg`));
    photos.push({file:`photos/${photo.runId}.jpg`,contentType:'image/jpeg',latitude:photo.lat,longitude:photo.lon,
      capturedAt:photo.day?`${photo.day}T12:00:00`:null,labels:[name],inspectionId:photo.runId});
  }
  if(photos.length<2){console.error(`${id}: fewer than two photos have a record and an image`);rmSync(out,{recursive:true,force:true});failed=true;continue;}
  writeFileSync(resolve(out,'manifest.json'),JSON.stringify({version:1,source:'kkokkkok-multi-research-poc',zone:id,
    places:[{name,category:'other',latitude:zone.center.lat,longitude:zone.center.lon,radiusMeters:100,inspectionIds:photos.map(photo=>photo.inspectionId)}],photos},null,1));
  // What to expect on the screen: the members that were searched and how many spots were left.
  writeFileSync(resolve(out,'combinations.json'),JSON.stringify({zone:id,toleranceM:200,combinations:counted.map(item=>({verdict:item.verdict,count:item.count,
    unitBefore:item.unitBefore??null,unitAfter:item.unitAfter??null,area:item.area?.name??null,areaAssumed:item.area?.assumed??null,
    steps:(item.steps??[]).map(step=>({label:step.label,count:step.count??null}))}))},null,1));
  console.log(`${id}: ${photos.length} photos, ${counted.length} counted combination(s)${skipped?`, ${skipped} skipped (no record or image)`:''} -> ${out}`);
}
if(failed)process.exit(1);
