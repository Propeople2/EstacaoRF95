import {channelFilterDb,clamp,fmt} from './signal.js';

const drawings = new WeakMap();
globalThis.document?.addEventListener?.('rf95-language',()=>{
  for(const id of ['panorama','waterfall','radioFall'])refresh(document.getElementById(id));
});
const chartProjection95=new WeakMap();
export function chartPoint95(canvas,clientX,clientY){
  const params=chartProjection95.get(canvas);
  if(!params)return null;
  const {longitude,latitude,longitudeScale,latitudeScale,w,h}=params;
  const box=canvas.getBoundingClientRect();
  if(!box.width||!box.height)return null;
  const x=(clientX-box.left)*w/box.width,y=(clientY-box.top)*h/box.height;
  const lat=latitude+(h*.52-y)/latitudeScale,lon=longitude+(x-w*.5)/longitudeScale;
  if(x<0||x>w||y<0||y>h||Math.abs(lat)>90||!Number.isFinite(lat+lon))return null;
  return {latitude:lat,longitude:((lon+540)%360)-180};
}
const canvasObserver = new ResizeObserver(entries => {
  for (const {target} of entries) refresh(target);
});
export function bind(canvas, draw) {
  if (!drawings.has(canvas)) canvasObserver.observe(canvas);
  drawings.set(canvas, draw);
  refresh(canvas);
}
export function release(container) {
  for (const canvas of container.querySelectorAll('canvas')) {
    canvasObserver.unobserve(canvas);
    drawings.delete(canvas);
  }
}
export function refresh(canvas) {
  if (!canvas) return;
  const draw = drawings.get(canvas);
  const {width,height} = canvas.getBoundingClientRect();
  if (!draw || width < 2 || height < 2) return;
  const pixelRatio = Math.min(devicePixelRatio, 2);
  const w=Math.round(width*pixelRatio), h=Math.round(height*pixelRatio);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const context = canvas.getContext('2d');
  context.setTransform(pixelRatio,0,0,pixelRatio,0,0);
  context.clearRect(0,0,width,height);
  draw(context,width,height);
}
const cyan='#53efcf', amber='#ffbe53';
const plotBox = (w,h) => ({x:Math.min(54,w*.18), y:15, w:Math.max(2,w-67), h:Math.max(2,h-44)});
function framedPlotBox(w,h){
  const plot=plotBox(w,h),inset=Math.min(h*.12,12+h*.035),edge=w*.018;
  return {x:plot.x+edge,y:plot.y+inset,w:Math.max(2,plot.w-edge*2),h:Math.max(2,plot.h-inset*2),inset:true};
}
function line(g, points, color, width=1) {
  g.beginPath(); g.strokeStyle=color; g.lineWidth=width;
  let first=true;
  for (const point of points) {
    if (!point) { first=true; continue; }
    if (first) {g.moveTo(...point);first=false} else g.lineTo(...point);
  }
  g.stroke();
}
function label(g,text,x,y,color='#9fc2bb',align='left',size=12) {
  const scale=innerWidth>=2500 ? 1.35 : 1;
  g.font=(size*scale)+'px Consolas, monospace';g.fillStyle=color;g.textAlign=align;g.fillText(text,x,y);
}
function grid(g,w,h,leftLabel,bottomLabel,p=plotBox(w,h),background=null,paper=false) {
  if(background?.naturalWidth)g.drawImage(background,0,0,w,h);
  else {g.fillStyle=paper?'#f2e6cd':'#07191a';g.fillRect(0,0,w,h);}
  for (let i=0;i<=8;i++) {
    const x=p.x+p.w*i/8;
    line(g,[[x,p.y],[x,p.y+p.h]],paper?'#ad8e6b':'#22413d',.7);
    if (bottomLabel && (w>430 || i%2===0))
      label(g,bottomLabel(i/8),i===8&&!p.inset?w-4:x,p.y+p.h+17,paper?'#382d25':'#aececa',i===8?'right':'center',11);
  }
  for (let i=0;i<=5;i++) {
    const y=p.y+p.h*i/5;
    line(g,[[p.x,y],[p.x+p.w,y]],paper?'#ad8e6b':'#25453c',.65);
  }
  if(leftLabel){
    const intervals=Math.min(5,Math.floor(p.h/(innerWidth>=2500?20:15)));
    for(let tick=0;tick<=intervals;tick++){
      const ratio=intervals?tick/intervals:.5;
      label(g,leftLabel(ratio),p.x-6,p.y+p.h*ratio+4,paper?'#382d25':'#afccc4','right',11);
    }
  }
  return p;
}
export function filterResponse(g,w,h,{filter,reference,span}){
  const p=grid(g,w,h,ratio=>fmt(-40*ratio,0),ratio=>fmt((2*ratio-1)*span/1000,span>=20000?0:1));
  const x=hz=>p.x+p.w*(hz/span+1)/2;
  const y=db=>p.y+p.h*clamp(-db/40,0,1);
  g.setLineDash([3,3]);
  line(g,[[p.x,y(-3)],[p.x+p.w,y(-3)]],'#b08e566f');
  line(g,[[x(0),p.y],[x(0),p.y+p.h]],'#75978d');
  g.setLineDash([]);
  if(filter.enabled){
    const left=x(filter.lower),right=x(filter.upper);
    g.fillStyle='#6cd2ad16';g.fillRect(left,p.y,right-left,p.h);
    for(const offset of [filter.lower,filter.upper])line(g,[[x(offset),p.y],[x(offset),p.y+p.h]],'#4eaa906d');
  }
  const trace=response=>Array.from({length:257},(_,index)=>{
    const hz=(index/128-1)*span,level=channelFilterDb(response,hz);
    return level===null?null:[x(hz),y(level)];
  });
  if(reference)line(g,trace(reference),'#60cbb5',1.1);
  line(g,trace(filter),amber,1.8);
}
export function spectrum(g,w,h,{data,start,end,center,tuned,channel,edges,maximum,reference,threshold,markers=[],bands=[],overlay,scopeReference,color=cyan,
  unit='dB relativo',low=-120,high=-20,view=[0,1],binAligned=false,fillTrace=false,background=null}) {
  if(globalThis.document?.documentElement?.lang==='en'&&unit==='dB relativo · RX')unit='Relative dB · RX';
  const span=end-start;
  const p=grid(g,w,h,ratio=>fmt(high+(low-high)*ratio,0),ratio=>fmt(start+ratio*span,span>10?0:3),undefined,background);
  const y=level=>p.y+(high-clamp(level,low,high))*p.h/(high-low);
  const x=frequency=>p.x+p.w*(clamp(frequency,start,end)-start)/span;
  for(const {startMHz,endMHz,color:shade} of bands){
    if(endMHz<=start||startMHz>=end)continue;
    const left=x(startMHz),right=x(endMHz);
    g.fillStyle=shade+'35';g.fillRect(left,p.y,right-left,p.h);
    for(const edge of [left,right])line(g,[[edge,p.y],[edge,p.y+p.h]],shade+'a0',1);
  }
  const trace=(values,[from,to]=view)=>{
    const shift=binAligned?0:.5;
    const first=clamp(Math.ceil(from*values.length-shift),0,values.length);
    const last=clamp(Math.ceil(to*values.length-shift),0,values.length);
    return values.slice(first,last).map((level,index)=>level==null?null:
      [p.x+p.w*((first+index+shift)/values.length-from)/(to-from),y(level)]);
  };
  const [edgeLow,edgeHigh]=edges??[-channel/2,channel/2];
  if(channel>0&&tuned+edgeHigh>=start&&tuned+edgeLow<=end){
    const left=x(tuned+edgeLow),right=x(tuned+edgeHigh);
    g.fillStyle='#62e3bf23';g.fillRect(left,p.y,right-left,p.h);
    for(const edge of [left,right])line(g,[[edge,p.y],[edge,p.y+p.h]],'#61dfbfa0',1);
  }
  const points=trace(data);
  if(fillTrace&&points.length){
    const base=p.y+p.h;
    const glow=g.createLinearGradient(0,p.y,0,base);
    glow.addColorStop(0,color+'66');
    glow.addColorStop(.64,color+'29');
    glow.addColorStop(1,color+'05');
    g.fillStyle=glow;
    g.beginPath();
    let last=null;
    for(const point of points){
      if(!point){
        if(last){g.lineTo(last[0],base);g.closePath();last=null;}
        continue;
      }
      if(!last)g.moveTo(point[0],base);
      g.lineTo(...point);
      last=point;
    }
    if(last){g.lineTo(last[0],base);g.closePath();}
    g.fill();
  }
  if (maximum?.length===data.length) line(g,trace(maximum),'#dba94790');
  if (reference?.length===data.length) line(g,trace(reference),'#f8a9fcac',1.25);
  line(g,points,color,1.4);
  if(overlay){
    line(g,trace(data,overlay.view),overlay.color,1.5);
    for(const ratio of [0,.5,1]){
      const mhz=overlay.start+ratio*(overlay.end-overlay.start);
      label(g,fmt(mhz,5),p.x+ratio*p.w,p.y+10,overlay.color,ratio===0?'left':ratio===1?'right':'center',10);
    }
  }
  if (threshold!=null) {
    g.setLineDash([4,5]);line(g,[[p.x,y(threshold)],[p.x+p.w,y(threshold)]],'#ffad5c7c');g.setLineDash([]);
  }
  if (center>=start && center<=end) {
    const x=p.x+p.w*(center-start)/span;
    line(g,[[x,p.y],[x,p.y+p.h]],amber,1.25);
    label(g,fmt(center)+' MHz',clamp(x,p.x+50,w-55),p.y+15,amber,'center',12);
  }
  if (tuned>=start && tuned<=end && Math.abs(tuned-center)>span/1000) {
    const x=p.x+p.w*(tuned-start)/span;
    g.setLineDash([5,4]);
    line(g,[[x,p.y],[x,p.y+p.h]],cyan,1.25);
    g.setLineDash([]);
    label(g,'Áudio '+fmt(tuned,4),clamp(x,p.x+55,w-60),p.y+31,cyan,'center',11);
  }
  if(scopeReference>=start&&scopeReference<=end){
    const at=x(scopeReference);
    g.setLineDash([2,4]);
    line(g,[[at,p.y],[at,p.y+p.h]],cyan,1);
    g.setLineDash([]);
  }
  for(const marker of markers){
    if(marker.frequency<start||marker.frequency>end)continue;
    const x=p.x+p.w*(marker.frequency-start)/span;
    const shade=marker.name==='A'?'#ffcc66':'#ed9dff';
    line(g,[[x,p.y],[x,p.y+p.h]],shade,1.1);
    label(g,marker.name,clamp(x,p.x+8,w-12),p.y+(marker.labelOffset??18),shade,'center',12);
  }
  label(g,unit,p.x,11,'#bdd8cf','left',10);
}
export function positionFrequency(canvas,event,start,end) {
  const row=canvas.getBoundingClientRect(), plot=plotBox(row.width,row.height);
  return start+(end-start)*clamp((event.clientX-row.left-plot.x)/plot.w,0,1);
}
export function orbitalSchedule(g,w,h,plan,selected,now,glass){
  if(glass?.naturalWidth)g.drawImage(glass,0,0,w,h);
  else{
    g.fillStyle='#071321';
    g.fillRect(0,0,w,h);
  }
  if(!plan){
    label(g,'Aguardando previsão do catálogo',w/2,h/2,'#b3d5c7','center');
    return;
  }
  const inset=Math.min(42,h*.06);
  const left=Math.min(148,w*.30),right=w-Math.max(22,w*.022);
  const top=inset+21,bottom=h-inset-18,span=plan.hours*3600000;
  const x=time=>left+(right-left)*clamp((time-plan.calculatedAt)/span,0,1);
  const height=(bottom-top)/plan.items.length;
  const tickCount=plan.hours===6?6:plan.hours/4;
  for(let i=0;i<=tickCount;i++){
    const stamp=plan.calculatedAt+i*span/tickCount;
    const column=x(stamp);
    line(g,[[column,top],[column,bottom]],'#3a527d',.7);
    if(w>640||i%2===0)label(g,new Date(stamp).toISOString().slice(11,16),column,top-8,'#d0e5fd',
      i===0?'left':i===tickCount?'right':'center',10);
  }
  const indices=new Map();
  plan.items.forEach(({sat},index)=>{
    const y=top+height*index;
    indices.set(sat.id,index);
    line(g,[[left,y+height],[right,y+height]],'#2f416a',.7);
    const name=sat.name.length>18?sat.name.slice(0,17)+'…':sat.name;
    label(g,name,left-7,y+height/2+4,'#a9cac0','right',10);
  });
  plan.passes.forEach((pass,index)=>{
    const from=x(pass.start),to=x(pass.end??plan.calculatedAt+span);
    const bar=clamp(height*.56,3,36);
    const y=top+height*(indices.get(pass.context.sat.id)+.5)-bar/2;
    const width=Math.max(2,to-from);
    g.fillStyle=pass.overlaps?'#b97931':'#257a9f';
    g.fillRect(from,y,width,bar);
    line(g,[[from,y+.5],[from+width,y+.5]],pass.overlaps?'#ffd183':'#89eaff',1);
    if(index===selected){
      g.strokeStyle='#fff4c5';
      g.strokeRect(from-.5,y-.5,Math.max(2,to-from)+1,bar+1);
    }
  });
  if(now>=plan.calculatedAt&&now<=plan.calculatedAt+span){
    const column=x(now);
    g.setLineDash([3,4]);
    line(g,[[column,top],[column,bottom]],'#b8e0fc',1);
    g.setLineDash([]);
  }
  label(g,'UTC',right,h-inset,'#b8d5cc','right',10);
}
export function receiverReach(g,w,h,sectors,selected){
  g.fillStyle='#07191a';
  g.fillRect(0,0,w,h);
  const x=w/2,y=h/2,radius=Math.max(2,Math.min(w,h)/2-32);
  const maximum=Math.max(0,...sectors.map(sector=>sector.maximum??0));
  const units=maximum<=10?2:maximum<=50?10:maximum<=250?50:100;
  const range=Math.max(10,Math.ceil(maximum/units)*units);
  const angle=value=>(value-90)*Math.PI/180;
  for(const sector of sectors){
    const start=angle(sector.azimuth-sector.step/2),end=angle(sector.azimuth+sector.step/2);
    const wedge=(extent,color)=>{
      if(!extent)return;
      g.beginPath();g.moveTo(x,y);g.arc(x,y,extent/range*radius,start,end);g.closePath();g.fillStyle=color;g.fill();
    };
    wedge(sector.maximum,sector.azimuth===selected?'#ffbd4c6e':'#7bdaae55');
    wedge(sector.p90,sector.azimuth===selected?'#ffbd4ccb':'#5ce6bc99');
    line(g,[[x,y],[x+radius*Math.cos(start),y+radius*Math.sin(start)]],'#376050',.7);
  }
  for(let ring=1;ring<=4;ring++){
    const r=radius*ring/4;
    g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.strokeStyle='#385d53';g.stroke();
    label(g,fmt(range*ring/4,range<40?1:0),x+4,y-r+12,'#abd9c7','left',10);
  }
  for(const [bearing,mark] of [[0,'N'],[90,'L'],[180,'S'],[270,'O']]){
    const a=angle(bearing),r=radius+16;
    label(g,mark,x+r*Math.cos(a),y+r*Math.sin(a)+4,'#dbebe0','center',12);
  }
  if(!maximum)label(g,'Sem trajetórias com rumo a partir da estação',x,y+6,'#e0eee5','center',12);
  label(g,'NM',12,16,'#a9cac0','left',10);
}
function navigationHand(g,image,x,y,degrees,length,pivot,color){
  if(!image?.naturalWidth)return line(g,[[x,y],[x+length*.9*Math.sin(degrees*Math.PI/180),
    y-length*.9*Math.cos(degrees*Math.PI/180)]],color,2);
  const width=length*image.naturalWidth/image.naturalHeight;
  g.save();
  g.translate(x,y);g.rotate(degrees*Math.PI/180);
  g.drawImage(image,-width/2,-length*pivot,width,length);
  g.restore();
}
export function vorDial(g,w,h,result,needleDegrees,{face,hand}){
  const mounted=Boolean(g.canvas.closest('.vor-assembly'))&&matchMedia('(min-width:1280px) and (min-height:760px)').matches;
  const x=w*.5,y=h*.475,outer=Math.max(12,Math.min(h*.45,w*.45)),radius=outer*.76;
  g.fillStyle='#070e20';g.fillRect(0,0,w,h);
  if(face?.naturalWidth)g.drawImage(face,x-outer,y-outer,2*outer,2*outer);
  const at=(deg,r)=>[x+Math.sin(deg*Math.PI/180)*r,y-Math.cos(deg*Math.PI/180)*r];
  const circle=(r,stroke,width)=>{g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.strokeStyle=stroke;g.lineWidth=width;g.stroke();};
  circle(radius+3,'#466473',1);circle(radius*.57,'#29434e',1);
  for(let deg=0;deg<360;deg+=5){
    const major=deg%30===0,cardinal=deg%90===0;
    line(g,[at(deg,radius-4),at(deg,radius*(major ? .84 : .94))],cardinal?'#9ed9dd':'#99acb1',major ? 1.6 : 1);
    if(major){
      const p=at(deg,radius*.70);
      label(g,deg===0?'360':String(deg).padStart(3,'0'),p[0],p[1]+4,cardinal?'#b4eef1':'#a2b6c0','center',Math.max(9,Math.min(17,radius*.18)));
    }
  }
  if(result?.valid){
    navigationHand(g,hand,x,y,needleDegrees??result.radial,radius*.9,.935,'#ffc266');
  }
  g.canvas.setAttribute('aria-label',result?.valid?'Radial VOR '+fmt(result.radial,1)+'°':'VOR sem radial confirmado');
  label(g,result?.valid?fmt(result.radial,1)+'°':'SEM RADIAL',x,h*(mounted ? .89 : .982),result?.valid?'#ffc266':'#a2b6c0','center',14);
}
export function ilsBalance(g,w,h,result,{face,hand}){
  g.fillStyle='#081319';g.fillRect(0,0,w,h);
  const start=w*.56,end=w*.91,length=end-start,center=w*.28;
  if(face?.naturalWidth)g.drawImage(face,0,0,w,h);
  const pivotY=h*.71,radius=Math.min(w*.2,h*.50);
  const at=(ratio,r)=>{
    const radians=(ratio-.5)*2*Math.PI/3;
    return [center+r*Math.sin(radians),pivotY-r*Math.cos(radians)];
  };
  g.beginPath();g.arc(center,pivotY,radius,-5*Math.PI/6,-Math.PI/6);
  g.strokeStyle='#b7c5ba';g.lineWidth=1;g.stroke();
  for(let i=0;i<=8;i++){
    const ratio=i/8,major=i%4===0;
    line(g,[at(ratio,radius),at(ratio,radius*(major?.88:.93))],i===4?'#f4efd6':'#b7c5ba',major?1.7:1);
    if(major){
      const point=at(ratio,radius*.73);
      label(g,['−0,18','0','+0,18'][i/4],point[0],point[1]+4,'#eee7ce','center',11);
    }
  }
  if(result?.valid)navigationHand(g,hand,center,pivotY,clamp(result.ddm/.18,-1,1)*60,radius*.77,.922,'#ffac59');
  const status=result?.valid?'DDM '+fmt(result.ddm,4):'SEM DDM';
  g.canvas.setAttribute('aria-label',result?.valid?'Balanço ILS · '+status:'ILS sem DDM confirmado');
  label(g,status,center,h*.89,'#ffe1a8','center',14);
  line(g,[[w*.5,h*.21],[w*.5,h*.83]],'#768c80',1);
  const pair=[['90 Hz',result?.valid?result.m90:null,'#ffe1a8'],['150 Hz',result?.valid?result.m150:null,'#79c9e9']];
  for(const [index,[name,value,color]] of pair.entries()){
    const y=h*(.40+index*.29),depth=Number.isFinite(value)?clamp(value,0,1):0;
    label(g,name,start,y-5,color,'left',12);
    g.fillStyle='#23343c';g.fillRect(start,y,length,Math.max(2,h*.041));
    g.fillStyle=color;g.fillRect(start,y,length*depth,Math.max(2,h*.041));
    label(g,Number.isFinite(value)?fmt(value*100,1)+'%':'—',end,y-5,color,'right',12);
  }
}
export function dmrTimeline(g,w,h,result,selected){
  const count=result?.bursts??0;
  const duration=result?.duration;
  const p=grid(g,w,h,null,fraction=>duration?fmt(fraction*duration,1)+' s':count?
    String(1+Math.round(fraction*(count-1))):'');
  const tracks=['Base / móvel','Direto 1','Direto 2'];
  const spacing=p.h/3;
  tracks.forEach((name,index)=>{
    const y=p.y+(index+.5)*spacing;
    label(g,name,p.x+4,y-11,'#a9cac0','left',10);
    line(g,[[p.x,y],[p.x+p.w,y]],'#314943',.8);
  });
  if(!result)return;
  for(const row of result.rows){
    const x=p.x+p.w*(duration?(row.offsetSeconds+.01375)/duration:(row.index+.5)/count);
    const y=p.y+( (row.directSlot??0)+.5)*spacing;
    const width=clamp(duration ? .0275*p.w/duration : .65*p.w/count,1,20);
    g.fillStyle=row.kind==='voice'?'#78baeb':row.slotType?'#6ae7b3':'#ecaa53';
    g.fillRect(x-width/2,y,width,Math.max(3,spacing*.30));
    if(row.index===selected){
      g.strokeStyle='#fff4c5';g.strokeRect(x-width/2-2,y-2,width+4,Math.max(3,spacing*.30)+4);
    }
  }
}
export function audioScope(g,w,h,samples,{spanMs=20,gain=1,threshold=null,crossing=null,background=null}={}) {
  const compact=h<92?{...plotBox(w,h),y:7,h:Math.max(2,h-29)}:undefined;
  const p=grid(g,w,h,ratio=>fmt((1-ratio*2)/gain,gain>1?2:1),ratio=>fmt(spanMs*ratio,spanMs<10?1:0)+' ms',compact,background);
  const middle=p.y+p.h/2;
  line(g,[[p.x,middle],[p.x+p.w,middle]],'#438669');
  if(threshold!==null&&Math.abs(threshold*gain)<=1){
    const y=middle-threshold*gain*p.h/2;
    g.save();g.setLineDash([5,4]);line(g,[[p.x,y],[p.x+p.w,y]],amber);g.restore();
  }
  if(crossing!==null){
    const x=p.x+p.w*crossing;
    line(g,[[x,p.y],[x,p.y+p.h]],'#fabc5855');
  }
  if(!samples.length)return;
  const points=samples.map((value,index)=>[p.x+p.w*index/Math.max(1,samples.length-1),middle-clamp(value*gain,-1,1)*p.h/2]);
  g.save();
  g.shadowBlur=9;g.shadowColor='#3bff9e';
  line(g,points,'#a9ffd0',1.65);
  g.restore();
}
export function eye(g,w,h,traces,magnitude=false) {
  const minimum=magnitude?0:-1,maximum=magnitude?1.45:1;
  const p=grid(g,w,h,ratio=>fmt(maximum-(maximum-minimum)*ratio,1),ratio=>fmt(ratio*2,1)+' T');
  if(!traces.length){
    label(g,'Ajuste a taxa de símbolos ou abra uma captura mais longa',w/2,h/2,'#b3d5c7','center');
    return;
  }
  for(const trace of traces)line(g,trace.map((value,index)=>[
    p.x+p.w*index/(trace.length-1),p.y+p.h*(maximum-clamp(value,minimum,maximum))/(maximum-minimum)
  ]),'#63e8a647',1);
  g.setLineDash([4,4]);
  line(g,[[p.x+p.w/2,p.y],[p.x+p.w/2,p.y+p.h]],amber);
  g.setLineDash([]);
}
function waterfallPalette(anchors){return Array.from({length:256},(_,i)=>{
  const position=i/255*(anchors.length-1), index=Math.min(anchors.length-2,Math.floor(position));
  const fraction=position-index;
  return [...anchors[index].map((v,channel)=>Math.round(v+(anchors[index+1][channel]-v)*fraction)),255];
});}
const fallPalettes={blue:waterfallPalette([[5,15,29],[24,28,101],[69,49,165],[202,45,100],[255,170,62],[255,249,181]]),
  amber:waterfallPalette([[21,14,8],[57,29,9],[108,53,14],[173,91,24],[238,156,51],[255,240,164]])};
export function drawFallKey(canvas,tone){
  const colors=fallPalettes[tone]??fallPalettes.blue;
  const ctx=canvas.getContext('2d'),row=ctx.createImageData(256,1);
  for(let i=0;i<256;i++)row.data.set(colors[i],i*4);
  ctx.putImageData(row,0,0);
}
const fallRasters=new WeakMap(),fallRanges=new WeakMap();
const fallRows=60;

export function waterfallScale(frame,floor,range,automatic){
  if(!automatic||!frame?.length)return {floor,range};
  if(!fallRanges.has(frame)){
    const step=Math.max(1,Math.floor(frame.length/384)),values=[];
    for(let i=0;i<frame.length;i+=step)if(Number.isFinite(frame[i]))values.push(frame[i]);
    values.sort((a,b)=>a-b);
    if(values.length>=16){
      const read=ratio=>values[Math.floor(ratio*(values.length-1))];
      const low=clamp(2*Math.floor((read(.25)-7)/2),-150,-18);
      const high=clamp(2*Math.ceil((read(.98)+7)/2),low+18,12);
      fallRanges.set(frame,{floor:low,range:high-low});
    }else fallRanges.set(frame,null);
  }
  return fallRanges.get(frame)??{floor,range};
}

export function spectrumDepth(g,w,h,frames,{floor,range,automatic,view,tone,rows,axis,level=0,peakColor=50}){
  const base=waterfallScale(frames[0],floor,range,automatic);
  const scale={floor:base.floor-level,range:base.range};
  g.fillStyle='#051416';g.fillRect(0,0,w,h);
  const count=Math.min(rows,frames.length);
  if(!count||!axis){label(g,'Aguardando amostras I/Q',w/2,h/2,cyan,'center');return scale;}
  const left=w*.07,front=h*.83,width=w*.72,dx=w*.16,dy=h*.33,amplitude=h*.36;
  const columns=Math.min(512,Math.max(32,Math.floor(width)));
  const traces=Math.min(count,48);
  for(let j=traces-1;j>=0;j--){
    const z=traces>1?j/(traces-1):0,row=frames[Math.round(z*(count-1))];
    const points=[];
    for(let x=0;x<columns;x++){
      const from=(view[0]+(view[1]-view[0])*x/columns)*row.length;
      const to=(view[0]+(view[1]-view[0])*(x+1)/columns)*row.length;
      if(to<=0||from>=row.length){points.push(null);continue;}
      let peak=-Infinity;
      for(let bin=Math.max(0,Math.floor(from));bin<Math.min(row.length,Math.ceil(to));bin++)
        if(Number.isFinite(row[bin]))peak=Math.max(peak,row[bin]);
      points.push(Number.isFinite(peak)?[left+dx*z+width*(x+.5)/columns,
        front-dy*z-amplitude*clamp((peak-scale.floor)/scale.range,0,1)]:null);
    }
    const color=tone==='amber'?'hsl(39 84% '+(64-z*38)+'%)':'hsl(171 72% '+(64-z*38)+'%)';
    const ramp=g.createLinearGradient(0,front-dy*z,0,front-dy*z-amplitude);
    ramp.addColorStop(0,color);
    ramp.addColorStop(.65,color);
    ramp.addColorStop(1,peakColor?'hsl('+((tone==='amber'?39:171)*(1-peakColor/100))+' 90% '+(65-z*32)+'%)':color);
    line(g,points,ramp,1);
  }
  label(g,fmt(axis.start,5)+' MHz',left,h-3,cyan,'left',10);
  label(g,fmt(axis.end,5)+' MHz',left+width,h-3,cyan,'right',10);
  label(g,'anterior',w-2,13,'#a5c0b7','right',10);
  return scale;
}

export function waterfall(g,w,h,frames,{floor=-114,range=69,view=[0,1],tone='blue',automatic=false,
  rows=fallRows,topLabel='AGORA',emptyText='Inicie a varredura ou abra uma captura',cursor=null,background=null}={}) {
  if(globalThis.document?.documentElement?.lang==='en'){
    if(topLabel==='AGORA')topLabel='NOW';
    if(emptyText==='Inicie a varredura ou abra uma captura')emptyText='Start a sweep or open a capture';
    if(emptyText==='Abra uma captura ou inicie Rádio ao vivo')emptyText='Open a capture or start live radio';
  }
  const scale=waterfallScale(frames[0],floor,range,automatic);
  g.fillStyle=tone==='amber'?'#120d09':'#050e1c';g.fillRect(0,0,w,h);
  const framed=Boolean(background?.naturalWidth),xInset=framed?w*.026:0,yInset=framed?h*.055:0;
  if(framed)g.drawImage(background,0,0,w,h);
  if(!frames.length){label(g,emptyText,w/2,h/2,'#aac5c8','center');return scale;}
  const width=Math.min(2048,Math.max(20,Math.floor(w))),bytes=width*4;
  const key=[width,rows,scale.floor,scale.range,view[0],view[1],tone].join(':');
  let raster=fallRasters.get(g.canvas);
  if(raster?.key!==key){
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=rows;
    const context=canvas.getContext('2d');
    raster={key,canvas,context,image:context.createImageData(width,rows),rows:new WeakMap(),layout:[]};
    fallRasters.set(g.canvas,raster);
  }
  const palette=fallPalettes[tone]??fallPalettes.blue;
  let changed=false;
  for(let y=0;y<rows;y++){
    const row=frames[y];
    if(row===raster.layout[y])continue;
    changed=true;raster.layout[y]=row;
    if(!row){raster.image.data.fill(0,y*bytes,(y+1)*bytes);continue;}
    let pixels=raster.rows.get(row);
    if(!pixels){
      pixels=new Uint8ClampedArray(bytes);
      const first=view[0]*row.length,increment=(view[1]-view[0])*row.length/width;
      for(let x=0;x<width;x++){
        const value=row[Math.floor(first+(x+.5)*increment)];
        if(!Number.isFinite(value))continue;
        const index=Math.round(clamp((value-scale.floor)/scale.range,0,1)*255);
        pixels.set(palette[index],x*4);
      }
      raster.rows.set(row,pixels);
    }
    raster.image.data.set(pixels,y*bytes);
  }
  if(changed)raster.context.putImageData(raster.image,0,0);
  g.imageSmoothingEnabled=false;g.drawImage(raster.canvas,xInset,yInset,w-2*xInset,h-2*yInset);
  if(cursor&&cursor.row>=0&&cursor.row<rows&&cursor.x>=0&&cursor.x<=1){
    const y=yInset+(cursor.row+.5)*(h-2*yInset)/rows,x=xInset+cursor.x*(w-2*xInset);
    g.setLineDash([4,3]);
    line(g,[[xInset,y],[w-xInset,y]],'#ffffbcaa',1);
    line(g,[[x,yInset],[x,h-yInset]],'#ffffbcaa',1);
    g.setLineDash([]);
    g.strokeStyle='#ffffbc';g.strokeRect(x-4,y-4,8,8);
  }
  label(g,topLabel,8+xInset,16+yInset,'#e4f7ff');
  return scale;
}
export function waveform(g,w,h,{data=[],alternate=[],duration=18,low=-1,high=1,color=cyan,alternateColor='#79abf8a0',cursors=false,background=null}) {
  const p=grid(g,w,h,ratio=>fmt(high+(low-high)*ratio,1),ratio=>fmt(duration*ratio,1)+' ms',undefined,background);
  const points=values=>values.map((value,index)=>[p.x+p.w*index/Math.max(1,values.length-1),p.y+p.h*(high-clamp(value,low,high))/(high-low)]);
  line(g,points(data),color,1.4);
  if(alternate.length)line(g,points(alternate),alternateColor,1);
  if(cursors) for(const [index,name] of [[cursors[0],'A'],[cursors[1],'B']]){
    const x=p.x+p.w*index;
    line(g,[[x,p.y],[x,p.y+p.h]],'#ffbe53ac');
    label(g,name,x,p.y+13,amber,'center');
  }
}
export function constellation(g,w,h,points,{reference=[],cursor=null,extent=1,crt=null}={}) {
  const size=crt?Math.max(2,Math.min(w-82,h-70)):0;
  const plot=crt?{x:(w-size)/2,y:(h-size)/2-7,w:size,h:size}:undefined;
  const precision=crt?2:1;
  const xValue=ratio=>fmt(extent*(2*ratio-1),precision);
  const p=grid(g,w,h,ratio=>fmt(extent*(1-2*ratio),precision),crt?null:xValue,plot,crt);
  if(crt){
    const centerX=p.x+p.w/2,centerY=p.y+p.h/2;
    line(g,[[p.x,centerY],[p.x+p.w,centerY]],'#aac69180',1);
    line(g,[[centerX,p.y],[centerX,p.y+p.h]],'#aac69180',1);
    const step=p.w<320?2:1;
    for(let i=0;i<=8;i+=step)label(g,xValue(i/8),p.x+p.w*i/8,p.y+p.h+17,'#aececa','center',11);
    if(!points.length)label(g,'AGUARDANDO SÍMBOLOS',centerX,centerY-12,'#c9d7a0','center');
  }
  const project=([i,q])=>[p.x+(1+i/extent)*p.w/2,p.y+(1-q/extent)*p.h/2];
  g.save();
  g.beginPath();g.rect(p.x,p.y,p.w,p.h);g.clip();
  g.strokeStyle='#b89a5eb0';
  for(const point of reference){
    const [x,y]=project(point);
    g.beginPath();g.arc(x,y,4,0,2*Math.PI);g.stroke();
  }
  g.fillStyle=crt?'#c3ff78d9':'#4ff3c6b5';
  for (const point of points) {
    const [x,y]=project(point);
    g.fillRect(x,y,2.3,2.3);
  }
  if(cursor){
    const [x,y]=project(cursor);
    g.strokeStyle=amber;
    g.beginPath();g.arc(x,y,7,0,2*Math.PI);g.stroke();
  }
  g.restore();
  label(g,'I',crt?p.x+p.w+14:w-15,crt?p.y+p.h/2+4:h-5,crt?'#d9eebe':cyan);
  label(g,'Q',crt?p.x+p.w/2:10,crt?p.y-8:15,crt?'#d9eebe':cyan,crt?'center':'left');
}
export function occupancy(g,w,h,rows,start,end,background=null) {
  const p=grid(g,w,h,ratio=>fmt(100*(1-ratio),0)+'%',ratio=>fmt(start+(end-start)*ratio,end-start>10?0:3),undefined,background);
  const width=p.w/Math.max(1,rows.length);
  for(let i=0;i<rows.length;i++){
    const value=rows[i].percentage;
    if(value==null||value===0)continue;
    const height=p.h*value/100;
    g.fillStyle=value>75?'#ffb84a':value>30?'#5bea9d':'#3db7cb';
    g.fillRect(p.x+i*width,p.y+p.h-height,Math.max(1,width+.25),height);
  }
  if(!rows.length)label(g,'INICIE UMA VARREDURA',w*.5,h*.5,'#b6d6db','center');
  label(g,'MHz',w-29,h-9);
}

export function panelBars(g, w, h, values, {color=cyan, legend='', scale='', highlight=null, categories=null, limit=null,background=null,paper=false,insetRails=false}={}) {
  const max = Math.max(1, ...values.filter(Number.isFinite));
  const p = grid(g,w,h,ratio=>fmt(max*(1-ratio),max>5?0:1),scale==='pixels'?ratio=>String(Math.round(ratio*255)):null,
    insetRails?framedPlotBox(w,h):undefined,background,paper);
  const width = p.w / Math.max(values.length,1);
  const paint = g.createLinearGradient(0,p.y+p.h,0,p.y);
  paint.addColorStop(0,'#163b3a'); paint.addColorStop(1,color);
  g.fillStyle = paint;
  values.forEach((value,index)=>{
    if (!Number.isFinite(value)||value<=0) return;
    const height = p.h * value / max;
    g.fillStyle=highlight&&index>=highlight[0]&&index<highlight[1]?'#ffcf6c':paint;
    const gap=highlight?Math.min(2,width*.15):2;
    g.fillRect(p.x+index*width,p.y+p.h-height,Math.max(1,width-gap),height);
  });
  if(insetRails&&!values.some(Number.isFinite))label(g,'SEM LEITURAS',w/2,h/2,paper?'#594235':'#bad6cd','center');
  if(Number.isFinite(limit)){
    const y=p.y+p.h*(1-clamp(limit,0,max)/max);
    g.setLineDash([5,4]);
    line(g,[[p.x,y],[p.x+p.w,y]],amber,1.25);
    g.setLineDash([]);
  }
  if(categories)categories.forEach((text,index)=>label(g,text,p.x+(index+.5)*width,p.y+p.h+13,'#bad6cd','center'));
  if (legend) label(g,legend,p.x,p.y-4,paper?'#382d25':'#b8d5cc');
}

export function trend(g, w, h, values, {color=cyan, unit='', low=null, high=null,limits=[],reference=[],ticks=null,cursor=null,
  positions=null,dotsOnly=false,background=null,paper=false,insetRails=false,cursorUnit='',cursorDigits=1,dotRadius=2.4}={}) {
  const numbers=values.filter(Number.isFinite);
  const bounds=[...numbers,...limits.filter(Number.isFinite),...reference.filter(Number.isFinite)];
  const min=low??(bounds.length?Math.min(...bounds):0),max=high??(bounds.length?Math.max(...bounds):1);
  const pad=max===min?Math.max(.5,Math.abs(min)*.05):0;
  const start=min-pad,end=max+pad;
  const exactTicks=!ticks&&values.length>0&&values.length<=8;
  const p=grid(g,w,h,ratio=>fmt(end+(start-end)*ratio,Math.abs(end-start)<10?1:0),
    ticks??(values.length>8?ratio=>String(1+Math.round(ratio*(values.length-1))):null),
    insetRails?framedPlotBox(w,h):undefined,background,paper);
  const xAt=(index,count)=>p.x+p.w*(positions?.[index]??(count>1?index/(count-1):.5));
  if(exactTicks){
    const step=Math.max(1,Math.ceil((values.length-1)*26/p.w));
    for(let index=0;index<values.length;index++){
      if(index%step===0)label(g,String(index+1),xAt(index,values.length),p.y+p.h+17,
        paper?'#382d25':'#aececa','center',11);
    }
  }
  const project=series=>series.map((value,index)=>Number.isFinite(value)?[
    xAt(index,series.length),
    p.y + p.h * (end-clamp(value,start,end))/(end-start)
  ]:null);
  const coordinates=project(values);
  if(!dotsOnly)line(g,coordinates,color,1.6);
  if(Number.isFinite(cursor)&&coordinates.length){
    const index=Math.round(clamp(cursor,0,1)*(coordinates.length-1));
    const point=coordinates[index];
    if(point){
      const ink=paper?'#a13c16':cursorUnit?'#8cdbed':amber;
      line(g,[[point[0],p.y],[point[0],p.y+p.h]],ink,1);
      g.beginPath();g.arc(point[0],point[1],3,0,Math.PI*2);g.fillStyle=ink;g.fill();
      if(cursorUnit)label(g,fmt(values[index],cursorDigits)+' '+cursorUnit,p.x+p.w,p.y-4,ink,'right');
    }
  }
  if(reference.length){
    g.setLineDash([5,4]);
    line(g,project(reference),'#86cbd2',1.25);
    g.setLineDash([]);
  }
  if(limits.length){
    g.setLineDash([5,4]);
    for(const value of limits.filter(Number.isFinite)){
      const y=p.y+p.h*(end-value)/(end-start);
      line(g,[[p.x,y],[p.x+p.w,y]],'#fca960',1.25);
    }
    g.setLineDash([]);
  }
  g.fillStyle=color;
  for(const point of coordinates)if(point&&(dotsOnly||coordinates.length<64)){
    g.beginPath();g.arc(point[0],point[1],dotRadius,0,Math.PI*2);g.fill();
  }
  if(!numbers.length)label(g,'SEM AMOSTRAS',w/2,h/2,paper?'#594235':'#9dc5bb','center');
  label(g,unit,p.x,p.y-4,paper?'#382d25':'#bad6cd');
}
export function altitudeProfile(g,w,h,points,key,unit){
  const available=points.filter(point=>Number.isFinite(point[key]));
  if(!available.length){
    trend(g,w,h,[],{unit});
    return;
  }
  const xmin=Math.min(...available.map(point=>point[key])),xmax=Math.max(...available.map(point=>point[key]));
  const ymin=Math.min(...available.map(point=>point.altitude)),ymax=Math.max(...available.map(point=>point.altitude));
  const xv=xmax===xmin?1:(xmax-xmin)*.05,yv=ymax===ymin?150:(ymax-ymin)*.04;
  const left=xmin-xv,right=xmax+xv,top=ymax+yv,base=ymin-yv;
  const p=grid(g,w,h,ratio=>fmt((top-(top-base)*ratio)/1000,1),ratio=>fmt(left+(right-left)*ratio,1));
  const project=point=>[p.x+p.w*(point[key]-left)/(right-left),
    p.y+p.h*(top-point.altitude)/(top-base)];
  const phase=point=>Number.isFinite(point.rise)?(point.rise<0?'desc':'asc'):'unknown';
  for(const [direction,color] of [['asc',cyan],['desc',amber],['unknown','#b4c6d0']]){
    const coordinates=points.map(point=>Number.isFinite(point[key])&&phase(point)===direction?project(point):null);
    line(g,coordinates,color,1.8);
    g.fillStyle=color;
    for(const point of coordinates)if(point&&coordinates.length<65){
      g.beginPath();g.arc(...point,2.3,0,Math.PI*2);g.fill();
    }
  }
  label(g,'Altitude (km)',p.x,11,'#bad6cd');
  label(g,unit,p.x+p.w/2,11,'#bad6cd','center');
  label(g,'SUBIDA',w-136,11,cyan);
  label(g,'DESCIDA',w-66,11,amber);
}

const windDialArt=new Image();
const windHandArt=new Image();
windDialArt.onload=windHandArt.onload=()=>{
  refresh(document.getElementById('surfaceCompass'));
  refresh(document.getElementById('surfaceWindRose'));
};
windDialArt.src='assets/rf95-vento-mostrador-v1.png';
windHandArt.src='assets/rf95-vento-ponteiro-v1.png';

function windInstrumentFace(g,w,h){
  g.fillStyle='#07151a';
  g.fillRect(0,0,w,h);
  const diameter=Math.max(2,Math.min(w-8,h-29));
  const cx=w/2,cy=(h-21)/2;
  if(windDialArt.naturalWidth)g.drawImage(windDialArt,cx-diameter/2,cy-diameter/2,diameter,diameter);
  return {cx,cy,diameter};
}
export function windRose(g,w,h,{sectors,measured}){
  const {cx,cy,diameter}=windInstrumentFace(g,w,h),radius=diameter*.28;
  const maximum=Math.max(1,...sectors.map(sector=>sector.counts.reduce((a,b)=>a+b,0)));
  const colors=['#7adbb4','#e2bc69','#ec825c'];
  g.strokeStyle='#325050';
  for(let fraction=.25;fraction<=1;fraction+=.25){
    g.beginPath();
    g.arc(cx,cy,radius*fraction,0,Math.PI*2);
    g.stroke();
  }
  for(const {direction,azimuth,counts} of sectors){
    const angle=(azimuth-90)*Math.PI/180,half=.28;
    const arrow=[Math.cos(angle),Math.sin(angle)];
    line(g,[[cx,cy],[cx+arrow[0]*radius,cy+arrow[1]*radius]],'#325050',1);
    let from=0;
    for(const [index,count] of counts.entries()){
      if(!count)continue;
      const to=from+radius*count/maximum;
      g.beginPath();
      g.arc(cx,cy,to,angle-half,angle+half);
      if(from>0)g.arc(cx,cy,from,angle+half,angle-half,true);
      else g.lineTo(cx,cy);
      g.closePath();
      g.fillStyle=colors[index];
      g.fill();
      from=to;
    }
    const textRadius=diameter*.348;
    label(g,direction,cx+arrow[0]*textRadius,cy+arrow[1]*textRadius+3,'#d3ede7','center');
  }
  if(!measured)label(g,'SEM DIREÇÕES MEDIDAS',cx,h-7,'#9dc5bb','center');
}

export function antennaPattern(g,w,h,result,{background=null,pointer=null}={}){
  const cx=w/2,cy=h/2,size=Math.min(w,h),r=size*.35;
  const polar=(azimuth,scale=1)=>{
    const angle=(azimuth-90)*Math.PI/180;
    return [cx+Math.cos(angle)*r*scale,cy+Math.sin(angle)*r*scale];
  };
  g.fillStyle='#06171b';
  g.fillRect(0,0,w,h);
  if(background?.naturalWidth)g.drawImage(background,cx-size/2,cy-size/2,size,size);
  for(let radius=.2;radius<=1.001;radius+=.2){
    g.strokeStyle='#2b4a4e';g.beginPath();g.arc(cx,cy,r*radius,0,2*Math.PI);g.stroke();
    label(g,Math.round((radius-1)*30)+' dB',cx+4,cy-r*radius-3,'#809c9e');
  }
  for(const [angle,name] of [[0,'N'],[45,'45°'],[90,'L'],[135,'135°'],[180,'S'],[225,'225°'],[270,'O'],[315,'315°']]){
    const [x,y]=polar(angle,1.12);
    line(g,[[cx,cy],polar(angle)],'#355054',1);
    label(g,name,x,y,'#b7d9cf','center');
  }
  const points=result.points.map(point=>({...point,xy:polar(point.bearing,Math.max(.04,1+point.relative/30))}));
  for(let i=0;i<points.length;i++){
    const point=points[i],next=points[(i+1)%points.length];
    if(points.length>1&&(next.bearing-point.bearing+360)%360<=15)line(g,[point.xy,next.xy],'#83d7bb',2);
    const [x,y]=point.xy;
    g.fillStyle=point.bearing===result.peak?'#ffd087':'#a1f5cb';
    g.beginPath();g.arc(x,y,3.4,0,2*Math.PI);g.fill();
  }
  if(result.bearing!==null){
    g.save();
    g.setLineDash([4,4]);
    line(g,[pointer?.naturalWidth?polar(result.bearing,.77):[cx,cy],polar(result.bearing)],'#ffc36e',2);
    if(pointer?.naturalWidth){
      const length=r*.85,width=length*pointer.naturalWidth/pointer.naturalHeight;
      g.translate(cx,cy);g.rotate(result.bearing*Math.PI/180);
      g.drawImage(pointer,-width/2,-length*.923,width,length);
    }
    g.restore();
  }
  if(!points.length)label(g,'SEM LEITURAS ANGULARES',cx,cy,'#b7d9cf','center');
}

export function weatherCompass(g,w,h,direction) {
  const {cx:x,cy:y,diameter}=windInstrumentFace(g,w,h),r=diameter*.299;
  g.strokeStyle='#325f69';
  for(const fraction of [.33,.67,1]){
    g.beginPath();g.arc(x,y,r*fraction,0,2*Math.PI);g.stroke();
  }
  for(let degrees=0;degrees<360;degrees+=15){
    const angle=(degrees-90)*Math.PI/180;
    const cardinal=degrees%90===0;
    const dx=Math.cos(angle),dy=Math.sin(angle);
    g.beginPath();
    g.moveTo(x+dx*r*(cardinal?.78:.90),y+dy*r*(cardinal?.78:.90));
    g.lineTo(x+dx*r,y+dy*r);
    g.stroke();
    if(cardinal)label(g,['N','L','S','O'][degrees/90],x+dx*r*1.17,y+dy*r*1.17+4,'#cbe8e5','center');
  }
  if(!Number.isFinite(direction)){
    label(g,'SEM DIREÇÃO',x,h-7,'#9dc5bb','center');
    return;
  }
  const heading=direction*Math.PI/180;
  g.save();
  g.translate(x,y);
  g.rotate(heading);
  if(windHandArt.naturalWidth){
    // The generated hand points up, with its hub at source pixel (512, 1147).
    const scale=r*.88/(1147-13);
    g.drawImage(windHandArt,-512*scale,-1147*scale,1024*scale,1536*scale);
  }else{
    line(g,[[0,r*.24],[0,-r*.88]],'#ffce79',2);
  }
  g.restore();
  label(g,'DE '+fmt(direction,0)+'°',x,h-7,'#ffce79','center');
}
const needle = new Image();
needle.src = 'assets/ponteiro.png';
const meterGlass=new Image();
const meterPaper=new Image();
const graphiteMeter=new Image();
meterGlass.onload=needle.onload=meterPaper.onload=graphiteMeter.onload=()=>{
  for(const id of ['signalMeter','audioMeter'])refresh(document.getElementById(id));
};
meterGlass.src='assets/medidor-ambar.png';
meterPaper.src='assets/rf95-clima-hardware.png';
graphiteMeter.src='assets/rf95-instrumentos-radio-v3.png';
const meterFaces=new WeakMap();
const bearing=fraction=>(fraction-.5)*2.33;
function meterGlassFrame(g,w,h){
  if(!meterGlass.naturalWidth){
    g.fillStyle='#271909';g.fillRect(0,0,w,h);return;
  }
  const edge=Math.max(8,Math.min(h*.095,w*.08,26));
  const x=[0,123,meterGlass.naturalWidth-123,meterGlass.naturalWidth];
  const y=[0,83,meterGlass.naturalHeight-115,meterGlass.naturalHeight];
  const left=[0,edge,w-edge,w],top=[0,edge,h-edge,h];
  for(let row=0;row<3;row++)for(let col=0;col<3;col++){
    g.drawImage(meterGlass,x[col],y[row],x[col+1]-x[col],y[row+1]-y[row],
      left[col],top[row],left[col+1]-left[col],top[row+1]-top[row]);
  }
}
function stationaryMeterFace(g,w,h,name,geometry,ticks,paper,graphite){
  const useGraphite=graphite&&graphiteMeter.naturalWidth>0;
  const key=[g.canvas.width,g.canvas.height,w,h,name,ticks?.join('/'),meterGlass.naturalWidth,paper,meterPaper.naturalWidth,useGraphite].join(':');
  const current=meterFaces.get(g.canvas);
  if(current?.key===key)return current.surface;
  const surface=document.createElement('canvas');
  surface.width=g.canvas.width;surface.height=g.canvas.height;
  const face=surface.getContext('2d');
  face.setTransform(surface.width/w,0,0,surface.height/h,0,0);
  if(useGraphite)face.drawImage(graphiteMeter,635,183,611,260,0,0,w,h);
  else meterGlassFrame(face,w,h);
  if(paper){
    const rim=Math.max(5,Math.min(19,h*.077));
    face.save();
    face.beginPath();face.roundRect(rim,rim,w-rim*2,h-rim*2,Math.min(14,rim));face.clip();
    face.fillStyle='#ead69b';face.fillRect(0,0,w,h);
    if(meterPaper.naturalWidth){
      const {naturalWidth:aw,naturalHeight:ah}=meterPaper;
      face.drawImage(meterPaper,aw*.293,ah*.62,aw*.169,ah*.234,rim,rim,w-rim*2,h-rim*2);
    }
    const shading=face.createLinearGradient(0,rim,0,h-rim);
    shading.addColorStop(0,'#51351d89');shading.addColorStop(.15,'#6b552111');
    shading.addColorStop(.72,'#fff1ca15');shading.addColorStop(1,'#4d301c59');
    face.fillStyle=shading;face.fillRect(0,0,w,h);
    face.restore();
  }
  const {radiusX,radiusY,coord}=geometry;
  const ink=paper?'#252018':'#ffe8bb',accent=paper?'#852b19':'#ff9a57';
  const size=clamp(Math.min(radiusY*.25,radiusX*.11),8,18);
  const edge=Math.max(9,w*.047);
  label(face,name,edge,h*.91,ink,'left',Math.min(18,w*.055));
  const rule=Array.from({length:61},(_,index)=>coord(index/60,.86));
  const audio=/^(AF|ÁUDIO)/i.test(name);
  const colors=audio?(paper?['#156580','#25884f','#d79313','#bb362a']:['#44b5fa','#50eb9c','#ffd052','#ff543d']):
    (paper?['#4059ac','#0a898a','#3c942c','#cd7213']:['#9586ff','#3ecfed','#77df7c','#ffab45']);
  const stops=audio?[0,18,42,54,60]:[0,15,33,48,60];
  const band=clamp(radiusY*.13,2.6,7);
  line(face,rule,'#161108',band+1);
  colors.forEach((color,i)=>line(face,rule.slice(stops[i],stops[i+1]+1),color,band));
  for(let tick=0;tick<=25;tick++){
    const fraction=tick/25,major=tick%5===0;
    const tone=tick>=20?accent:ink;
    line(face,[coord(fraction,major ? .86 : .94),coord(fraction,1)],tone,major ? 1.7 : .85);
    if(major){const p=coord(fraction,1.19);label(face,ticks?.[tick/5]??String(tick*4),p[0],p[1]+size*.35,tone,'center',size);}
  }
  meterFaces.set(g.canvas,{key,surface});
  return surface;
}
export const dialTicks55=[[23,54],[34,43],[46,33],[65,24],[85,18],[106,16],[127,18],[147,24],[165,33],[178,43],[188,54]];
const amber55=new Image(), hand55=new Image(), lens55=new Image();
amber55.onload=hand55.onload=lens55.onload=meterGlass.onload;
amber55.src='assets/rf95-escala17.png';
hand55.src='assets/rf95-ponteiro-medidor-rf-v1.png';
lens55.src='assets/lens51.png';

const chrome58=new Image();
chrome58.onload=meterGlass.onload;
chrome58.src='assets/chrome58.png';

function compactDial58(g,w,h,value,name,unit,number,ticks){
  // The pivot sits behind the lower sill. Scale ticks and pointer share the same arc.
  const marks=ticks??[0,20,40,60,80,100],angle=t=>(t-.5)*.84;
  const ink='#251a11',red='#af2616';
  g.save();
  g.scale(w/300,h/100);
  g.drawImage(chrome58,0,0,300,100);
  g.beginPath();g.rect(12,13,276,72);g.clip();
  g.textAlign='center';g.textBaseline='middle';g.font='bold 15px Consolas,monospace';
  for(let i=0;i<marks.length;i++){
    const a=angle(i/(marks.length-1));
    g.fillStyle=i===marks.length-1?red:ink;
    g.fillText(marks[i],150+292*Math.sin(a),314-292*Math.cos(a),36);
  }
  g.save();g.translate(150,314);
  for(const [from,to,color] of [[0,.8,ink],[.8,1,red]]){
    g.beginPath();g.arc(0,0,266,angle(from)-Math.PI/2,angle(to)-Math.PI/2);
    g.strokeStyle=color;g.lineWidth=2.4;g.stroke();
  }
  for(let i=0;i<=25;i++){
    g.save();g.rotate(angle(i/25));g.fillStyle=i>=20?red:ink;
    g.fillRect(i%5?-.6:-1.25,-266,i%5?1.2:2.5,i%5?-7:-14);g.restore();
  }
  g.rotate(angle(clamp(value/100,0,1)));
  g.shadowColor='#381b0c88';g.shadowBlur=2;g.shadowOffsetX=2;
  g.drawImage(hand55,0,hand55.naturalHeight*.26,hand55.naturalWidth,hand55.naturalHeight*.51,-31,-278,62,65);
  g.restore();
  g.font='bold 15px Consolas,monospace';g.fillStyle=ink;
  g.fillText(name.replace('RF PRINCIPAL','MAIN').replace('RF SECUNDÁRIO','SUB'),78,74,110);
  g.fillText(number+' '+unit,222,74,110);
  g.restore();
}

function panelMeter55(g,w,h,value,name,unit,number,ticks,led){
  const ratio=clamp(value/100,0,1), marks=ticks??[0,20,40,60,80,100];
  const face=led?0:Math.min(w*.62,h*212/90), scale=face/212;
  const left=face+(w-face)*.045, width=(w-face)*.91;
  g.save();
  g.fillStyle='#080b0c';g.fillRect(0,0,w,h);
  if(face){
    g.save();g.translate(0,(h-scale*90)/2);g.scale(scale,scale);
    g.drawImage(amber55,0,0,212,90);
    g.textAlign='center';g.fillStyle='#24130b';g.font='bold 11px Consolas,monospace';
    marks.forEach((n,i)=>{
      const [x,y]=dialTicks55[i*2];
      g.fillText(n,106+(x-106)*.86,y+13,29);
    });
    const v=ratio*10,i=Math.min(9,Math.floor(v));
    const [a,b]=dialTicks55[i],[c,d]=dialTicks55[i+1];
    const dx=a+(c-a)*(v-i)-106,dy=79-b-(d-b)*(v-i);
    g.translate(106,79);g.rotate(Math.atan2(dx,dy));g.scale(1,Math.hypot(dx,dy)/57);
    g.drawImage(hand55,-21,-58,42,62.4);g.restore();
  }
  const count=Math.max(8,Math.min(40,Math.floor(width/(h*.154))));
  const step=width/count, side=Math.min(step,h*.3);
  for(let i=0;i<count;i++){
    const index=i>=Math.round(count*ratio)?3:i/count>=.9?2:i/count>=.7?1:0;
    const half=lens55.naturalWidth/2;
    g.globalAlpha=index===3?.34:1;
    g.drawImage(lens55,(index%2)*half,Math.floor(index/2)*half,half,half,left+(i+.5)*step-side/2,h*.33-side/2,side,side);
  }
  g.globalAlpha=1;g.textBaseline='middle';
  const size=Math.min(h*.255,width/8);
  g.font='bold '+size+'px Consolas,monospace';g.textAlign='right';g.fillStyle='#ffda8d';
  g.fillText(number+' '+unit,left+width,h*.71,width*.55);
  g.font='bold '+size*.8+'px Consolas,monospace';g.textAlign='left';g.fillStyle='#cce5eb';
  if(document.documentElement.lang==='en')name=({'SINAL':'SIGNAL','ÁUDIO':'AUDIO'})[name]||name;
  g.fillText(name,left,h*.71,width*.42);
  g.restore();
}
function radioSegments24(g,w,h,value,name,unit,number,ticks){
  const marks=ticks??[0,20,40,60,80,100];
  const size=Math.min(h*.29,w*.045);
  const start=w*.175,end=w*.81,step=(end-start)/50;
  g.save();
  g.fillStyle='#03070a';g.fillRect(0,0,w,h);
  g.font='bold '+size+'px Consolas,monospace';g.textBaseline='middle';
  g.textAlign='left';g.fillStyle='#b3d9df';g.fillText(name,w*.014,h*.58,start-w*.022);
  g.textAlign='right';g.fillStyle='#ffdc91';g.fillText(number+' '+unit,w*.99,h*.58,w*.16);
  g.textAlign='center';g.font='bold '+size*.87+'px Consolas,monospace';
  marks.forEach((mark,i)=>{
    const x=start+i*(end-start)/(marks.length-1);
    g.fillStyle=i>=4?'#ff9969':'#c6d7df';g.fillText(mark,x,h*.19);
    g.fillRect(x,h*.33,1,h*.1);
  });
  const count=Math.round(clamp(value,0,100)*.5);
  for(let i=0;i<50;i++){
    const on=i<count,ink=i>=45?'#ff432b':i>=36?'#ffb627':'#57ef93';
    const x=start+i*step;
    g.globalAlpha=on?1:.15;g.fillStyle=ink;
    g.fillRect(x,h*.48,step*.77,h*.38);
    if(on){g.globalAlpha=.6;g.fillStyle='#fff';g.fillRect(x,h*.49,step*.77,Math.max(1,h*.055))}
  }
  g.restore();
}
export function analog(g,w,h,value,name,unit,number,ticks=null){
  const led=g.canvas.closest('.desk101-needles[data-face="led"]');
  if(!led&&chrome58.naturalWidth&&hand55.naturalWidth&&g.canvas.closest('.desk101-left .desk101-needles')){
    compactDial58(g,w,h,value,name,unit,number,ticks);
    return;
  }
  if(g.canvas.closest(".desk101-needles")&&lens55.naturalWidth&&(led||(amber55.naturalWidth&&hand55.naturalWidth))){
    panelMeter55(g,w,h,value,name,unit,number,ticks,led);
  }else if(led){
    radioSegments24(g,w,h,value,name,unit,number,ticks);
  }else{
  const graphite=Boolean(g.canvas.closest('.desk101-graphite'));
  const paper=w>=80&&h>=30&&!graphite;
  const pivotX=w*.5,pivotY=h*.79,radiusX=Math.min(w*.351,h*2.5),radiusY=h*.52;
  const coord=(fraction,scale)=>[pivotX+Math.sin(bearing(fraction))*radiusX*scale,
    pivotY-Math.cos(bearing(fraction))*radiusY*scale];
  const ratio=clamp(value/100,0,1);
  const [tipX,tipY]=coord(ratio,.95);
  g.drawImage(stationaryMeterFace(g,w,h,name,{radiusX,radiusY,coord},ticks,paper,graphite),0,0,w,h);
  if(needle.complete&&needle.naturalWidth){
    const length=Math.hypot(tipX-pivotX,tipY-pivotY)*1254/(1165-52);
    const width=radiusY*1254/(1165-52);
    g.save();g.translate(pivotX,pivotY);g.rotate(Math.atan2(tipX-pivotX,pivotY-tipY));
    if(paper)g.filter='brightness(.57) saturate(1.55)';
    g.shadowColor='#140b04a0';g.shadowBlur=Math.min(4,radiusY*.05);g.shadowOffsetX=1;g.shadowOffsetY=1;
    g.drawImage(needle,-width*626/1254,-length*1165/1254,width,length);g.restore();
  }else{
    line(g,[[pivotX,pivotY],[tipX,tipY]],paper?'#86321e':'#ff9a57',2);
  }
  const hub=Math.max(2,Math.min(8,radiusY*.105));
  const chrome=g.createLinearGradient(pivotX,pivotY-hub,pivotX,pivotY+hub);
  chrome.addColorStop(0,'#f2d9ab');chrome.addColorStop(.43,'#ab8552');chrome.addColorStop(1,'#3e2717');
  g.fillStyle=chrome;g.beginPath();g.arc(pivotX,pivotY,hub,0,Math.PI*2);g.fill();
  label(g,number+' '+unit,w-Math.max(9,w*.047),h*.91,paper?'#351e10':'#ffd287','right',Math.min(20,w*.056));
  }
  const shown=String(Math.round(value));
  if(g.canvas.getAttribute('aria-valuenow')!==shown)g.canvas.setAttribute('aria-valuenow',shown);
  const text=number+' '+unit;
  if(g.canvas.getAttribute('aria-valuetext')!==text)g.canvas.setAttribute('aria-valuetext',text);
}

const coast=[[-48.8,-25.7],[-48,-25],[-47.35,-24.75],[-46.4,-24.05],[-45.58,-23.79],[-45.15,-23.37],[-44.75,-23.23],[-43.6,-23.09],[-43.18,-22.99],[-42,-22.94],[-41.6,-22.37],[-41.1,-21.68],[-40.51,-21.04],[-40.3,-20.22],[-39.58,-19.56]];
const chartRings=new WeakMap();
function fillChartLand(g,coast,lon,lat,sx,sy,w,h){
  // Assemble only closed shorelines. Work in unwrapped world coordinates.
  let rings=chartRings.get(coast);
  if(!rings){
    const parts=coast.map(seg=>Array.from({length:seg.length/2},(_,i)=>seg.slice(2*i,2*i+2)));
    const matches=([x,y],[a,b])=>Math.abs(x-a)<.00002&&Math.abs(y-b)<.00002;
    rings=[];
    while(parts.length){
      const ring=parts.pop();
      if(ring.length<2)continue;
      while(!matches(ring[0],ring.at(-1))){
        const end=ring.at(-1);
        const j=parts.findIndex(p=>p.length&&(matches(p[0],end)||matches(p.at(-1),end)));
        if(j<0)break;
        const [extra]=parts.splice(j,1);
        if(!matches(extra[0],end))extra.reverse();
        ring.push(...extra.slice(1));
      }
      const first=ring[0],last=ring.at(-1);
      if(!matches(first,last)){
        if(Math.abs(first[0])!==180||first[0]!==last[0])continue;
      }
      if(ring.length>=3)rings.push(ring);
    }
    chartRings.set(coast,rings);
  }
  g.fillStyle='#47b4cd55';g.fillRect(0,0,w,h);
  g.beginPath();
  for(const ring of rings)for(const shift of [-360,0,360]){
    for(let i=0;i<ring.length;i++){
      const [x,y]=ring[i],px=w*.5+(x+shift-lon)*sx,py=h*.52-(y-lat)*sy;
      if(!i)g.moveTo(px,py);else g.lineTo(px,py);
    }
    g.closePath();
  }
  g.fillStyle='#eed6a6dd';g.fill('evenodd');
}

globalThis.document?.addEventListener?.('rf95-language',()=>{
  refresh(document.getElementById('map'));
  refresh(document.getElementById('trackLevels'));
});
export function map(g,w,h,{positions=[],maritime=false,longitude=-45.4,latitude=-23.05,
  scale=1,selected=null,trails=false,cursor=null,station=null,cartography=null,coordinateGrid=false,paperChart=false,ruler=false,stationLink=false,chartPaper=null,radarGlass=null,radarView=null,rose=null,dividers=null}) {
  const phosphor=g.createRadialGradient(w*.5,h*.52,0,w*.5,h*.52,Math.hypot(w,h)*.58);
  const en=globalThis.document?.documentElement?.lang==='en',west=en?'W':'O',east=en?'E':'L';
  const recessed=Boolean(g.canvas.closest('.navigation-assembly'));
  const round=!maritime&&Boolean(g.canvas.closest('.navigation-air .navigation-assembly'))&&
    matchMedia('(min-width:1280px) and (min-height:760px)').matches;
  const textured=paperChart&&chartPaper?.naturalWidth>0;
  const crt=round&&radarGlass?.naturalWidth>0;
  if(textured)g.drawImage(chartPaper,0,0,w,h);
  if(crt)g.drawImage(radarGlass,0,0,w,h);
  phosphor.addColorStop(0,paperChart?(textured?'#edf0dd70':'#edf0ddd9'):crt?'#10312728':(maritime?'#0b343c':'#103127')+(recessed?'a6':''));
  phosphor.addColorStop(1,paperChart?(textured?'#a8cfd7a8':'#c5dce0e8'):crt?'#050f1166':(maritime?'#031417':'#050f11')+(recessed?'6c':''));
  g.fillStyle=phosphor;g.fillRect(0,0,w,h);
  const visible=positions.filter(point=>Number.isFinite(point.longitude)&&Number.isFinite(point.latitude));
  const focus=selected==null?undefined:visible.find(point=>[point.mmsi,point.icao,point.source].includes(selected));
  if(focus){
    longitude=Number.isFinite(cursor?.longitude)?cursor.longitude:focus.longitude;
    latitude=Number.isFinite(cursor?.latitude)?cursor.latitude:focus.latitude;
  }
  else if(visible.length&&!visible.some(point=>Math.abs(point.longitude-longitude)<8&&Math.abs(point.latitude-latitude)<5)){
    longitude=visible[0].longitude;latitude=visible[0].latitude;
  }
  const local=longitude>-55&&longitude<-35&&latitude>-29&&latitude<-17;
  const degrees=Math.PI/180;
  const latitudeScale=Math.min(w*.105,h*.19)*scale;
  const longitudeScale=latitudeScale*Math.max(.15,Math.cos(latitude*degrees));
  const lettering=clamp(Math.min(w/62,h/48),11,20)*(radarView?.type??100)/100;
  const markerSize=lettering*.43;
  const gridInk=paperChart?'#46788757':'#4b8a9b52';
  const chartInk=paperChart?'#234c5a':'#b2d2db';
  const axisSize=paperChart?lettering-1:10;
  const project=(x,y)=>[w*.5+(((x-longitude+540)%360)-180)*longitudeScale,h*.52-(y-latitude)*latitudeScale];
  if(paperChart&&cartography)fillChartLand(g,cartography.coast,longitude,latitude,longitudeScale,latitudeScale,w,h);
  if(maritime||coordinateGrid){
    const step=[.25,.5,1,2,5,10,20,45,90].find(deg=>deg*Math.min(longitudeScale,latitudeScale)>=w*.09)??90;
    if(paperChart&&ruler&&longitudeScale>0&&latitudeScale>0&&Math.abs(longitude)<=180&&w/longitudeScale<=3600){
      // Subdivisions share the chart projection. Bound latitude at the poles.
      const divisions=Math.min(longitudeScale,latitudeScale)*step>=120?10:5;
      const stride=step/divisions;
      g.save();g.strokeStyle=chartInk;g.lineWidth=Math.max(1,w/1250);g.beginPath();
      for(let i=Math.ceil((longitude-w*.5/longitudeScale)/stride);i<=(longitude+w*.5/longitudeScale)/stride;i++){
        const x=w*.5+(i*stride-longitude)*longitudeScale;
        const len=i%divisions===0?15:i%5===0?10:5;
        g.moveTo(x,h);g.lineTo(x,h-len);
      }
      for(let i=Math.ceil(Math.max(-90,latitude-h*.48/latitudeScale)/stride);i<=Math.min(90,latitude+h*.52/latitudeScale)/stride;i++){
        const y=h*.52-(i*stride-latitude)*latitudeScale;
        const len=i%divisions===0?15:i%5===0?10:5;
        g.moveTo(w,y);g.lineTo(w-len,y);
      }
      g.stroke();g.restore();
    }
    for(let lon=-180;lon<180;lon+=step){
      const [x]=project(lon,latitude);
      if(x<24||x>w-24)continue;
      line(g,[[x,25],[x,h-25]],gridInk,.85);
      label(g,fmt(Math.abs(lon),step<1?2:0)+'°'+(lon<0?' '+west:lon>0?' '+east:''),x,20,chartInk,'center',axisSize);
    }
    for(let lat=-90;lat<=90;lat+=step){
      const [,y]=project(longitude,lat);
      if(y<42||y>h-38)continue;
      line(g,[[0,y],[w,y]],gridInk,.85);
      label(g,fmt(Math.abs(lat),step<1?2:0)+'°'+(lat<0?' S':lat>0?' N':''),9,y-4,chartInk,'left',axisSize);
    }
  }
  if(cartography){
    const drawBoundaries=(segments,color,weight)=>{
      g.strokeStyle=color;g.lineWidth=weight;g.beginPath();
      for(const segment of segments){
        let previous;
        for(let i=0;i<segment.length;i+=2){
          const [x,y]=project(segment[i],segment[i+1]);
          if(previous===undefined||Math.abs(x-previous)>180*longitudeScale)g.moveTo(x,y);
          else g.lineTo(x,y);
          previous=x;
        }
      }
      g.stroke();
    };
    drawBoundaries(cartography.borders,paperChart?'#62736169':maritime?'#609a9c66':'#769a6f66',1);
    drawBoundaries(cartography.coast,paperChart?'#275a64':maritime?'#9ccee1':'#73b38a',paperChart?1.8:1.3);
  }
  const crosshair=paperChart?'#537d8c67':maritime?'#6cacc932':round?'#a4ee8860':'#9bd99930';
  line(g,[[w*.5,0],[w*.5,h]],crosshair);
  line(g,[[0,h*.52],[w,h*.52]],crosshair);
  if(!maritime&&!coordinateGrid){
    const outer=Math.min(w*.46,h*.43),units=outer*60/latitudeScale;
    const interval=[1,2,5,10,20,25,50,100,200,500,1000].find(nm=>nm>=units/5)??1000;
    for(let nm=interval;nm<=units;nm+=interval){
      const radius=nm*latitudeScale/60;
      g.strokeStyle=round?'#a6ef8aaa':'#8cc48685';g.setLineDash(round?[7,6]:[4,5]);g.beginPath();
      g.arc(w*.5,h*.52,radius,0,Math.PI*2);g.stroke();g.setLineDash([]);
      label(g,nm+' NM',w*.5+7,h*.52-radius+lettering,'#b7dfaf','left',lettering-2);
    }
  }
  if(local&&!cartography)line(g,coast.map(([x,y])=>project(x,y)),paperChart?'#275a64':maritime?'#8bce8c':'#4eb3cb',1.25);
  const cities=[[-46.63,-23.55,'São Paulo'],[-46.33,-23.96,'Santos'],[-43.17,-22.91,'Rio de Janeiro']];
  const hasStation=Number.isFinite(station?.longitude)&&Number.isFinite(station?.latitude);
  const stationPoint=hasStation?project(station.longitude,station.latitude):null;
  const tubeLabel=(name,x,y,ink)=>{
    const fs=lettering*(innerWidth>=2500?1.35:1);
    g.font=fs+'px Consolas, monospace';
    const width=g.measureText(name).width,r=Math.min(w,h)*.438;
    if(Math.hypot(x-w/2,y-h/2)>Math.min(w,h)*.495)return;
    for(const baseline of [y+fs*1.25,y-fs*.5,y+2.4*fs]){
      const dy=Math.max(Math.abs(baseline-h/2),Math.abs(baseline-fs-h/2));
      const dx=Math.sqrt(Math.max(0,r*r-dy*dy));
      if(dx*2<width)continue;
      const left=clamp(x+6,w/2-dx,w/2+dx-width);
      label(g,name,left,baseline,ink,'left',lettering);return;
    }
  };
  if(local&&radarView?.cities!==false)for(const [x,y,name] of cities){
    const [px,py]=project(x,y);
    if(stationPoint&&Math.hypot(px-stationPoint[0],py-stationPoint[1])<lettering*3)continue;
    g.fillStyle=paperChart?'#47583a':'#bad4d9';g.fillRect(px,py,3,3);
    if(round)tubeLabel(name,px,py,'#c1d7d0');
    else label(g,name,px+6,py+lettering,paperChart?'#47583a':'#c1d7d0','left',lettering);
  }
  if(paperChart&&stationLink&&stationPoint&&focus){
    const destination=project(cursor?.longitude??focus.longitude,cursor?.latitude??focus.latitude);
    if(destination.every(Number.isFinite)&&Math.abs(destination[0]-stationPoint[0])<=180*longitudeScale){
      g.save();g.setLineDash([lettering*.86,lettering*.4]);
      line(g,[stationPoint,destination],'#943f20',Math.max(1.5,lettering*.12));
      g.restore();
    }
  }
  if(stationPoint){
    const [x,y]=stationPoint;
    g.strokeStyle=paperChart?'#154e62':'#96c5d6';g.strokeRect(x-markerSize,y-markerSize,markerSize*2,markerSize*2);
    const alignLeft=round&&x<w*.5;
    label(g,en?'STATION':'ESTAÇÃO',x+(alignLeft?-1:1)*(markerSize+5),y+lettering,paperChart?'#154e62':'#b3dce9',alignLeft?'right':'left',lettering);
  }
  const mark=paperChart?'#0d5265':maritime?'#afffc6':round?'#99ff61':amber;
  if(round){
    const r=Math.min(w,h)*.477;
    g.save();g.translate(w/2,h/2);
    for(let bearing=0;bearing<360;bearing+=5){
      const major=bearing%30===0;
      line(g,[[0,-r],[0,-r+(major?lettering*.75:lettering*.32)]],major?'#b5ffa6':'#65c378',major?2:1);
      g.rotate(Math.PI/36);
    }
    for(const [heading,txt] of [[0,'N'],[90,east],[180,'S'],[270,west]]){
      const a=heading*degrees,dist=r-2*lettering;
      label(g,txt,Math.sin(a)*dist,-Math.cos(a)*dist+lettering*.4,'#c3ff9b','center',lettering*1.1);
    }
    g.restore();
  }
  const ordered=round&&focus?[...visible.filter(point=>point!==focus),focus]:visible;
  for(const point of ordered){
    const [x,y]=project(point.longitude,point.latitude);
    const active=focus===point;
    if(trails&&point.trail?.length>1){
      const path=[];
      let previous=null;
      for(const entry of point.trail){
        const projected=project(entry.longitude,entry.latitude);
        if(previous&&Math.abs(projected[0]-previous[0])>w)path.push(null);
        path.push(projected);previous=projected;
      }
      line(g,path,paperChart?(active?'#994716':'#307490'):maritime?(active?'#75f1be':'#3f9676'):(active?'#ffc96c':'#c5a36280'),active?2:1.25);
    }
    if(Number.isFinite(point.course)&&point.knots>0){
      const angle=point.course*degrees;
      const length=paperChart?clamp(point.knots*latitudeScale/360,markerSize*2,markerSize*9):clamp(point.knots*(maritime?1.1:.08),13,46);
      line(g,[[x,y],[x+Math.sin(angle)*length,y-Math.cos(angle)*length]],mark,1);
    }
    if(paperChart){
      const oriented=Number.isFinite(point.course)&&point.knots>0;
      g.save();g.translate(x,y);
      if(oriented)g.rotate(point.course*degrees);
      g.fillStyle=active?'#9b3e17':mark;
      g.beginPath();
      if(oriented){
        g.moveTo(0,-markerSize*1.6);g.lineTo(markerSize,markerSize);g.lineTo(0,markerSize*.65);
        g.lineTo(-markerSize,markerSize);g.closePath();
      }else g.arc(0,0,markerSize,0,2*Math.PI);
      g.fill();g.restore();
    }else{
      line(g,[[x-markerSize,y],[x+markerSize,y]],mark,1.9);
      line(g,[[x,y-markerSize],[x,y+markerSize]],mark,1.9);
    }
    const name=point.name||point.callsign||point.mmsi||point.icao;
    if(round&&active){
      const info=[Number.isFinite(point.feet)?fmt(point.feet,0)+' ft':'',Number.isFinite(point.knots)?fmt(point.knots,0)+' kn':''].filter(Boolean).join('  ');
      const fs=lettering*(innerWidth>=2500?1.35:1),side=Math.max(10,markerSize*1.9);
      g.save();
      g.strokeStyle='#ffda50';g.lineWidth=2.5;g.strokeRect(x-side,y-side,2*side,2*side);
      // Choose the least obstructed quadrant for the selected aircraft's data block.
      const obstacles=visible.filter(p=>p!==point).map(p=>project(p.longitude,p.latitude));
      if(stationPoint)obstacles.push(stationPoint);
      if(local&&radarView?.cities!==false)for(const [lon,lat] of cities)obstacles.push(project(lon,lat));
      const score=([dx,dy])=>{
        const left=x+fs*(dx>0?3.6:-12.6),top=y+fs*(dy>0?1.7:-3.5);
        let cost=Math.hypot(left+fs*4.5-w/2,top+fs*1.35-h/2)/w;
        for(const [px,py] of obstacles)
          if(px<left+fs*9&&px+fs*5>left&&py+fs>top&&py-fs*2<top+fs*2.7)cost+=1;
        return cost;
      };
      const [tx,ty]=[[1,1],[-1,-1],[1,-1],[-1,1]].sort((a,b)=>score(a)-score(b))[0];
      const bx=x+tx*fs*2.6,by=y+ty*fs*2.6;
      line(g,[[x+tx*side,y+ty*side],[bx,by],[bx+tx*fs,by]],'#ffe87b',1.7);
      g.font='bold '+fs+'px Consolas, monospace';
      g.textAlign=tx>0?'left':'right';g.lineWidth=fs*.25;g.strokeStyle='#031108';g.lineJoin='round';
      for(const [text,dy,color] of [[name,0,'#ffe87b'],[info,1.18,'#b6ffa3']]){
        const px=bx+tx*fs*1.2,py=by+fs*(dy+.32);
        g.strokeText(text,px,py,w*.32);g.fillStyle=color;g.fillText(text,px,py,w*.32);
      }
      g.restore();continue;
    }
    if(active){
      g.strokeStyle=paperChart?'#8c3b15':amber;
      g.strokeRect(x-markerSize-4,y-markerSize-4,markerSize*2+8,markerSize*2+8);
      g.fillStyle=paperChart?'#fbecd1':'#171c15';
      g.font=(lettering*(innerWidth>=2500?1.35:1))+'px Consolas, monospace';
      const width=g.measureText(name).width;
      const left=clamp(x+markerSize+9,4,Math.max(4,w-width-13));
      const top=clamp(y-lettering-13,2,Math.max(2,h-lettering-10));
      g.fillRect(left,top,width+10,lettering+9);
      g.strokeRect(left,top,width+10,lettering+9);
      label(g,name,left+5,top+lettering+2,paperChart?'#713a1b':'#ffe4a1','left',lettering);
    }else if(round&&radarView?.labels!==false)tubeLabel(name,x,y,mark);
    else if(radarView?.labels!==false)label(g,name,x+markerSize+5,y-7,paperChart?mark:maritime?'#bdfbbd':round?mark:amber,'left',lettering);
  }
  if(!maritime&&!round)label(g,'N',w*.5,17,'#aedad4','center');
  if(paperChart&&dividers){
    chartProjection95.set(g.canvas,{longitude,latitude,longitudeScale,latitudeScale,w,h});
    if(rose){
      const origin=dividers[0]??{latitude,longitude};
      const lat=origin.latitude*degrees;
      const at=(bearing,nm)=>{
        const d=nm/3440.065,t=bearing*degrees;
        const phi=Math.asin(clamp(Math.sin(lat)*Math.cos(d)+Math.cos(lat)*Math.sin(d)*Math.cos(t),-1,1));
        const delta=Math.atan2(Math.sin(t)*Math.sin(d)*Math.cos(lat),Math.cos(d)-Math.sin(lat)*Math.sin(phi));
        return project(origin.longitude+delta/degrees,phi/degrees);
      };
      const safePath=(points,ink,width)=>{
        g.beginPath();
        points.forEach(([x,y],i)=>{
          if(!i||Math.abs(x-points[i-1][0])>180*longitudeScale)g.moveTo(x,y);else g.lineTo(x,y);
        });
        g.strokeStyle=ink;g.lineWidth=width;g.stroke();
      };
      g.save();
      const radius=rose.radius;
      safePath(Array.from({length:181},(_,i)=>at(i*2,radius)),'#075366',2);
      if(radius*latitudeScale/60>55){
        for(let a=0;a<360;a+=10){
          safePath([at(a,radius),at(a,radius*(a%30?.96:.90))],'#075366',a%30?1:2);
          if(!(a%90)){
            const [x,y]=at(a,radius*1.12);
            label(g,['N','L','S','O'][a/90],x,y+axisSize*.32,'#083e51','center',axisSize);
          }
        }
      }
      const path=Array.from({length:25},(_,i)=>at(rose.bearing,radius*i/24));
      safePath(path,'#fff3c8',5);safePath(path,'#b02a0a',2.5);
      for(const [x,y] of [path[0],path.at(-1)]){
        g.beginPath();g.arc(x,y,4,0,2*Math.PI);g.fillStyle='#ac210d';g.fill();
      }
      g.restore();
    }
    const ends=dividers.map(p=>project(p.longitude,p.latitude));
    g.save();
    if(ends.length===2&&Math.abs(ends[0][0]-ends[1][0])<180*longitudeScale){
      line(g,ends,'#fff5c9',5);g.setLineDash([9,5]);line(g,ends,'#a52318',3);g.setLineDash([]);
    }
    ends.forEach(([x,y],i)=>{
      g.beginPath();g.arc(x,y,markerSize+3,0,Math.PI*2);
      g.fillStyle='#fff1bf';g.fill();g.lineWidth=3;g.strokeStyle='#9d2412';g.stroke();
      label(g,i?'B':'A',x,y+lettering*.35,'#6e1307','center',lettering*.85);
    });
    g.restore();
  }
  if(paperChart){
    const nm=[1,2,5,10,20,50,100,200,500].filter(value=>value*latitudeScale/60<=w*.20).at(-1)??1;
    const pixels=nm*latitudeScale/60,x=w-22-pixels,y=h-27;
    line(g,[[x,y-5],[x,y],[x+pixels,y],[x+pixels,y-5]],chartInk,1.55);
    label(g,nm+' NM',x+pixels/2,y+15,chartInk,'center',axisSize);
  }
  if(round)g.save();
  if(round&&w<650){g.translate(w/2,h*.855);g.scale(Math.min(1,w/535),Math.min(1,w/535));g.translate(-w/2,-h*.88); }
  label(g,(cartography?'Natural Earth · 1:110m · ':local?'Costa esquemática · ':'Grade geográfica · ')+
    fmt(latitude,3)+'°, '+fmt(longitude,3)+'°',round?w*.5:12,round?h*.88:h-12,paperChart?chartInk:'#b0cbd3',round?'center':'left');
  if(round)g.restore();
}

export function globe(g,w,h,tick,kind='orbit') {
  g.fillStyle='#071821';g.fillRect(0,0,w,h);
  const cx=w*.5,cy=h*.51,r=Math.min(w*.36,h*.40);
  g.save();g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.clip();
  const gradient=g.createRadialGradient(cx-r*.25,cy-r*.25,r*.08,cx,cy,r);
  gradient.addColorStop(0,'#195167');gradient.addColorStop(1,'#031c32');
  g.fillStyle=gradient;g.fillRect(0,0,w,h);
  g.strokeStyle='#6ab3ae68';
  for(const a of [.22,.55,.88]){
    g.beginPath();g.ellipse(cx,cy,r*a,r,0,0,Math.PI*2);g.stroke();
    g.beginPath();g.ellipse(cx,cy,r,r*a,0,0,Math.PI*2);g.stroke();
  }
  const continent=[[-.75,-.31],[-.42,-.66],[-.17,-.52],[.04,-.47],[.12,-.13],[.54,-.22],[.61,.04],[.37,.35],[.19,.68],[-.03,.81],[-.15,.50],[-.11,.24],[-.32,.03],[-.37,-.19],[-.67,-.21],[-.75,-.31]];
  line(g,continent.map(([x,y])=>[cx+x*r,cy+y*r]),'#6ceba9',2);
  if(kind==='weather'){
    for(let i=0;i<70;i++){
      const x=cx + Math.cos(i*1.82)*(i*r/83),y=cy+Math.sin(i*1.11)*(i*r/83);
      g.fillStyle=i%4===0?'#eaf2ee41':'#c2dfef25';g.beginPath();
      g.ellipse(x,y,r*(.08+i%4*.04),r*.074,i,0,Math.PI*2);g.fill();
    }
  }else{
    g.save();g.translate(cx,cy);g.rotate(-.48);
    g.strokeStyle=amber;g.setLineDash([4,3]);g.beginPath();g.ellipse(0,0,r*1.25,r*.43,0,0,Math.PI*2);g.stroke();g.setLineDash([]);
    g.fillStyle=amber;g.fillRect(Math.cos(tick)*r*.91-3,Math.sin(tick)*r*.43-3,6,6);
    g.restore();
  }
  g.restore();
  g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.strokeStyle='#80c8d0';g.stroke();
  label(g,kind==='weather'?'IMAGEM GERADA · DEMONSTRAÇÃO':'ÓRBITA ILUSTRATIVA · DEMONSTRAÇÃO',w*.5,h-12,'#b6d6db','center');
}

function horizonStrip95(g,w,h,mask){
  if(!mask||w<=2*h||h<=250)return;
  const x=w*.764,y=h*.34,width=w*.205,height=h*.32,size=clamp(h/36,10,18);
  const ink=mask.pending?'#ffb54d':'#6fe1be';
  g.save();
  g.fillStyle='#081323bb';g.fillRect(x,y,width,height);
  label(g,mask.pending?'MÁSCARA · PRÉVIA':'MÁSCARA · GRAUS',x,y-size,'#ffd484','left',size);
  for(let i=0;i<=3;i++){
    const top=y+i*height/3;
    line(g,[[x,top],[x+width,top]],'#567295',1);
    label(g,String(90-i*30),x-6,top+4,'#cfe5f8','right',size*.78);
  }
  for(let i=0;i<=4;i++){
    const left=x+i*width/4;
    line(g,[[left,y],[left,y+height]],'#567295',1);
    label(g,'NLSON'[i],left,y+height+size*1.45,'#cfe5f8','center',size*.8);
  }
  const curve=Array.from({length:361},(_,i)=>[x+i*width/360,y+height*(1-mask.at(i)/90)]);
  g.beginPath();g.moveTo(x,y+height);
  for(const p of curve)g.lineTo(...p);
  g.lineTo(x+width,y+height);g.fillStyle=ink+'47';g.fill();
  line(g,curve,ink,2);g.restore();
}
export function referenceGlobe(g,w,h,observer,cartography,glass,mask=null,layers={}) {
  if(glass?.naturalWidth)g.drawImage(glass,0,0,w,h);
  else {g.fillStyle='#07121e';g.fillRect(0,0,w,h);}
  if(!cartography){
    label(g,'Cartografia local indisponível',w/2,h/2,'#a2bdcb','center');
    return;
  }
  const cx=w*.5,cy=h*.49,r=Math.min(w,h)*.41,radians=Math.PI/180;
  const lat0=observer.latitude*radians,lon0=observer.longitude*radians;
  const sin0=Math.sin(lat0),cos0=Math.cos(lat0);
  const project=(longitude,latitude)=>{
    const lat=latitude*radians,lon=longitude*radians-lon0;
    const sin=Math.sin(lat),cos=Math.cos(lat),near=Math.cos(lon)*cos;
    return sin0*sin+cos0*near>=0?[cx+r*Math.sin(lon)*cos,cy-r*(cos0*sin-sin0*near)]:null;
  };
  const ocean=g.createRadialGradient(cx-r*.3,cy-r*.35,r*.08,cx,cy,r);
  ocean.addColorStop(0,'#225069');ocean.addColorStop(.72,'#132f48');ocean.addColorStop(1,'#101e35');
  g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.fillStyle=ocean;g.fill();
  const steps=Array.from({length:181},(_,i)=>i*2-180);
  if(layers.grid!==false)for(let lat=-60;lat<=60;lat+=layers.grid||30)line(g,steps.map(lon=>project(lon,lat)),'#5792ad65',.8);
  if(layers.grid!==false)for(let lon=-180;lon<180;lon+=layers.grid||30)line(g,steps.slice(45,136).map(lat=>project(lon,lat)),'#5792ad65',.8);
  if(layers.borders!==false)for(const segment of cartography.borders??[]){
    const points=[];
    for(let i=0;i<segment.length;i+=2)points.push(project(segment[i],segment[i+1]));
    line(g,points,'#91b3c57f',1);
  }
  for(const segment of cartography.coast){
    const points=[];
    for(let i=0;i<segment.length;i+=2)points.push(project(segment[i],segment[i+1]));
    line(g,points,'#93e1c9',1.4);
  }
  g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.strokeStyle='#799fcf';g.lineWidth=1.4;g.stroke();
  g.fillStyle='#ffc86f';g.beginPath();g.arc(cx,cy,3.5,0,Math.PI*2);g.fill();
  horizonStrip95(g,w,h,mask);
  if(w>2*h&&h>250){
    const size=clamp(h/34,11,19);
    for(const [i,t] of ['ESTAÇÃO','LATITUDE',fmt(observer.latitude,4)+'°','LONGITUDE',fmt(observer.longitude,4)+'°','ALTITUDE',fmt(observer.height,0)+' m'].entries())
      label(g,t,w*.05,h*(.25+i*.08),i===0?'#ffda92':i%2?'#89a8ca':'#9bffde','left',i%2?size*.78:size);
  }
  if(layers.ticks!==false)for(let az=0;az<360;az+=5){
      const a=az*radians,major=az%30===0;
      const tick=d=>[cx+Math.sin(a)*d,cy-Math.cos(a)*d];
      line(g,[tick(r+3),tick(r+(major?12:6))],major?'#99fcdf':'#6996af',major?2:1);
  }
  label(g,'OBSERVADOR',cx+8,cy-7,'#ffe1a0','left',10);
  label(g,'Natural Earth · '+fmt(observer.latitude,3)+'°, '+fmt(observer.longitude,3)+'°',
    cx,h-12,'#b6d6db','center',11);
}

export function sky(g,w,h,position,points=[],glass,mask=null) {
  const cx=w*.5,cy=h*.5,r=Math.min(w,h)*.41;
  if(glass?.naturalWidth)g.drawImage(glass,0,0,w,h);
  else {g.fillStyle='#121629';g.fillRect(0,0,w,h);}
  for(let az=0;az<360;az+=15){
    const a=az*Math.PI/180,inner=r-(az%45===0?11:6);
    line(g,[[cx+Math.sin(a)*inner,cy-Math.cos(a)*inner],[cx+Math.sin(a)*r,cy-Math.cos(a)*r]],
      az%45===0?'#c1b6e0':'#646188',1);
  }
  for (const elev of [0,15,30,45,60,75]) {
    const ring=r*(1-elev/90);
    g.strokeStyle='#686087';g.beginPath();g.arc(cx,cy,ring,0,Math.PI*2);g.stroke();
    if(elev===0||elev%30===0)label(g,elev+'°',cx+ring-3,cy-5,'#d3c5f2','right');
  }
  line(g,[[cx-r,cy],[cx+r,cy]],'#6f7296');
  line(g,[[cx,cy-r],[cx,cy+r]],'#6f7296');
  for(const [name,x,y] of [['N',0,-1],['S',0,1],['L',1,0],['O',-1,0]])
    label(g,name,cx+x*(r+14),cy+y*(r+14)+4,'#e3d8f7','center',13);
  const pin=point=>{
    const az=point.azimuth*Math.PI/180, distance=(1-clamp(point.elevation,0,90)/90)*r;
    return [cx+Math.sin(az)*distance,cy-Math.cos(az)*distance];
  };
  horizonStrip95(g,w,h,mask);
  if(mask){
    const contour=Array.from({length:361},(_,azimuth)=>pin({azimuth,elevation:mask.at(azimuth)}));
    g.save();
    g.beginPath();g.arc(cx,cy,r,0,2*Math.PI);
    g.moveTo(...contour[0]);for(const p of contour)g.lineTo(...p);
    g.fillStyle=mask.pending?'#ff9e3038':'#58dcb62e';g.fill('evenodd');
    line(g,contour,mask.pending?'#ffb54d':'#6fe1be',Math.max(1.6,r/145));
    if(w>2*h&&h>250){
      const size=clamp(h/34,11,19),col=w*.045;
      label(g,mask.pending?'PRÉVIA':'HORIZONTE',col,h*.17,'#ffd484','left',size);
      for(let i=0;i<8;i++){
        const y=h*(.25+i*.072);
        label(g,['N','NE','L','SE','S','SO','O','NO'][i],col,y,'#d6e8ff','left',size);
        label(g,fmt(mask.at(i*45),1)+'°',w*.215,y,mask.pending?'#ffb54d':'#6fe1be','right',size);
      }
    }
    g.restore();
  }
  if(points.length>1)line(g,points.map(pin),cyan,2);
  if(position&&position.elevation>=0){
    const [x,y]=pin(position);
    g.strokeStyle=amber;g.lineWidth=2;g.beginPath();g.arc(x,y,6,0,Math.PI*2);g.stroke();
    line(g,[[x-11,y],[x+11,y],null,[x,y-11],[x,y+11]],amber);
  }
  label(g,position&&position.elevation<0?'SATÉLITE ABAIXO DO HORIZONTE':'AZIMUTE E ELEVAÇÃO',w*.5,h-10,'#d3c5f2','center');
}
