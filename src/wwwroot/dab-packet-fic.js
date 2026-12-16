// ETSI EN 300 401, FIG 0/2, 0/3, 0/8, 0/13 and 0/14.
export function packetDirectory(){
  const services=new Map(),components=new Map(),links=new Map(),audioLinks=new Map(),apps=new Map(),schemes=new Map();
  let invalid=false;
  function register(table,key,value){
    if(table.has(key)&&JSON.stringify(table.get(key))!==JSON.stringify(value)){
      invalid=true;
    }else table.set(key,value);
  }
  function add(fib){
    const fail=()=>{throw Error('Sinalização de pacotes DAB incompleta.');};
    for(let p=0;p<30&&fib[p]!==255;){
      const header=fib[p++],end=p+(header&31);
      if(end>30||end===p)fail();
      const flag=fib[p++];
      if((header>>5)!==0||flag&192){p=end;continue;}
      const extension=flag&31,wide=!!(flag&32);
      const read=n=>{
        if(p+n>end)fail();
        let number=0;
        while(n--)number=number*256+fib[p++];
        return number;
      };
      while(p<end){
        if(extension===2){
          const sid=read(wide?4:2),flags=read(1);
          for(let i=0;i<(flags&15);i++){
            const media=read(2);
            if(media>>14!==3)continue;
            const scid=media>>2&4095;
            register(services,sid+':'+scid,{sid,scid,primary:!!(media&2),protected:!!((flags&112)||(media&1))});
          }
        }else if(extension===3){
          const id=read(2),type=read(1),location=read(2);
          if(id&1)read(2);
          register(components,id>>4,{channel:location>>10,address:location&1023,type,protected:!!(id&1)});
        }else if(extension===8){
          const sid=read(wide?4:2),short=read(1),first=read(1);
          const key=sid+':'+(short&15);
          if(first&128)register(links,key,((first&15)<<8)|read(1));
          else register(audioLinks,key,first&63);
          if(short&128)read(1);
        }else if(extension===13){
          const sid=read(wide?4:2),descriptor=read(1);
          for(let i=0;i<(descriptor&15);i++){
            const app=read(2);
            if((app&31)>end-p)fail();
            const kind=app>>5;
            if(kind===2||kind===7||kind===0x44a)register(apps,kind+':'+sid+':'+(descriptor>>4),Array.from(fib.subarray(p,p+(app&31))));
            p+=app&31;
          }
        }else if(extension===14){
          const entry=read(1);
          register(schemes,entry>>2,entry&3);
        }else p=end;
      }
    }
  }
  function list(labels,kind=2){
    if(invalid)return [];
    const result=[];
    for(const service of services.values()){
      const {sid,scid,primary}=service,component=components.get(scid);
      if(!component||service.protected||component.protected||component.type!==(kind===0x44a?61:60)||
        component.address<1||component.address>=1022)continue;
      let app=primary?apps.get(kind+':'+sid+':0'):undefined;
      for(let i=0;!app&&i<16;i++)if(links.get(sid+':'+i)===scid)app=apps.get(kind+':'+sid+':'+i);
      if(app)result.push({id:scid,sid,...component,scheme:schemes.get(component.channel)??null,
        ...(kind===0x44a?{appData:app}:{}),
        label:labels.find(l=>l.id===sid&&l.kind!=='Ensemble')?.label??'Serviço '+sid});
    }
    return result;
  }
  function slideshowType(sid,channel){
    if(invalid)return null;
    let app=apps.get('2:'+sid+':0');
    for(let i=0;i<16;i++)if(audioLinks.get(sid+':'+i)===channel){
      app=apps.get('2:'+sid+':'+i);
      break;
    }
    if(!app?.length)return 12;
    const [flags,descriptor]=app,type=flags&31;
    return app.length>=2&&!(flags&128)&&descriptor===60&&type>=4&&type<=29&&![13,14,15].includes(type)?type:null;
  }
  function audioApp(kind,sid,channel){
    if(invalid)return null;
    let shortId=0;
    for(let i=0;i<16;i++)if(audioLinks.get(sid+':'+i)===channel){shortId=i;break;}
    const primaryLink=audioLinks.get(sid+':0');
    if(shortId===0&&primaryLink!=null&&primaryLink!==channel)return null;
    return apps.get(kind+':'+sid+':'+shortId);
  }
  function journalinePad(sid,channel){
    const app=audioApp(0x44a,sid,channel);
    if(!app||app.length<4||(app[0]&224)||(app[1]&192))return null;
    const type=app[0]&31;
    if(!(type>=4&&type<=10||type>=16&&type<=29))return null;
    return {type,appData:app.slice(2)};
  }
  function spiPad(sid,channel){
    const app=audioApp(7,sid,channel);
    if(!app||app.length<3||app[0]&224||app[1]!==60)return null;
    const type=app[0]&31;
    if(!(type>=4&&type<=10||type===12||type>=16&&type<=29))return null;
    const terminator=app.indexOf(0,2),profiles=app.slice(2,terminator<0?undefined:terminator);
    if(!profiles.length||profiles.some((value,index)=>![1,2].includes(value)||index>0&&value<=profiles[index-1]))return null;
    return {type,profiles};
  }
  return {add:fib=>{if(!invalid)try{add(fib);}catch{invalid=true;}},list,slideshowType,journalinePad,spiPad};
}
