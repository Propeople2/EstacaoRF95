export const audioAgcModes={off:'Desligado',fast:'Rápido',medium:'Médio',slow:'Lento'};
export const audioAgcTiming={fast:[5,140],medium:[15,400],slow:[45,1000]};
const target=10**(-18/10);

export function validAgcTiming(attack,release){
  return Number.isInteger(attack)&&attack>=1&&attack<=250&&Number.isInteger(release)&&release>=20&&release<=5000;
}
export function createAudioAgc(sampleRate,mode,override){
  if(!Object.hasOwn(audioAgcTiming,mode))return null;
  const [attackMs,releaseMs]=validAgcTiming(override?.attack,override?.release)?
    [override.attack,override.release]:audioAgcTiming[mode];
  const attack=1-Math.exp(-1000/(attackMs*sampleRate));
  const release=1-Math.exp(-1000/(releaseMs*sampleRate));
  let power=target,gain=1;

  function update(left,right,open){
    if(open){
      const current=right===null?left*left:(left*left+right*right)/2;
      power+=(current-power)*(current>power?attack:release);
      gain=Math.max(.25,Math.min(8,Math.sqrt(target/Math.max(power,1e-8))));
    }
    return gain;
  }

  return {update,get decibels(){return 20*Math.log10(gain);}};
}
