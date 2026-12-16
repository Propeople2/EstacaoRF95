import {frameTransform,prefixCoherent} from './tv-ofdm-transform.js';
import {transmittedPosition} from './tv-layer-a.js';
import {matchesCurrentTmcc,recoverTmcc,tmccCurrentSymbols} from './tv-tmcc.js';
import {ChannelViterbi} from './tv-channel-half.js';
import {TransportOuter} from './tv-outer.js';
import {mode2Permutation} from './tv-mode2-permutation.js';
import {mode3Permutation} from './tv-mode3-permutation.js';

// ARIB STD-B31, tables 3-13 and 3-15. The absolute control-carrier pattern
// repeats every 1404 bins even when the physical segments are wider.
const carrierPermutations={1:transmittedPosition,2:mode2Permutation,3:mode3Permutation};
const segments=[11,9,7,5,3,1,0,2,4,6,8,10,12];
const ac1=[10,53,61,11,20,74,35,76,4,40,8,7,98];
const ac2=[28,83,100,101,40,100,79,97,89,89,64,89,101];
const tmcc=[70,25,17,86,44,47,49,31,83,61,85,101,23];
const control=new Uint8Array(1404);
for(const [slot] of segments.entries())
  for(const carrier of [ac1[slot],ac2[slot],tmcc[slot]])control[slot*108+carrier]=1;
const polarity=new Float64Array(5616);
for(let k=0,register=2047;k<polarity.length;k++){
  polarity[k]=(register&1)?-4/3:4/3;
  register=(register>>>1)|(((register^(register>>>2))&1)<<10);
}

// Fig. 3-19. Each axis encodes sign and two Gray-coded magnitude bits.
function axisBits64(value){
  const magnitude=Math.abs(value),sign=value<0?4:0;
  if(magnitude<2)return [sign|2,value<0?-1:1];
  if(magnitude<4)return [sign|3,value<0?-3:3];
  if(magnitude<6)return [sign|1,value<0?-5:5];
  return [sign,value<0?-7:7];
}
function axisBits16(value){
  const inner=Math.abs(value)<2,negative=value<0;
  return [(negative?2:0)|Number(inner),(negative?-1:1)*(inner?1:3)];
}
const constellations={'64QAM':{bits:6,power:42,axis:axisBits64},'16QAM':{bits:4,power:10,axis:axisBits16}};

function segmentBits(bin,slot,symbol,scale,modulation){
  const {bits,power,axis}=constellations[modulation],gain=Math.sqrt(power);
  const width=108*scale,center=702*scale,base=slot*width,phase=3*(symbol%4);
  const pilots=Array.from({length:9*scale},(_,j)=>{
    const k=base+phase+12*j,[x,y]=bin(k-center);
    return [x/polarity[k],y/polarity[k]];
  });
  const median=pilots.map(([x,y])=>Math.hypot(x,y)).sort((a,b)=>a-b)[Math.floor(pilots.length/2)];
  const name=' no símbolo '+symbol+', segmento '+segments[slot]+'.';
  if(!(median>1e-8)||pilots.some(([x,y],j)=>Math.hypot(x,y)<.2*median||
    (j>0&&Math.hypot(x-pilots[j-1][0],y-pilots[j-1][1])>.85*median)))
    throw Error('Pilotos '+modulation+' incompatíveis'+name);
  const values=new Uint8Array(96*scale);
  let at=0,error=0;
  for(let k=0;k<width;k++){
    if(k%12===phase||control[(base+k)%control.length])continue;
    const left=Math.max(0,Math.min(pilots.length-2,Math.floor((k-phase)/12)));
    const t=Math.max(0,Math.min(1,(k-phase-12*left)/12));
    const [x,y]=pilots[left],[u,v]=pilots[left+1];
    const re=x+t*(u-x),im=y+t*(v-y),normalization=gain/(re*re+im*im);
    const [i,q]=bin(base+k-center),a=(i*re+q*im)*normalization,b=(q*re-i*im)*normalization;
    const [ip,iLevel]=axis(a),[qp,qLevel]=axis(b);
    const low=((ip&2)<<2)|((qp&2)<<1)|((ip&1)<<1)|(qp&1);
    values[at++]=bits===6?low|((ip&4)<<3)|((qp&4)<<2):low;
    error+=((a-iLevel)**2+(b-qLevel)**2)/power;
  }
  if(at!==values.length||!(error/values.length<.06))
    throw Error('Decisões '+modulation+' sem qualidade suficiente'+name);
  return values;
}

export function layerBProfile(r){
  if(!Object.hasOwn(carrierPermutations,r?.mode)||!r.tmcc?.partial)return null;
  const [a,b]=r.tmcc.layers;
  return a?.name==='A'&&a.modulation==='QPSK'&&a.segments===1&&b?.name==='B'&&
    Object.hasOwn(constellations,b.modulation)&&b.segments===12?b:null;
}

async function readFrame(r,first,transform,isCurrent,modulation,symbolCount=204){
  const {iq}=r.capture,period=r.size+r.prefix,step=-2*Math.PI*r.match.offset/r.rate;
  const scale=2**(r.mode-1),permutation=carrierPermutations[r.mode];
  const carriers=permutation.length;
  const rows=[];
  for(let symbol=0;symbol<symbolCount;symbol++){
    if(symbol%16===0){
      await new Promise(resolve=>setTimeout(resolve,0));
      if(!isCurrent())return null;
    }
    const start=first+symbol*period;
    if(!prefixCoherent(iq,start,r.size,r.prefix,-step*r.size))
      throw Error('Fronteira OFDM inválida no símbolo '+symbol+'.');
    const bin=transform(iq,start+r.prefix,first,step),row=new Uint8Array(12*carriers);
    for(const [slot,segment] of segments.entries()){
      if(!segment)continue;
      const physical=segmentBits(bin,slot,symbol,scale,modulation);
      for(let j=0;j<carriers;j++)
        row[j*12+segment-1]=physical[permutation[(j+carriers-segment)%carriers]];
    }
    rows.push(row);
  }
  return rows;
}

export async function extractLayerB(r,isCurrent){
  const layer=layerBProfile(r);
  if(!layer)throw Error('Use modo 1, 2 ou 3 com camada A parcial QPSK e 12 segmentos 16QAM ou 64QAM na camada B.');
  const {iq}=r.capture,origin=r.capture.firstSample??0,first=r.tmccStart-origin;
  const period=r.size+r.prefix,endSampleExclusive=r.tmccStart+204*period;
  if(first<0||endSampleExclusive>origin+iq.length/2)
    throw Error('Quadro da camada B incompleto no recorte atual.');
  const rows=await readFrame(r,first,frameTransform(r.size),isCurrent,layer.modulation);
  if(!rows)return null;
  const parts=[JSON.stringify({type:'header',source:r.source,archiveId:r.capture.archiveId??null,
    firstSample:r.tmccStart,endSampleExclusive,sampleRate:r.rate,
    frequencyHz:Math.round(r.capture.frequency*1e6),originUtc:r.capture.time??null,
    selection:r.selection??null,mode:r.mode,
    layer,residualHz:r.match.offset,
    order:'Frequência desentrelaçada, segmentos 1–12 e portadoras 0–'+(rows[0].length/12-1)+
      '. Hexadecimal: um byte por rótulo de '+constellations[layer.modulation].bits+' bits. Antes do desentrelaçamento temporal e de bits.'})+'\n'];
  for(const [symbol,row] of rows.entries()){
    const hex=Array.from(row,n=>n.toString(16).padStart(2,'0')).join('');
    parts.push(JSON.stringify({symbol,firstSample:r.tmccStart+symbol*period,hex})+'\n');
  }
  return isCurrent()?new Blob(parts,{type:'application/x-ndjson'}):null;
}

export async function decodeLayerBTransport(r,isCurrent){
  const layer=layerBProfile(r);
  // ARIB STD-B31, table 3-12: the transmitter adjustment plus 95 × I
  // aligns the temporal interleaver with an integer number of OFDM frames.
  const temporalDelay={1:{0:0,4:408},2:{0:0,2:204,4:408},3:{0:0,1:204,2:408}};
  const discard=temporalDelay[r.mode]?.[layer?.interleave];
  const bytesPerSegment=layer?.modulation==='64QAM'?
    {'3/4':54}[layer.rate]:{'2/3':32,'3/4':36}[layer?.rate];
  if(!bytesPerSegment||discard===undefined)
    throw Error('TS da camada B requer 12 segmentos: 16QAM 2/3 ou 3/4, ou 64QAM 3/4. Entrelaçamento: modo 1 com I=0 ou I=4; modo 2 com I=0, I=2 ou I=4; modo 3 com I=0, I=1 ou I=2.');
  const scale=2**(r.mode-1),carriers=96*scale;
  const bitCount=constellations[layer.modulation].bits,laneDelay=120/(bitCount-1);
  const {iq}=r.capture,first=r.tmccStart-(r.capture.firstSample??0);
  const period=r.size+r.prefix,frameLength=204*period,available=iq.length/2-first;
  const limit=32,frameCount=Math.min(limit,Math.floor(available/frameLength));
  const trailingSymbols=frameCount===limit?0:Math.floor((available-frameCount*frameLength)/period);
  const partialCandidate=frameCount>0&&trailingSymbols>=tmccCurrentSymbols;
  const depth=95*layer.interleave;
  if(first<0||frameCount+(partialCandidate?1:0)<=discard/204)
    throw Error('Recorte curto para preencher o desentrelaçamento temporal da camada B. Disponíveis: '+frameCount+' quadro(s) completo(s) e '+
      trailingSymbols+' símbolo(s) no final. São necessários '+discard+
      ' símbolos de preenchimento e pelo menos '+tmccCurrentSymbols+' símbolos no quadro parcial.');
  const transform=frameTransform(r.size),decoder=new ChannelViterbi(layer.rate);
  const outer=new TransportOuter(12*bytesPerSegment*scale,r.mode===3);
  const history=new Array(depth+1),bitHistory=new Uint8Array(121),bits=new Uint8Array(12*bitCount*carriers);
  const delays=Uint16Array.from({length:12*carriers},(_,k)=>layer.interleave*(95-(5*(k%carriers))%96));
  let position=0,frames=0,partialSymbols=0,accepted=0,rejected=0,corrected=0,nextPacket=null,packetWarmup=0;
  let previousTmcc,tmccRepairBits=0;
  let best={chunks:[],start:0},run={chunks:[],start:0},stopReason='';
  for(let f=0;f<frameCount+(partialCandidate?1:0);f++){
    if(!isCurrent())return null;
    const start=first+f*frameLength;
    const partial=f===frameCount;
    const symbolCount=partial?trailingSymbols:204;
    let rows;
    try{
      const samples=iq.subarray(2*start,2*(start+symbolCount*period));
      const settings={...r,first:0,residualHz:r.match.offset};
      if(partial){
        if(!matchesCurrentTmcc(samples,settings,previousTmcc))
          throw Error('Sincronismo ou perfil TMCC do quadro parcial divergente.');
      }else{
        const tmcc=recoverTmcc(samples,settings);
        const current=layerBProfile({...r,tmcc});
        if(!current||tmcc.symbol!==0||current.modulation!==layer.modulation||current.rate!==layer.rate||current.interleave!==layer.interleave||
          ((f%2===0)!==(tmcc.sync===r.tmcc.sync)))throw Error('TMCC inválido ou perfil alterado.');
        tmccRepairBits+=tmcc.repairedBits??0;previousTmcc=tmcc;
      }
      rows=await readFrame(r,start,transform,isCurrent,layer.modulation,symbolCount);
    }catch(error){
      stopReason='Quadro '+(f+1)+': '+error.message;
      break;
    }
    if(!rows)return null;
    if(partial)partialSymbols=symbolCount;
    else frames++;
    for(const [s,row] of rows.entries()){
      if(s%16===0){
        await new Promise(resolve=>setTimeout(resolve,0));
        if(!isCurrent())return null;
      }
      const symbol=f*204+s;
      history[symbol%history.length]=row;
      if(symbol<discard)continue;
      for(let k=0;k<row.length;k++,position++){
        bitHistory[position%121]=history[(symbol-delays[k])%history.length][k];
        if(symbol<discard+2)continue;
        // Figs. 3-16 and 3-18 have forward lane delays up to 120. The table 3-9
        // adjustment and receiver alignment together account for two OFDM symbols.
        for(let b=0;b<bitCount;b++)bits[k*bitCount+b]=(bitHistory[(position-120+laneDelay*b)%121]>>>(bitCount-1-b))&1;
      }
      if(symbol<discard+2)continue;
      const output=outer.consume(decoder.readBits(bits),discard);
      packetWarmup+=output.warmup;
      rejected+=output.errors.length;
      for(const packet of output.packets){
        accepted++;corrected+=packet.corrected;
        if(packet.position!==nextPacket){
          if(run.chunks.length>best.chunks.length)best=run;
          run={chunks:[],start:packet.position};
        }
        run.chunks.push(Uint8Array.from(packet.hex.match(/../g),h=>parseInt(h,16)));
        nextPacket=packet.position+204;
      }
    }
  }
  if(run.chunks.length>best.chunks.length)best=run;
  if(!stopReason&&available>frameCount*frameLength)
    stopReason=frameCount===limit?'Limite de 32 quadros por operação.':partialSymbols?
      'Captura parcial: '+partialSymbols+' símbolos finais com perfil TMCC coerente, sem paridade TMCC completa.':
      'Quadro incompleto no fim do recorte: '+trailingSymbols+' de '+tmccCurrentSymbols+' símbolos mínimos.';
  const file=best.chunks.length>=5?new File(best.chunks,'camada-B-'+r.tmccStart+'-byte-'+best.start+'.ts',
    {type:'video/mp2t'}):null;
  return {file,frames,tmccRepairBits,partialSymbols,transportAlignmentSymbols:outer.symbolOffset,discardedSymbols:discard+2,packetWarmup,accepted,rejected,corrected,stopReason,
    exportedPackets:file?best.chunks.length:0,firstByte:file?best.start:null,
    origin:{source:r.source,archiveId:r.capture.archiveId??null,originUtc:r.capture.time??null,
      firstSample:r.tmccStart,endSampleExclusive:r.tmccStart+frames*frameLength+partialSymbols*period,sampleRate:r.rate,
      frequencyHz:Math.round(r.capture.frequency*1e6),selection:r.selection??null,
      mode:r.mode,guard:r.guard,layer,residualHz:r.match.offset}};
}
