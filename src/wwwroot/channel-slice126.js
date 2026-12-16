// Three cascaded boxcars, evaluated in blocks. Each input contributes to just
// three successive output samples. No wideband floating point I/Q copy needed.
function translate(iq,angle,stride,count,pad){
  const data=new Float32Array(2*(count+2*pad+2));
  const c=Math.cos(angle),s=Math.sin(angle);
  let x=1,y=0;
  const triangle=n=>n<0?0:(n+1)*(n+2)/2;
  const w=new Float64Array(4*stride);
  for(let n=0;n<3*stride;n++)
    w[n]=(triangle(n)-3*triangle(n-stride)+3*triangle(n-2*stride))/(stride**3);
  let at=2*pad,phase=Math.floor(1.5*(stride-1));
  let i0=0,q0=0,i1=0,q1=0,i2=0,q2=0;
  for(let n=0;n<iq.length;n+=2){
    const i=iq[n]*x-iq[n+1]*y,q=iq[n]*y+iq[n+1]*x;
    const next=x*c-y*s;
    y=y*c+x*s;x=next;
    const a=w[phase],b=w[phase+stride],d=w[phase+2*stride];
    i0+=i*a;q0+=q*a;i1+=i*b;q1+=q*b;i2+=i*d;q2+=q*d;
    if(--phase<0){
      data[at++]=i0;data[at++]=q0;
      i0=i1;q0=q1;i1=i2;q1=q2;i2=q2=0;
      phase=stride-1;
    }
  }
  if(at<2*(pad+count)){data[at++]=i0;data[at++]=q0;}
  if(at<2*(pad+count)){data[at++]=i1;data[at]=q1;}
  return data;
}

// Symmetric Blackman-windowed sinc. Only compute retained samples.
function kernel(radius,cutoff){
  const w=new Float64Array(radius+1);
  let sum=w[0]=2*cutoff;
  for(let j=1;j<=radius;j++){
    const a=Math.PI*j/radius;
    w[j]=Math.sin(2*cutoff*Math.PI*j)/(Math.PI*j)*(.42+.5*Math.cos(a)+.08*Math.cos(2*a));
    sum+=2*w[j];
  }
  for(let j=0;j<=radius;j++)w[j]/=sum;
  return w;
}

// Signed interleaved CI8. Frequencies in MHz, full RF width and rates in Hz.
export function isolate126(capture,targetMHz,widthHz){
  const {iq,frequency,rate}=capture??{};
  if(!(iq instanceof Int8Array)||!iq.length||iq.length%2||
     ![frequency,rate,targetMHz,widthHz].every(Number.isFinite)||rate<=0||widthHz<=0)return null;
  const offset=(frequency-targetMHz)*1e6;
  if(Math.abs(offset)+widthHz/2>rate/2+1e-6)return null;
  const minimum=Math.max(widthHz>=100000?192000:48000,widthHz*1.8);
  const first=Math.max(1,Math.min(4096,Math.floor(rate/(minimum*3))));
  const intermediate=rate/first;
  const step=Math.max(1,Math.floor(intermediate/minimum));
  const count=Math.ceil(iq.length/(2*first));
  const radius=Math.min(512,Math.ceil(6*intermediate/widthHz));
  const w=kernel(radius,widthHz/(2*intermediate));
  const data=translate(iq,2*Math.PI*offset/rate,first,count,radius);
  const out=new Int8Array(2*Math.ceil(count/step));
  for(let n=0,p=2*radius;n<out.length;p+=2*step){
    let i=data[p]*w[0],q=data[p+1]*w[0];
    for(let j=1;j<=radius;j++){
      i+=(data[p-2*j]+data[p+2*j])*w[j];
      q+=(data[p+1-2*j]+data[p+1+2*j])*w[j];
    }
    out[n++]=Math.max(-128,Math.min(127,Math.round(i)));
    out[n++]=Math.max(-128,Math.min(127,Math.round(q)));
  }
  return {iq:out,frequency:targetMHz,rate:intermediate/step};
}
