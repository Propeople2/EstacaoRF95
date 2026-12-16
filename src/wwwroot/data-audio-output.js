export const dataAudioModes={
  SSB:['USB','LSB'],
  AM:['AM','SAM','DSB'],
  FM:['FM','WFM'],
  DATA:['USB','LSB'],
  RTTY:['USB','LSB'],
  CW:['CW','CW-R']
};

export function validDataAudioProfile(profile){
  return ['main','sub'].includes(profile?.source)&&
    Number.isInteger(profile.level)&&profile.level>=0&&profile.level<=100;
}

export function readDataAudioProfiles(saved){
  return Object.fromEntries(Object.keys(dataAudioModes).map(mode=>[mode,
    validDataAudioProfile(saved?.[mode])?{source:saved[mode].source,level:saved[mode].level}:
      {source:'main',level:50}
  ]));
}

export function scaleDataAudio(audio,level){
  // 50 is unity gain in the Estação's file output.
  return {sampleRate:audio.sampleRate,audio:Float32Array.from(audio.audio,value=>value*level/50)};
}
