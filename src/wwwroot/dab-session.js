import {dabRate,dabChannelFits} from './dab-channel.js';
import {replayIq} from './session-replay.js';

// Integer milliseconds map exactly onto the 2.048 MHz clock.
// Keep a millisecond on either side of each cut for the centered FIR.
export async function sessionDab({index,firstSample,parts,offsetHz=0},open,prepare,signal,progress){
  const {rate,storedPairs}=index,ms=rate/1000;
  const count=Math.min(storedPairs-firstSample,60*rate);
  if(!dabChannelFits(rate,0)||!Number.isInteger(ms)||!Number.isSafeInteger(count)||count<192*ms)
    throw Error('DAB precisa de pelo menos 192 ms, de 2,048 a 20 MS/s em passos de 1 kS/s.');
  if(!Number.isSafeInteger(offsetHz)||!dabChannelFits(rate,offsetHz))
    throw Error('O canal DAB precisa caber na faixa gravada.');
  const data=new Uint8Array(2*ms*544),chunks=[];
  let left=0,used=0,done=0;
  const flush=async last=>{
    const n=last?used-left:350*ms;
    const block=data.slice(0,2*(left+n+(last?0:ms)));
    const output=rate===dabRate&&!offsetHz?block:await prepare({job:'prepare',input:block,rate,offsetHz,streamStart:done-left});
    signal.throwIfAborted();
    const start=left?2048:0,length=Math.floor(n*dabRate/rate);
    if(output.length<2*(start+length))throw Error('Bloco DAB incompleto.');
    chunks.push(new Blob([output.subarray(start*2,(start+length)*2)]));
    done+=n;progress(done/rate,count/rate);
    if(!last){
      const skip=left+n-ms;
      data.copyWithin(0,skip*2,used*2);used-=skip;left=ms;
    }
  };
  reading:for(const part of parts)for await(const iq of replayIq([part],open,1048576,signal)){
    let pos=0;
    while(pos<iq.length){
      const take=Math.min(iq.length/2-pos/2,count-done-used+left,543*ms+left-used);
      for(let i=0;i<take*2;i++)data[2*used+i]=iq[pos+i]+128;
      used+=take;pos+=take*2;
      if(done+used-left===count)break reading;
      if(used-left===543*ms)await flush(false);
    }
  }
  if(done+used-left!==count)throw Error('Sessão DAB incompleta.');
  await flush(true);
  return {blob:new Blob(chunks),count};
}
