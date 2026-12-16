const channels=(numbers,base)=>numbers.map(number=>({number,center:base+number*5,width:20}));
export const wifiPlans={
  '24':{label:'2,4 GHz',range:[2400,2485],channels:channels(Array.from({length:13},(_,i)=>i+1),2407)},
  '5':{label:'5 GHz',range:[5170,5895],channels:channels([
    36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165
  ],5000)},
  '6':{label:'6 GHz · até 6.000 MHz',range:[5945,6000],channels:channels([1,5,9],5950)}
};

export function wifiChannelNumber(khz){
  if(khz===2_484_000)return 14;
  if(khz===5_935_000)return 2;
  const base=khz>=2_412_000&&khz<=2_472_000?2_407_000:
    khz>=4_910_000&&khz<=4_980_000?4_000_000:
    khz>=5_005_000&&khz<=5_925_000?5_000_000:
    khz>=5_955_000&&khz<=7_115_000?5_950_000:null;
  const channel=base===null?null:(khz-base)/5000;
  return Number.isInteger(channel)?channel:null;
}

export function channelOccupancy(plan,sweep,threshold){
  return plan.channels.map(channel=>{
    const min=channel.center-channel.width/2,max=channel.center+channel.width/2;
    const length=sweep.frames.find(frame=>frame.length)?.length??0;
    const binWidth=length?(sweep.end-sweep.start)/length:0;
    const observed=new Set();
    let passes=0,active=0,peak=null;
    if(binWidth>0){
      const start=Math.max(0,Math.floor((min-sweep.start)/binWidth));
      const end=Math.min(length,Math.ceil((max-sweep.start)/binWidth));
      for(const frame of sweep.frames){
        if(frame.length!==length)continue;
        let passPeak=null;
        for(let bin=start;bin<end;bin++){
          const center=sweep.start+(bin+.5)*binWidth;
          const value=frame[bin];
          if(center<min||center>=max||!Number.isFinite(value))continue;
          observed.add(bin);
          passPeak=Math.max(passPeak??-Infinity,value);
        }
        if(passPeak===null)continue;
        passes++;
        if(passPeak>=threshold)active++;
        peak=Math.max(peak??-Infinity,passPeak);
      }
    }
    const intersection=Math.max(0,Math.min(max,sweep.end)-Math.max(min,sweep.start));
    const coverage=Math.min(intersection,observed.size*binWidth)/channel.width;
    return {...channel,passes,active,peak,coverage,detection:passes?active/passes:null};
  });
}
