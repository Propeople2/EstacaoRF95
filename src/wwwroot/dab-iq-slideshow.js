import {dabMode1FrameSamples as frame,dabMode1PayloadSamples as payload,dabMscServices,extractMsc,inspectDabIq} from './dab-iq.js';

export const maxDabSlideshowSamples=60*2048000;
const warmup=4,cifCycle=5000;
const sameService=(a,b,kind)=>b&&['id','sid','channel','startCU','sizeCU','level','option','tableIndex','plus',
  'slideshowType','address','scheme'].every(key=>a[key]===b[key])&&
  (kind!=='spi-pad'||JSON.stringify(a.spiPad)===JSON.stringify(b.spiPad));

// Mode I deinterleaving has a 16-CIF history. The four overlapping RF
// frames prime that history, without contributing duplicate MSC bytes.
export async function extractDabSlideshowMsc(blob,info,id,kind,blockFrames=32){
  if(!Number.isInteger(blockFrames)||blockFrames<=warmup||blockFrames>32||
    blob.size%2||blob.size/2>maxDabSlideshowSamples)throw Error('Trecho contínuo DAB inválido.');
  const service=dabMscServices(info,kind).find(item=>item.id===id);
  const reference=info.cifContinuity?.first;
  if(!service||!reference)throw Error('A leitura contínua requer serviço e contador CIF identificados.');
  const parts=[];
  let frameSize=0,cifs=0,blockCount=0;
  const available=1+Math.floor((blob.size/2-info.first-payload)/frame);
  for(let index=0;available-index>warmup;index+=blockFrames-warmup){
    const count=Math.min(blockFrames,available-index),start=info.first+index*frame;
    const end=start+(count-1)*frame+payload;
    const bytes=new Uint8Array(await blob.slice(start*2,end*2).arrayBuffer());
    const block=inspectDabIq(bytes,{first:0,shift:info.shift});
    const anchor=block.cifContinuity.first;
    const expected=anchor&&(reference.count+4*(index+anchor.frameIndex-reference.frameIndex)+cifCycle)%cifCycle;
    if(!anchor||anchor.ensemble!==reference.ensemble||anchor.count!==expected)
      throw Error('Descontinuidade do ensemble ou do contador CIF na leitura longa.');
    if(!sameService(service,dabMscServices(block,kind).find(item=>item.id===id),kind))
      throw Error('O serviço DAB mudou ou deixou de ser anunciado na leitura longa.');
    const msc=extractMsc(bytes,block,id,kind,1);
    if(msc.cifs!==count*4||frameSize&&msc.frameSize!==frameSize)
      throw Error('Intervalo MSC descontínuo na leitura longa.');
    frameSize=msc.frameSize;cifs+=msc.data.length/frameSize;blockCount++;
    parts.push(msc.data);
  }
  if(cifs<5)throw Error('Trecho MSC insuficiente após preenchimento do desentrelaçador.');
  const data=new Uint8Array(frameSize*cifs);
  let offset=0;
  for(const part of parts){data.set(part,offset);offset+=part.length;}
  return {data,frameSize,blockCount};
}
