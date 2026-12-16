import {readNxdnFrames} from './nxdn-sacch.js';
import {readDpmr} from './dpmr.js';
import {readTdmaIq} from './p25-tdma-iq.js';
import {readBschIq} from './tetra-iq.js';
import {acquireCa} from './gps-ca.js';

async function digest(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function runRadioCheck(item,buffer,token){
  const bytes=new Uint8Array(buffer);
  let output,valid=false,actual;
  const js8=item.id==='js8-B'||item.id==='js8-C';
  if(js8||item.id==='ft4-reference'||item.id==='ft8-reference'){
    const mode=item.reference.mode;
    const audio=new Uint8Array(await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const route=js8?'js8/'+mode+'?low=1000&high=2000':'weak/'+mode;
    async function decode(){
      const response=await fetch('/api/decode/'+route,{method:'POST',headers:{'X-RF95-Token':token},body:audio});
      if(!response.ok)throw Error('Leitor '+mode+': '+((await response.json()).error??response.status));
      const result=await response.json();
      return js8?result.frames:result;
    }
    const rows=await decode();
    audio.fill(0,js8?0:44);
    const silent=await decode(),message=rows.find(r=>r.text===item.reference.output&&(!js8||r.code==='TrMcT8++++++'));
    return {passed:!!message&&Number.isFinite(message.audioHz)&&silent.length===0,
      actual:(message?message.text+' · '+message.audioHz+' Hz':'Mensagem esperada ausente')+' · '+silent.length+' no silêncio'};
  }
  if(item.id==='gps-ca-reference'){
    if(bytes.length!==4096)throw Error('Arquivo de códigos GPS incompleto.');
    let matched=0,rejected=0;
    for(let prn=1;prn<=32;prn++){
      const iq=new Int8Array(2046),phase=31*prn,offsetHz=100*prn-1700;
      for(let n=0;n<1023;n++){
        const code=(1023+n-phase)%1023,bit=(bytes[(prn-1)*128+(code>>3)]>>(7-code%8))&1;
        const amplitude=80*(1-2*bit),angle=2*Math.PI*offsetHz*n/1023000;
        iq[2*n]=Math.round(amplitude*Math.cos(angle));iq[2*n+1]=Math.round(amplitude*Math.sin(angle));
      }
      const r=acquireCa(iq,prn,offsetHz);
      if(r.phaseChips===phase&&r.normalizedPower>.999)matched++;
      if(acquireCa(iq,prn%32+1,offsetHz).phaseChips===null)rejected++;
    }
    return {passed:matched===32&&rejected===32,actual:matched+' fases de código · '+rejected+' PRNs incorretos rejeitados'};
  }
  if(item.id==='bsch-sync-reference'){
    const read=iq=>readBschIq({iq,rate:144000,offsetHz:0}).rows;
    const rows=read(new Int8Array(buffer)),silent=read(new Int8Array(buffer.byteLength));
    const actual=rows.map(r=>r.mcc+'/'+r.mnc).join(' e ');
    return {passed:actual===item.reference.output&&rows.every((r,i)=>r.distance===1-i&&Math.abs(r.sampleOffset-(233+4080*i))<=8)&&!silent.length,
      actual:actual+' · '+silent.length+' no silêncio'};
  }
  if(item.id==='dab-layer2-reference'){
    const decode=body=>fetch('/api/decode/dab-mp2',{method:'POST',headers:{'X-RF95-Token':token},body});
    const reply=await decode(bytes);
    if(!reply.ok)throw Error((await reply.json()).error);
    const wave=new DataView(await reply.arrayBuffer());
    const ref=await fetch(new URL('./fixtures/dab-layer2-pcm.bin',import.meta.url));
    if(!ref.ok)throw Error('PCM de referência indisponível.');
    const pcm=new DataView(await ref.arrayBuffer());
    if(await digest(pcm.buffer)!==item.reference.output)throw Error('PCM de referência alterado.');
    if(wave.byteLength!==44+pcm.byteLength||wave.getUint16(22,true)!==1||wave.getUint32(24,true)!==48000||wave.getUint16(34,true)!==16)
      throw Error('Formato ou duração do WAV Layer II divergente.');
    let energy=0,noise=0;
    for(let i=0;i<pcm.byteLength;i+=2){
      const expected=pcm.getInt16(i,true);
      energy+=expected**2;noise+=(expected-wave.getInt16(44+i,true))**2;
    }
    const snr=10*Math.log10(energy/noise),bad=await decode(bytes.subarray(0,-1));
    return {passed:snr>=70&&bad.status===400,actual:pcm.byteLength/2+' amostras · SNR '+snr.toFixed(2)+' dB · truncado HTTP '+bad.status,
      outputHashes:[await digest(new Uint8Array(wave.buffer,44))]};
  }
  if(item.id==='tdma-reference'){
    const read=iq=>readTdmaIq({iq,rate:96000,offsetHz:7000});
    const {rows}=read(new Int8Array(buffer)),silent=read(new Int8Array(buffer.byteLength));
    valid=rows.map(r=>r.duid).join(',')==='12,13,15'&&silent.rows.length===0;
    output=Uint8Array.from(rows.flatMap(r=>Array.from(r.mac.hex.match(/../g),h=>parseInt(h,16))));
    actual=rows.length+' PDUs MAC · '+silent.rows.length+' no silêncio';
  }else{
    let words;
    if(item.id==='nxdn-reference'){
      const {messages}=readNxdnFrames(bytes);
      valid=messages.length===3&&messages[1].cipher!==0&&!messages[1].voice&&!messages[2].group&&!messages[2].voice;
      words=messages[0]?.voice?.data;
    }else{
      const {rows}=readDpmr(bytes);
      valid=rows.length===4&&rows[1].version===3&&!rows[1].voice&&rows[2].mode===2&&!rows[2].voice;
      if(rows[0]?.voice&&rows[3]?.voice)words=Uint8Array.from([...rows[0].voice.words,...rows[3].voice.words]);
    }
    if(!words)throw Error('O leitor deixou de recuperar as palavras AMBE esperadas.');
    const reply=await fetch('/api/decode/ambe/ysf49',{method:'POST',headers:{'X-RF95-Token':token},body:words});
    if(!reply.ok)throw Error('O codec AMBE local recusou os quadros ('+reply.status+').');
    const wave=new Uint8Array(await reply.arrayBuffer()),view=new DataView(wave.buffer);
    valid=valid&&wave.length===44+320*words.length/7&&view.getUint32(24,true)===8000;
    output=wave.subarray(44);actual=output.length/2+' amostras PCM · 8 kHz';
  }
  const hash=await digest(output);
  return {passed:valid&&hash===item.reference.output,actual,outputHashes:[hash]};
}
