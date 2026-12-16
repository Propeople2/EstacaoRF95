export const decibelMeterTicks=['−60','−48','−36','−24','−12','0'];
export const dbfsFromPower=power=>Number.isFinite(power)&&power>0?10*Math.log10(power):null;
export const decibelMeterPosition=value=>Number.isFinite(value)?Math.max(0,Math.min(100,(value+60)*100/60)):0;

export function iqMeterPower(iq,first=0,count=2048){
  const end=Math.min(iq.length/2,first+count);
  let power=0,reads=0;
  for(let index=Math.max(0,first);index<end;index++){
    const i=iq[index*2]/128,q=iq[index*2+1]/128;
    power+=i*i+q*q;
    reads++;
  }
  return reads?power/reads:null;
}

export function iaruMeter(dbm,frequencyHz){
  if(!Number.isFinite(dbm)||!Number.isFinite(frequencyHz)||frequencyHz<=0||frequencyHz===30e6)return null;
  const reference=frequencyHz<30e6?-73:-93;
  const difference=dbm-reference;
  return difference>0?{reference,difference,s:9}:{reference,difference,s:Math.max(0,9+difference/6)};
}
