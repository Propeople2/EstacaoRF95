const minimumDrag = 4;
let sensitivity=()=>1;
let detent129, pitch129;
export function configureDetents129(callback,spacing){detent129=callback;pitch129=spacing;}
export function configureSensitivity(read){sensitivity=read;}
const radiansToDegrees = 180 / Math.PI;

// A chord through the hub has no reliable direction. Re-anchor on the far
// side instead of interpreting a missed pointer sample as half a revolution.
function angularStep(d,x,y) {
  const dx=x-d.x,dy=y-d.y,len2=dx*dx+dy*dy;
  if(!len2)return 0;
  const nearest=Math.max(0,Math.min(1,-(d.x*dx+d.y*dy)/len2));
  if(Math.hypot(d.x+nearest*dx,d.y+nearest*dy)<d.deadZone)return 0;
  return Math.atan2(d.x*y-d.y*x,d.x*x+d.y*y)*radiansToDegrees;
}

export function bindRotaries(root, turn, selector='[data-rotary]') {
  let drag;
  let frame = 0;
  let suppressClick;

  function flush() {
    frame=0;
    if(!drag?.moved||drag.sent===drag.total)return;
    if(detent129){
      const pitch=pitch129(drag.control);
      if(Math.trunc(drag.total/pitch)!==Math.trunc(drag.sent/pitch))detent129(drag.control,drag.total);
    }
    drag.sent=drag.total;
    turn(drag.control,drag.total,'move');
  }

  function move(event){
    if(!drag||event.pointerId!==drag.id)return;
    if(!drag.control.isConnected||drag.control.disabled){cancel();return;}
    const x=event.clientX-drag.center.x,y=event.clientY-drag.center.y;
    if(!drag.moved&&Math.hypot(x-drag.downX,y-drag.downY)<minimumDrag)return;
    drag.moved=true;
    drag.control.classList.add('is-turning');
    drag.control.classList.toggle('fine68',event.shiftKey);
    const mode=event.shiftKey?'fine':'normal';
    if(document.body.dataset.turn68!==mode)document.body.dataset.turn68=mode;
    const delta=drag.angular?angularStep(drag,x,y):((x-drag.x)-(y-drag.y))*1.55;
    drag.total+=delta*drag.factor*(event.shiftKey ? 0.2 : 1);
    drag.x=x;drag.y=y;
    if(!frame)frame=requestAnimationFrame(flush);
  }

  function finish(event){
    if(!drag||event.pointerId!==drag.id)return;
    const cancelled=event.type!=='pointerup'||!drag.control.isConnected||drag.control.disabled;
    if(!cancelled)move(event);
    if(!drag)return;
    const {control,moved,total,id,listeners}=drag;
    listeners.abort();
    delete document.body.dataset.turn68;
    cancelAnimationFrame(frame);
    if(moved&&!cancelled)flush();
    if(moved||cancelled)suppressClick=control;
    drag=null;
    frame=0;
    control.classList.remove('is-turning','fine68');
    if(control.hasPointerCapture(id))control.releasePointerCapture(id);
    turn(control,total,moved&&!cancelled?'commit':'cancel');
  }
  function cancel(){
    if(drag)finish({type:'cancel',pointerId:drag.id});
  }
  root.addEventListener('pointerdown',event=>{
    const control=event.target.closest(selector);
    if(!control||control.disabled||control.getAttribute('aria-disabled')==='true'||!event.isPrimary||event.button!==0)return;
    if(drag&&!drag.control.isConnected)cancel();
    if(drag)return;
    const rect=control.getBoundingClientRect();
    const center={x:rect.left+rect.width/2,y:rect.top+rect.height/2};
    const x=event.clientX-center.x,y=event.clientY-center.y;
    const deadZone=Math.min(rect.width,rect.height)*.19;
    control.setPointerCapture(event.pointerId);
    const listeners=new AbortController(),options={signal:listeners.signal,capture:true};
    drag={control,id:event.pointerId,center,x,y,downX:x,downY:y,deadZone,factor:sensitivity(control),
      angular:Math.hypot(x,y)>deadZone,total:0,sent:0,moved:false,listeners};
    suppressClick=null;
    window.addEventListener('pointermove',move,options);
    for(const name of ['pointerup','pointercancel','lostpointercapture'])
      window.addEventListener(name,finish,options);
    window.addEventListener('blur',cancel,{signal:listeners.signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel();},options);
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel();}
    },options);
    turn(control,0,'start');
  });
  root.addEventListener('click',event=>{
    if(!suppressClick||event.detail===0||!suppressClick.contains(event.target))return;
    suppressClick=null;
    event.preventDefault();
    event.stopPropagation();
  },true);
}
