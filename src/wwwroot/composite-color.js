export const compositeColorProfiles={
  ntsc:{standard:'525',carrier:3579545,startBurst:5.45,endBurst:7.8,blankStart:8.55,blankEnd:9.2,pal:false},
  pal625:{standard:'625',carrier:4433618.75,startBurst:5.85,endBurst:7.8,blankStart:8.5,blankEnd:9.9,pal:true},
  palM:{standard:'525',carrier:3575611.49,startBurst:6.03,endBurst:8.18,blankStart:8.62,blankEnd:9.2,pal:true},
};

function lowpass(rate,cutoff,taps){
  const coefficients=new Float64Array(taps),middle=(taps-1)/2;
  let sum=0;
  for(let index=0;index<taps;index++){
    const relative=index-middle,x=2*Math.PI*cutoff*relative/rate,phase=2*Math.PI*index/(taps-1);
    const window=.42-.5*Math.cos(phase)+.08*Math.cos(2*phase);
    const value=window*(relative?Math.sin(x)/(Math.PI*relative):2*cutoff/rate);
    coefficients[index]=value;sum+=value;
  }
  for(let index=0;index<taps;index++)coefficients[index]/=sum;
  return coefficients;
}

export function compositeColorDecoder(rate,mode,{hue=0,saturation=100,setup=0,activeStartUs,activeUs}){
  const profile=compositeColorProfiles[mode],perUs=rate/1e6,omega=2*Math.PI*profile.carrier/rate;
  const luma=lowpass(rate,2300000,41),chroma=lowpass(rate,700000,57);
  const sine=new Float64Array(Math.ceil(67*perUs)),cosine=new Float64Array(sine.length);
  for(let index=0;index<sine.length;index++){
    sine[index]=Math.sin(omega*index);
    cosine[index]=Math.cos(omega*index);
  }
  const setupFraction=setup/100,hueRadians=hue*Math.PI/180;

  function readBurst(sample,start){
    const average=(a,b)=>{
      const first=Math.ceil(a*perUs),last=Math.floor(b*perUs);
      let total=0;
      for(let offset=first;offset<last;offset++)total+=sample(start+offset);
      return total/(last-first);
    };
    const blank=average(profile.blankStart,profile.blankEnd),sync=average(1.2,3.5),range=(blank-sync)/.4;
    if(!(range>=25))return null;
    let bSin=0,bCos=0,bPower=0;
    const startBurst=Math.ceil(profile.startBurst*perUs),endBurst=Math.floor(profile.endBurst*perUs);
    for(let offset=startBurst;offset<endBurst;offset++){
      const value=sample(start+offset)-blank;
      bSin+=value*sine[offset];bCos+=value*cosine[offset];bPower+=value*value;
    }
    const length=endBurst-startBurst,burst=Math.hypot(bSin,bCos)*2/length;
    if(burst/range<.065||burst/range>.36||burst*burst*length<1.15*bPower)return null;
    return {start,blank,range,angle:Math.atan2(bCos,bSin)};
  }

  function prepare(sample,lines){
    const bursts=lines.map(start=>readBurst(sample,start));
    if(!profile.pal)return {bursts,firstSign:1};
    let votes=0,count=0;
    for(let index=1;index<bursts.length;index++){
      const a=bursts[index-1],b=bursts[index];
      if(!a||!b)continue;
      const raw=b.angle-a.angle-omega*(b.start-a.start);
      const delta=Math.atan2(Math.sin(raw),Math.cos(raw));
      if(Math.abs(Math.abs(delta)-Math.PI/2)>Math.PI/6)continue;
      votes+=(delta>0?-1:1)*(index%2?-1:1);
      count++;
    }
    return {bursts,firstSign:count>=6&&Math.abs(votes)>=count*.55?Math.sign(votes):0};
  }

  function decodeLine(sample,{bursts,firstSign},row,width,pixels,pixelBase){
    const burst=bursts[row];
    if(!firstSign||!burst)return false;
    const {start,blank,range,angle}=burst;
    const sign=profile.pal?firstSign*(row%2?-1:1):1;
    // PAL alternates the V component and sends a reference at +135° or −135°.
    const phase=angle-(profile.pal?sign*Math.PI*3/4:Math.PI)+hueRadians;
    const rotateI=Math.cos(phase),rotateQ=Math.sin(phase);
    const normalize=1/(range*(1-setupFraction)),saturationGain=saturation/100*2*normalize;
    const black=blank+range*setupFraction;
    for(let column=0;column<width;column++){
      const center=Math.round((activeStartUs+(column+.5)*activeUs/width)*perUs);
      let y=0,u=0,v=0;
      for(let tap=0;tap<luma.length;tap++)y+=sample(start+center+tap-20)*luma[tap];
      for(let tap=0;tap<chroma.length;tap++){
        const index=center+tap-28,value=(sample(start+index)-blank)*chroma[tap];
        u+=value*sine[index];v+=value*cosine[index];
      }
      const originalU=u;
      u=(u*rotateI+v*rotateQ)*saturationGain;
      v=(v*rotateI-originalU*rotateQ)*saturationGain*sign;
      const level=(y-black)*normalize,red=level+v/.877,blue=level+u/.493;
      const green=(level-.299*red-.114*blue)/.587;
      const pixel=pixelBase+column*4;
      pixels[pixel]=255*red;pixels[pixel+1]=255*green;pixels[pixel+2]=255*blue;pixels[pixel+3]=255;
    }
    return true;
  }
  return {prepare,decodeLine};
}
