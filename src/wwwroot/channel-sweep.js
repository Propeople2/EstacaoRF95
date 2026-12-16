import {simulateChannel} from './channel-lab.js';

export function channelSweepPlan(options){
  const {from,to,step,runs,seed,frameSize}=options;
  const values=[from,to,step].every(Number.isFinite)&&from>=-15&&to<=40&&from<=to&&step>=.5&&step<=20;
  const levels=Math.floor((to-from)/step+1e-8)+1;
  if(!values||![runs,seed,frameSize].every(Number.isInteger)||runs<1||runs>6||seed<1||seed>32767||
    frameSize<16||frameSize>256||frameSize>options.channel.count||levels>24)
    throw new Error('Use até 24 níveis, 6 repetições por nível e um quadro que caiba no ensaio.');
  return Array.from({length:levels},(_,index)=>Number((from+index*step).toFixed(6)));
}

export function evaluateChannelSweep(options,progress=()=>{}){
  const levels=channelSweepPlan(options);
  const {channel,runs,frameSize,seed}=options;
  const count=Math.floor(channel.count/frameSize)*frameSize;
  const rows=[];
  for(const snr of levels){
    const sum={bits:0,errors:0,frames:0,failedFrames:0,erasedFrames:0,errorEnergy:0,referenceEnergy:0,clips:0};
    for(let run=0;run<runs;run++){
      const trial=simulateChannel(0,{...channel,count,snr,seed:(seed-1+run*9973)%32767+1,frameSize});
      for(const key of Object.keys(sum))sum[key]+=trial[key];
    }
    const {errorEnergy,referenceEnergy,...counts}=sum;
    const row={snr,...counts,ber:sum.errors/sum.bits,per:(sum.failedFrames+sum.erasedFrames)/sum.frames,
      evm:referenceEnergy?Math.sqrt(errorEnergy/referenceEnergy):null};
    rows.push(row);
    progress(row,rows.length,levels.length);
  }
  return {channel:{...channel,count},runs,seed,frameSize,rows};
}
