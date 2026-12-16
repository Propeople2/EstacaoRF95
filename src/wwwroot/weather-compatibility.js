import {openMetopCadu,avhrrBands,avhrrChannel} from './metop-avhrr.js';
import {extractEmwin} from './emwin-cadu.js';

const avhrrDigest='2bfaa67dbac1129fc5c80eb42ef6df2f070ecabf2a33f95b88976787918b706b';
const emwinDigests=['19de2acc97c2fcf9722ecdb7c23fe04e8dc23e6b4b4024e9fe5629e37620cd8f',
  '6a6ba49c12f5160feaad4c21775d3beca2f4384db4747626f399a098f3ab22b5'];
const engine={engine:'SatDump',version:'1.2.2',platform:'Windows'};
export const weatherChecks=[
  {id:'metop-avhrr',title:'MetOp AVHRR/3 · seis bandas',file:'metop-avhrr.cadu',fixture:'CADU MetOp sintético · VC 9',
    expected:'36.864 contagens e máscara 3A/3B · perda recusada',
    reference:{...engine,mode:'MetOp AVHRR/3',output:avhrrDigest,sha256:'7b9f0d66456b6fe8bd8bf116bf3b223bc7572bc8d7ddb975775e7f39c318834f'}},
  {id:'goes-emwin',title:'GOES EMWIN · texto e ZIP',file:'goes-emwin.cadu',fixture:'CADU GOES sintético · dois produtos NOAA',
    expected:'Dois TXT idênticos ao SatDump · CRC incorreto recusado',
    reference:{...engine,mode:'GOES HRIT EMWIN',output:emwinDigests.join(' / '),sha256:'a747c57f26f52169e1a9b0cd667909ab90ee7dce901b1b086bfa2b90222bafa6'}}
];
async function digest(bytes){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function runWeatherCheck(id,buffer,token){
  const bytes=new Uint8Array(buffer);
  if(id==='metop-avhrr'){
    const product=openMetopCadu(bytes),n=product.width*product.height;
    const output=new DataView(new ArrayBuffer(2*avhrrBands.length*n));
    let masks=true;
    for(const [j,band] of avhrrBands.entries()){
      const {pixels,valid}=avhrrChannel(product,band);
      pixels.forEach((v,i)=>output.setUint16(2*(j*n+i),v));
      masks&&=valid.every((v,y)=>v===(band==='3A'?y!==1:band==='3B'?y===1:true));
    }
    const actualHash=await digest(output.buffer);
    const gap=new Uint8Array(bytes.length-1024);gap.set(bytes.subarray(0,1024));gap.set(bytes.subarray(2048),1024);
    let rejected=false;try{openMetopCadu(gap);}catch(error){rejected=error.message.includes('Lacuna');}
    return {passed:product.width===2048&&product.height===3&&actualHash===avhrrDigest&&masks&&rejected,
      actual:6*n+' contagens · máscara '+(masks?'correta':'divergente')+' · lacuna '+(rejected?'recusada':'aceita'),outputHashes:[actualHash]};
  }
  const {products}=extractEmwin(bytes),hashes=[];
  for(const product of products){
    const reply=await fetch('/api/weather/emwin?source=goes-emwin.cadu',{method:'POST',headers:{'X-RF95-Token':token},body:product.bytes});
    if(!reply.ok)throw Error('O leitor local recusou o produto EMWIN ('+reply.status+').');
    hashes.push(await digest(new TextEncoder().encode((await reply.json()).text)));
  }
  const bad=bytes.slice();bad[100]^=1;
  let rejected=false;try{extractEmwin(bad);}catch(error){rejected=error.message.includes('CRC');}
  return {passed:hashes.length===2&&hashes.every((h,i)=>h===emwinDigests[i])&&rejected,
    actual:hashes.length+' boletins · CRC divergente '+(rejected?'recusado':'aceito'),outputHashes:hashes};
}
