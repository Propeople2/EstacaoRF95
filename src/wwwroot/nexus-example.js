// Local I/Q reference for the 36-bit Nexus thermometer and hygrometer.
export function nexusExample() {
  const samples = [];
  function pulse(count, active) {
    for (let i = 0; i < count; i++) samples.push(active ? (i % 2 ? -75 : 75) : 0, 0);
  }
  function packet(word) {
    pulse(3500, false);
    for (let repeat = 0; repeat < 12; repeat++) {
      for (const bit of BigInt('0x' + word).toString(2).padStart(36, '0')) {
        pulse(125, true);
        pulse(bit === '1' ? 500 : 250, false);
      }
      pulse(125, true);
      pulse(1000, false);
    }
  }
  packet('529fc9f43'); // ID 82, channel 2, -5.5 °C, 67%, battery OK.
  packet('5210d7f00'); // Same ID and channel, thermometer only, 21.5 °C, low battery.
  pulse(3500, false);
  return new Int8Array(samples);
}

// Prologue-TH: seven identical 36-bit PPM rows from the documented wire format.
export function prologueExample(){
  const word='95aafe12a'; // subtype 9, ID 90, channel 3, -3.1 °C, 42 %, battery OK.
  const symbols=BigInt('0x'+word).toString(2).padStart(36,'0');
  const samples=[];
  function append(pairs,active){
    for(let i=0;i<pairs;i++)samples.push(active?(i%2?-75:75):0,0);
  }
  append(4000,false);
  for(let repeat=0;repeat<7;repeat++){
    for(const symbol of symbols){
      append(125,true);
      append(symbol==='1'?1000:500,false);
    }
    append(125,true);append(2250,false);
  }
  append(4000,false);
  return Int8Array.from(samples);
}
