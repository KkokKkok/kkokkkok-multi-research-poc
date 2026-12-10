// A prepared-data bundle for the app's local backend, made from the photos this lab's cumulative
// analysis used: every photo with a position (the zones and the singles of private-data/zones.json),
// as a photo whose single analysis is already done, and each folder's registered place with its photos
// linked. The backend loads it when SEED_DIR names the folder (kkokkkok-backend docs/local-seed.md).
//   node scripts/export-app-seed.mjs <output folder>
// Writes
//   manifest.json                     places (with the inspection ids of their photos) and photos
//   photos/<run id>.jpg               the lab's analysis image of the photo
//   analysis/runs/<run id>.json       the single-photo record, marked as a finished service inspection
//   analysis/images/<run id>.jpg      (both go into the analysis server's data folder)
//   multi-research/...                zones.json and each zone's result.json / map-check.json, for a
//                                     copy of this repo that has no private-data of its own
// The bundle holds real photos and their positions: it is not for a public repository. Prints counts only.
import { readFileSync,writeFileSync,existsSync,mkdirSync,copyFileSync,rmSync,readdirSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
const out=process.argv[2]?resolve(process.argv[2]):null;
if(!out){console.error('usage: node scripts/export-app-seed.mjs <output folder>');process.exit(2);}
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const zones=readJson(resolve(root,'private-data/zones.json'));
const exposureDir=resolve(root,'private-data/exposure');
const CATEGORY={home:'home',school:'school',work:'work'};

rmSync(out,{recursive:true,force:true});
for(const directory of ['photos','analysis/runs','analysis/images','multi-research/zone-analysis'])mkdirSync(resolve(out,directory),{recursive:true});

const located=[...zones.zones.flatMap(zone=>zone.photos),...zones.singles];
const photos=[],skipped=[];
for(const photo of located){
  const record=resolve(lab,'private-data/paper/runs',`${photo.runId}.json`),image=resolve(lab,'private-data/paper/images',`${photo.runId}.jpg`);
  if(!existsSync(record)||!existsSync(image)){skipped.push(photo.label);continue;}
  const run=readJson(record),at=run.updatedAt??run.createdAt;
  // The analysis server reads a record's state from `service`; the lab's own records have none.
  writeFileSync(resolve(out,'analysis/runs',`${photo.runId}.json`),JSON.stringify({...run,service:{state:'completed',receivedAt:run.createdAt,startedAt:run.createdAt,finishedAt:at,seededFrom:'multi-research'}}));
  copyFileSync(image,resolve(out,'analysis/images',`${photo.runId}.jpg`));
  copyFileSync(image,resolve(out,'photos',`${photo.runId}.jpg`));
  photos.push({file:`photos/${photo.runId}.jpg`,contentType:'image/jpeg',latitude:photo.lat,longitude:photo.lon,
    capturedAt:photo.day?`${photo.day}T12:00:00`:null,labels:[photo.label],inspectionId:photo.runId,folder:photo.folder});
}

const places=[];
for(const file of readdirSync(exposureDir).filter(name=>name.endsWith('.json'))){
  const {person,place}=readJson(resolve(exposureDir,file));
  const own=photos.filter(photo=>photo.folder===person);
  if(!own.length)continue;
  // Named apart from the places an account may already have: a place of the same name is reused, not replaced.
  places.push({name:`테스트 · ${place.name}`,category:CATEGORY[place.kind]??'other',latitude:place.lat,longitude:place.lon,radiusMeters:500,inspectionIds:own.map(photo=>photo.inspectionId)});
}
writeFileSync(resolve(out,'manifest.json'),JSON.stringify({version:1,source:'kkokkkok-multi-research-poc',places,photos:photos.map(({folder,...photo})=>photo)},null,1));

copyFileSync(resolve(root,'private-data/zones.json'),resolve(out,'multi-research/zones.json'));
let analysed=0;
for(const zone of zones.zones){
  const from=resolve(root,'private-data/zone-analysis',zone.id);
  if(!existsSync(resolve(from,'result.json')))continue;
  mkdirSync(resolve(out,'multi-research/zone-analysis',zone.id),{recursive:true});
  for(const name of ['result.json','map-check.json'])if(existsSync(resolve(from,name)))copyFileSync(resolve(from,name),resolve(out,'multi-research/zone-analysis',zone.id,name));
  analysed++;
}
console.log(`seed bundle: ${photos.length} photos, ${places.length} places (${places.map(place=>`${place.name} ${place.inspectionIds.length}`).join(', ')}), ${analysed} analysed zones -> ${out}`);
if(skipped.length)console.log(`skipped (no record or image): ${skipped.length}`);
