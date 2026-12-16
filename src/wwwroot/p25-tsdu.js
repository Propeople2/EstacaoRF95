import {p25ControlValid,summarizeP25Control} from './p25-control.js';

const stateWords=[
  [2,12,1,15],[14,0,13,3],[9,7,10,4],[5,11,6,8]
];
const columnStart=[0,13,25,37];
const hamming=[0,1,1,2,1,2,2,3,1,2,2,3,2,3,3,4];

function decodeTrellis(wire){
  const states=4,length=49,previous=new Uint8Array(length*states);
  let score=[0,Infinity,Infinity,Infinity];
  for(let time=0;time<length;time++){
    const word=(columnStart[time%4]+Math.floor(time/4))*2;
    const observed=(wire[word]<<2)|wire[word+1];
    const next=[Infinity,Infinity,Infinity,Infinity];
    for(let from=0;from<states;from++){
      for(let to=0;to<states;to++){
        const distance=score[from]+hamming[observed^stateWords[from][to]];
        if(distance>=next[to])continue;
        next[to]=distance;previous[time*states+to]=from;
      }
    }
    score=next;
  }
  const bytes=new Uint8Array(12);
  let state=0;
  for(let time=length-1;time>=0;time--){
    if(time<48)bytes[time>>2]|=state<<(6-2*(time%4));
    state=previous[time*states+state];
  }
  return {bytes,trellisDistance:score[0]};
}

export function readP25Tsdu(readSymbol,{statusSymbols=true}={}){
  let symbol=statusSymbols?57:56,rejected=0,truncated=0;
  const blocks=[];
  for(let block=0;block<3;block++){
    const wire=new Uint8Array(98);
    let first=null;
    for(let n=0;n<wire.length;n++,symbol++){
      if(statusSymbols&&symbol%36===35)symbol++;
      first??=symbol;
      const value=readSymbol(symbol);
      if(value===null){
        if(n||block===0)truncated++;
        return {blocks,rejected,truncated};
      }
      wire[n]=value;
    }
    const decoded=decodeTrellis(wire);
    if(!p25ControlValid(decoded.bytes)){rejected++;continue;}
    blocks.push({...decoded,block,firstSymbol:first});
    if(decoded.bytes[0]&128)break;
  }
  return {blocks,rejected,truncated};
}

export function summarizeP25Tsdu(units){
  let rejected=0,truncated=0,index=0;
  const blocks=[];
  for(const {payload,frame,origin} of units){
    rejected+=payload.rejected;truncated+=payload.truncated;
    for(const {firstSymbol,...block} of payload.blocks)
      blocks.push({...block,nac:frame.nac,index:index++,firstSymbol,...origin(firstSymbol)});
  }
  return summarizeP25Control(blocks,{rejected,truncated});
}
