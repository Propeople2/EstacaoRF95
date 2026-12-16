import {inspectOfdmPrefix} from './ofdm-prefix.js';
import {OuterQpsk} from './tv-outer.js';
import {ChannelViterbi} from './tv-channel-half.js';
import {matchesCurrentTmcc,recoverTmcc,tmccCurrentSymbols} from './tv-tmcc.js';
import {measurePilotGrid} from './tv-pilot-grid.js';
import {mode2Permutation} from './tv-mode2-permutation.js';
import {mode3Permutation} from './tv-mode3-permutation.js';
import {frameTransform,prefixCoherent} from './tv-ofdm-transform.js';

// ARIB STD-B31 table 3-15. Positions of AC1, AC2 and TMCC in the centre segment.
const centralControl={
  1:new Set([35,49,79]),
  2:new Set([98,101,118,136,23,178]),
  3:new Set([7,89,206,209,226,244,377,407,101,131,286,349])
};

// Four OFDM symbols cover every scattered-pilot position once.
export function extractLayerA(iq,r,equalize=false,symbolCount=equalize?204:4){
  const layer=r.tmcc?.layers.find(l=>l.name==='A');
  if(!Object.hasOwn(centralControl,r.mode)||!r.tmcc?.partial||layer?.segments!==1||layer.modulation!=='QPSK')
    throw Error('A extração requer modo 1, 2 ou 3 e camada A parcial QPSK de um segmento.');
  const first=r.tmccStart-(r.capture.firstSample??0),period=r.size+r.prefix;
  const residualHz=r.match.offset;
  if(first<0||iq.length/2-first<symbolCount*period)throw Error('Quadro incompleto para equalização.');
  const grid=measurePilotGrid(iq,{...r,first,residualHz});
  if(!grid.confirmed||grid.phase!==0)throw Error('Pilotos da camada A incompatíveis com o início do quadro TMCC.');
  const scale=2**(r.mode-1),halfSegment=54*scale,control=centralControl[r.mode];
  const transform=frameTransform(r.size),step=-2*Math.PI*residualHz/r.rate;
  const carriers=[];
  for(let symbol=0;symbol<symbolCount;symbol++){
    const offset=first+symbol*period+r.prefix;
    if(symbolCount<204&&equalize&&!prefixCoherent(iq,offset-r.prefix,r.size,r.prefix,-step*r.size))
      throw Error('Fronteira OFDM inválida no símbolo '+symbol+' do quadro parcial 1seg.');
    const row=[];
    const spectrum=transform(iq,offset,first,step);
    for(let bin=-halfSegment;bin<halfSegment;bin++){
      const position=bin+halfSegment,pilot=position%12===3*(symbol%4);
      if((pilot&&!equalize)||control.has(position))continue;
      const [i,q]=spectrum(bin);
      row.push({symbol,bin,i,q,pilot});
    }
    if(equalize)correctChannel(row,symbol,scale);
    for(const {pilot,...carrier} of row)if(!pilot)carriers.push(carrier);
  }
  return {source:r.source,firstSample:r.tmccStart,sampleRate:r.rate,equalized:equalize,layer,order:'frequência física crescente',carriers};
}

// ISDB-T scattered pilot amplitude and polarity, indexed from the first active carrier.
const polarity=new Float64Array(3024);
let register=2047;
for(let k=0;k<polarity.length;k++){
  polarity[k]=(register&1)?-4/3:4/3;
  register=(register>>>1)|(((register^(register>>>2))&1)<<10);
}
function correctChannel(row,symbol,scale){
  const pilots=row.filter(v=>v.pilot).map(v=>{
    const p=polarity[v.bin+702*scale];
    return {bin:v.bin,x:v.i/p,y:v.q/p};
  });
  const median=pilots.map(v=>Math.hypot(v.x,v.y)).sort((a,b)=>a-b)[Math.floor(pilots.length/2)];
  const invalid=()=>{throw Error('Referência de piloto inválida no símbolo '+symbol+'.');};
  if(!(median>1e-8))invalid();
  for(let j=0;j<pilots.length;j++){
    const p=pilots[j],next=pilots[j+1];
    if(Math.hypot(p.x,p.y)<median*.2)invalid();
    if(next && Math.hypot(next.x-p.x,next.y-p.y)>median*.85)invalid();
  }
  for(const v of row){
    if(v.pilot)continue;
    const j=Math.max(0,Math.min(pilots.length-2,Math.floor((v.bin-pilots[0].bin)/12)));
    const left=pilots[j],right=pilots[j+1];
    const t=Math.max(0,Math.min(1,(v.bin-left.bin)/12));
    const x=left.x+t*(right.x-left.x),y=left.y+t*(right.y-left.y),power=x*x+y*y;
    const i=v.i,q=v.q;
    v.i=(i*x+q*y)/power;v.q=(q*x-i*y)/power;
  }
}
// Mode 1, partial reception: segment zero has no rotation or intersegment shuffle.
// Logical carrier -> transmitted position within the 96 data carriers.
export const transmittedPosition=[
  80,93,63,92,94,55,17,81,6,51,9,85,89,65,52,15,73,66,46,71,12,70,18,13,
  95,34,1,38,78,59,91,64,0,28,11,4,45,35,16,7,48,22,23,77,56,19,8,36,
  39,61,21,3,26,69,67,20,74,86,72,25,31,5,49,42,54,87,43,60,29,2,76,84,
  83,40,14,79,27,57,44,37,30,68,47,88,75,41,90,10,33,32,62,50,58,82,53,24
];
const carrierPermutations={1:transmittedPosition,2:mode2Permutation,3:mode3Permutation};
// Search near the predicted next frame only. Require both CP timing and the
// expected alternating TMCC before changing sample coordinates.
function nextFrameShift(iq,r,origin,expected,index){
  const period=r.size+r.prefix,frame=204*period;
  const left=expected-origin-Math.floor(period/2);
  if(left<0||left+frame>iq.length/2)return 0;
  const probe=iq.subarray(2*left,2*(left+20*period));
  const cp=inspectOfdmPrefix({iq:probe,rate:r.rate,firstSample:left},r.size,r.prefix);
  if(!cp)return 0;
  const shift=cp.firstSample+origin-expected;
  if(Math.abs(shift)<=4||cp.firstSample+frame>iq.length/2)return 0;
  const tmcc=recoverTmcc(iq.subarray(2*cp.firstSample,2*(cp.firstSample+frame)),
    {...r,first:0,residualHz:r.match.offset});
  return tmcc&&((index%2===0)===(tmcc.sync===r.tmcc.sync))?shift:0;
}
export async function sequenceLayerA(r,isCurrent,temporal=false,channel=false,outer=false,transport=false){
  const iq=r.capture.iq,origin=r.capture.firstSample??0;
  const period=r.size+r.prefix,frameLength=204*period,end=origin+iq.length/2;
  const permutation=carrierPermutations[r.mode];
  if(!permutation)throw Error('Modo OFDM incompatível com a sequência 1seg.');
  const carriersPerSymbol=permutation.length,scale=carriersPerSymbol/96;
  const runs=[];let run=null;
  const parts=[],write=obj=>!transport&&parts.push(JSON.stringify(obj)+'\n');
  write({type:'header',source:r.source,firstSample:r.tmccStart,sampleRate:r.rate,mode:r.mode,
    frameLength,temporal,channel,outer,order:outer?'Pacotes de 188 bytes em hexadecimal, posição em bytes de saída do desentrelaçador desde o quadro TMCC inicial':channel?'Bytes de canal em hexadecimal, MSB primeiro; firstBit relativo ao início do trecho temporal contínuo':temporal?'Saída temporal: índice OFDM de recepção, I/Q por portadora e decisões de sinal I,Q (negativo=1)':'204 símbolos × '+carriersPerSymbol+' portadoras em ordem lógica; pares [I,Q] equalizados'});
  let recovered=0,gaps=0,history=null,emitted=0,totalBytes=0,totalPackets=0,rejected=0;
  const adjustments=[];let next=r.tmccStart,previousTmcc=null,tail=null;
  for(let index=0;next<end;index++){
    const start=next;
    await new Promise(resolve=>setTimeout(resolve,0));
    if(!isCurrent())throw Error('A captura mudou durante a extração.');
    const shift=nextFrameShift(iq,r,origin,start+frameLength,index+1);
    next=start+frameLength+shift;
    let stop=Math.min(next,end);
    const partial=stop-start<frameLength;
    const symbolCount=partial?Math.floor((stop-start)/period):204;
    if(partial){
      stop=start+symbolCount*period;
      tail={symbols:symbolCount,accepted:false,endSampleExclusive:stop,reason:''};
    }
    if(shift)adjustments.push({index:index+1,firstSample:next,shift});
    try{
      if(shift)throw Error('Fronteira seguinte recuperada com deslocamento de '+shift+' amostras.');
      const offset=start-origin;
      const samples=iq.subarray(2*offset,2*(stop-origin)),settings={...r,first:0,residualHz:r.match.offset};
      let tmcc;
      if(partial){
        if(r.mode===1)throw Error('Fim de arquivo com quadro incompleto.');
        if(symbolCount<tmccCurrentSymbols)throw Error('Quadro parcial 1seg: '+symbolCount+
          ' símbolos completos. O perfil TMCC atual requer '+tmccCurrentSymbols+'.');
        if(!previousTmcc)throw Error('Quadro parcial 1seg sem quadro anterior com paridade TMCC válida.');
        if(!matchesCurrentTmcc(samples,settings,previousTmcc))
          throw Error('Sincronismo ou perfil TMCC do quadro parcial 1seg divergente.');
        tmcc=previousTmcc;
      }else{
        tmcc=recoverTmcc(samples,settings);
        if(!tmcc||tmcc.symbol!==0)throw Error('Sincronismo ou paridade TMCC inválidos.');
        if((index%2===0)!==(tmcc.sync===r.tmcc.sync))throw Error('Alternância TMCC incompatível.');
        previousTmcc=tmcc;
      }
      const {layer,carriers}=extractLayerA(iq,{...r,tmcc,tmccStart:start},true,symbolCount);
      const symbols=[];
      for(let j=0;j<symbolCount;j++){
        symbols.push(permutation.map(k=>{
          const carrier=carriers[j*carriersPerSymbol+k];return [carrier.i,carrier.q];
        }));
      }
      if(temporal){
        const key=JSON.stringify(layer),depth=95*layer.interleave;
        // ARIB STD-B31 table 3-12 aligns the mode 2 and 3 delays to whole frames.
        const warmup=r.mode===1?depth:204*Math.ceil(depth/204);
        if(channel&&!['1/2','2/3','3/4','5/6','7/8'].includes(layer.rate))throw Error('Taxa TMCC '+layer.rate+' ainda sem decodificador de canal.');
        if(history?.key!==key)run=null;
        if(history?.key!==key)history={key,rows:new Array(depth+1),seen:0,outer:outer?new OuterQpsk(layer.rate,scale):null,decoder:channel?new ChannelViterbi(layer.rate):null,firstRxSymbol:null};
        const output=[];
        for(let j=0;j<symbols.length;j++){
          const t=history.seen++;
          history.rows[t%(depth+1)]=symbols[j];
          if(t<warmup)continue;
          const values=symbols[j].map((_,k)=>{
            const delay=layer.interleave*(95-(5*k)%96);
            return history.rows[(t-delay)%(depth+1)][k];
          });
          const signBits=values.map(([i,q])=>(i<0?'1':'0')+(q<0?'1':'0')).join('');
          output.push({rxSymbol:index*204+j,values,signBits});
        }
        emitted+=output.length;
        if(channel){
          if(history.firstRxSymbol===null&&output.length)history.firstRxSymbol=output[0].rxSymbol;
          // Table 3-9 adds transmitter padding so the QPSK delay totals two symbols.
          const bytes=history.decoder.read(output,r.mode===1?120:2*carriersPerSymbol);totalBytes+=bytes.byteCount;
          if(outer){
            const data=history.outer.consume(bytes,history.firstRxSymbol);
            totalPackets+=data.packets.length;rejected+=data.errors.length;
            if(transport)for(const packet of data.packets){
              if(!run||packet.position!==run.stop){
                run={start:packet.position,stop:packet.position,chunks:[]};runs.push(run);
              }
              run.chunks.push(Uint8Array.from(packet.hex.match(/../g),h=>parseInt(h,16)));
              run.stop+=204;
            }
            write({type:'transport',index,start,stop,layer,partial,alignmentSymbols:history.outer.symbolOffset,...data});
          }else write({type:'channel',index,start,stop,layer,partial,warmupSymbols:symbolCount-output.length,
            firstRxSymbol:history.firstRxSymbol,bitDelayCarriers:120,traceback:32,...bytes});
        }else write({type:'frame',index,start,stop,layer,partial,depth,warmupSymbols:symbolCount-output.length,output});
      }else write({type:'frame',index,start,stop,layer,partial,sync:partial?null:tmcc.sync,symbols});
      if(partial){
        tail.accepted=true;
        tail.reason='Captura parcial: '+symbolCount+' símbolos finais com perfil coerente, sem paridade TMCC completa.';
      }else recovered++;
    }catch(error){
      history=null;run=null;previousTmcc=null;
      if(partial)tail.reason=error.message;
      write({type:'gap',index,start,stop,reason:error.message});gaps++;
    }
  }
  const segments=runs.map(({start,stop,chunks})=>({start,stop,file:new File(chunks,'1seg-'+r.tmccStart+'-byte-'+start+'.ts',{type:'video/mp2t'})}));
  return {segments,adjustments,tail,file:new Blob(parts,{type:'application/x-ndjson'}),recovered,gaps,emitted,totalBytes,totalPackets,rejected};
}
