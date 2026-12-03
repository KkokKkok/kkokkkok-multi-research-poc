// Local viewer for the GPS zones. Serves this machine only (127.0.0.1): the data has the photos'
// coordinates and the photos themselves.
//   node server.mjs            http://localhost:3020
//   PORT=3021 node server.mjs   or   node server.mjs --port 3021
import { createServer } from 'node:http';
import { readFileSync,existsSync,readdirSync } from 'node:fs';
import { resolve,dirname,extname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { cumulativeApi } from './lib/cumulative.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const lab=resolve(process.env.KKOK_LAB_ROOT||'C:/KKokKKok/KkokKkok-Research-PoC/location-cue-lab');
const portArg=process.argv.indexOf('--port');
const port=Number(portArg>0?process.argv[portArg+1]:process.env.PORT||3020);
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
const send=(response,status,type,body)=>{response.writeHead(status,{'content-type':type,'cache-control':'no-store'});response.end(body);};

// The cumulative score as a call (lib/cumulative.mjs): POST /api/cumulative {place:{lat,lon},photos:[{id,lat,lon,day}]}.
// Records are looked up in the analysis server's data (KKOK_SERVICE_RUNS) and then in the lab's.
process.env.KKOK_LEGACY_ROOT||='C:/KKokKKok/KkokKkok-PoC';
const fromLab=name=>import(pathToFileURL(resolve(lab,'lib',name)).href);
const serviceRuns=resolve(process.env.KKOK_SERVICE_RUNS||'C:/KKokKKok/kkokkkok-local/analysis-research/paper/runs');
const cumulative=cumulativeApi({root,runDirs:[serviceRuns,resolve(lab,'private-data/paper/runs')],rules:await fromLab('paper-rules.mjs'),normalizeText:(await fromLab('paper-evidence.mjs')).normalizeText});
const bodyOf=request=>new Promise((done,fail)=>{let text='';request.on('data',chunk=>{text+=chunk;if(text.length>2e6)fail(Object.assign(new Error('too large'),{code:'bad_request'}));});request.on('end',()=>{try{done(JSON.parse(text));}catch{fail(Object.assign(new Error('not JSON'),{code:'bad_request'}));}});request.on('error',fail);});

createServer((request,response)=>{
  const path=new URL(request.url,'http://localhost').pathname;
  if(path==='/api/cumulative'){
    if(request.method!=='POST')return send(response,405,'application/json','{"error":"POST only"}');
    return void bodyOf(request).then(body=>send(response,200,'application/json; charset=utf-8',JSON.stringify(cumulative(body))))
      .catch(error=>send(response,error.code==='bad_request'?400:500,'application/json; charset=utf-8',JSON.stringify({error:error.message})));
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
}).listen(port,'127.0.0.1',()=>console.log(`zone viewer: http://localhost:${port}`));
