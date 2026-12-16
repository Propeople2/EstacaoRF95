// Frequencies in integer kHz. Hysteresis applies only inside the profile's outer limits.
const profiles={
  'FM comercial':{min:87500,split:98000,max:108000,margin:100,ports:['A1','A2']},
  'Bancada UHF':{min:430000,split:435000,max:440000,margin:50,ports:['B1','B2']}
};
export const profileNames=Object.keys(profiles);
export class SimulatedAntennaSwitch{
  constructor(){
    this.profile='';this.active=false;this.port=null;this.failure=false;this.blocked=false;this.history=[];
  }
  configure(name){
    this.cancel();
    this.profile=Object.hasOwn(profiles,name)?name:'';
  }
  get limits(){return profiles[this.profile];}
  cancel(){this.active=false;this.port=null;this.blocked=false;this.failure=false;}
  preview(mhz){
    const p=this.limits,k=Math.round(mhz*1e6)/1000;
    if(!p||!Number.isFinite(k)||k<p.min||k>p.max)return null;
    if(this.port===p.ports[0] && k<p.split+p.margin)return this.port;
    if(this.port===p.ports[1] && k>p.split-p.margin)return this.port;
    return p.ports[k<p.split?0:1];
  }
  tune(mhz){
    if(!this.active||this.blocked)return;
    const target=this.preview(mhz);
    if(!target||target===this.port)return;
    const failed=this.failure;
    this.failure=false;this.blocked=failed;this.port=failed?null:target;
    this.history.push({mhz,target,failed,profile:this.profile});
    if(this.history.length>100)this.history.shift();
  }
}
