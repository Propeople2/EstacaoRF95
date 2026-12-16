// A queue holds candidates for one source/band. Time is sampled on update
// and move, never by getters. An idle UI can call update([], now) to age it.
export class DiscoveryQueue {
  #tolerance;
  #ttl;
  #rows=[];
  #ignored=[];
  #trail=[];
  #cursor=-1;
  #order='discovery';
  #serial=0;
  #wrapped=false;

  constructor({toleranceMHz=.05,ttlMs=300000}={}){
    if(!Number.isFinite(toleranceMHz)||toleranceMHz<0)throw new RangeError('toleranceMHz');
    if(!(ttlMs>0)||typeof ttlMs!=='number')throw new RangeError('ttlMs');
    this.#tolerance=toleranceMHz;
    this.#ttl=ttlMs;
  }

  get current(){return this.#trail[this.#cursor]?.row??null;}
  get items(){return this.#rows.map(entry=>entry.row);}
  get wrapped(){return this.#wrapped;}

  #match(entries,row){
    // Prefer the exact identity, then the nearest compatible channel.
    // An anchor avoids merging two stations through a chain of drifting hits.
    let nearest=null,distance=Infinity;
    for(const entry of entries){
      if(row.id!=null&&entry.id!=null){
        if(entry.id===row.id)return entry;
        continue;
      }
      const d=Math.abs(entry.anchor-row.frequency);
      if(d<distance&&d<=this.#tolerance+1e-10){nearest=entry;distance=d;}
    }
    return nearest;
  }

  #prune(keep){
    if(this.#rows.every(keep))return;
    const previous=this.#trail[this.#cursor];
    const gap=previous?.next;
    const removed=previous&&!gap&&!keep(previous);
    let next=gap;
    if(removed||gap&&!keep(gap)){
      const index=this.#rows.indexOf(gap||previous);
      next=this.#rows.slice(index+1).find(keep)??this.#rows.find(keep);
    }
    this.#rows=this.#rows.filter(keep);
    if(!this.#rows.length){
      this.#trail=[];this.#cursor=-1;return;
    }
    if(!previous)return;
    const before=this.#trail.slice(0,this.#cursor).filter(e=>!e.next&&keep(e));
    const after=this.#trail.slice(this.#cursor+1).filter(e=>!e.next&&keep(e));
    this.#cursor=before.length;
    this.#trail=[...before,next?{next}:previous,...after];
  }

  update(rows,now=Date.now(),replace=false){
    this.#wrapped=false;
    this.#prune(e=>now-e.seen<this.#ttl);
    const batch=new Set();
    for(const row of rows){
      if(!Number.isFinite(row?.frequency)||this.#match(this.#ignored,row))continue;
      let entry=this.#match(this.#rows,row);
      if(!entry){
        entry={anchor:row.frequency,id:row.id,serial:this.#serial++,created:now};
        this.#rows.push(entry);
      }
      entry.id??=row.id;
      entry.seen=now;
      // Keep the best duplicate in this sweep. A later sweep can also
      // lower the measured quality of a previously strong channel.
      if(!batch.has(entry)||quality(row)>quality(entry.row))entry.row={...row};
      if(entry.id!=null)entry.row.id=entry.id;
      batch.add(entry);
    }
    if(replace)this.#prune(entry=>batch.has(entry));
    this.orderBy(this.#order);
    return this.items;
  }

  orderBy(key){
    const value=key==='frequency'?e=>e.row.frequency:
      key==='new'?e=>-e.created:
      key==='score'||key==='level'?e=>Number.isFinite(e.row[key])?-e.row[key]:Infinity:
      key==='discovery'?e=>e.serial:null;
    if(!value)throw new RangeError('orderBy');
    this.#order=key;
    this.#rows.sort((a,b)=>value(a)-value(b)||a.serial-b.serial);
    return this.items;
  }

  ignore(item=this.current){
    if(!Number.isFinite(item?.frequency))return;
    const e=this.#match(this.#rows,item);
    const anchor=e?.anchor??item.frequency,id=e?.id??item.id;
    if(!this.#match(this.#ignored,{id,frequency:anchor}))this.#ignored.push({id,anchor});
    if(e)this.#prune(other=>other!==e);
    this.#wrapped=false;
  }

  clearIgnored(){this.#ignored=[];}

  move(step,now=Date.now()){
    this.#wrapped=false;
    this.#prune(e=>now-e.seen<this.#ttl);
    const n=this.#rows.length;
    if(!n)return null;
    if(!Number.isSafeInteger(step))throw new RangeError('step');
    if(n===1&&step){
      this.#wrapped=!!this.current||Math.abs(step)>1;
      this.#trail=[this.#rows[0]];
      this.#cursor=0;
      return this.current;
    }
    const direction=Math.sign(step);
    for(let i=0;i<Math.abs(step);i++){
      const old=this.#trail[this.#cursor];
      const index=this.#rows.indexOf(old?.next??old);
      const target=index<0?(direction>0?0:n-1):
        index+(old.next&&direction>0?0:direction);
      const normal=this.#rows[(target+n)%n];
      const visited=this.#trail[this.#cursor+direction];
      if((visited??normal)===normal&&(target<0||target>=n))this.#wrapped=true;
      if(visited){
        if(old.next)this.#trail.splice(this.#cursor,1);
        if(!old.next||direction<0)this.#cursor+=direction;
      }else if(old?.next){
        this.#trail[this.#cursor]=normal;
      }else if(direction<0){
        this.#trail.unshift(normal);this.#cursor=0;
      }else{
        this.#trail.push(normal);this.#cursor++;
      }
      // Keep long-running automatic scans bounded.
      if(this.#trail.length>256){
        if(direction>0){this.#trail.shift();this.#cursor--;}
        else this.#trail.pop();
      }
    }
    return this.current;
  }
}

function quality(row){
  return Number.isFinite(row.score)?row.score:Number.isFinite(row.level)?row.level:-Infinity;
}
