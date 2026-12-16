// NGA EGM96 15′ grid, distributed in GTX format by OSGeo/proj-datumgrid (public domain).
const rows=721,columns=1440,step=.25,headerBytes=40;
export const egm96Sha256='c02a6eb70a7a78efebe5adf3ade626eb75390e170bb8b3f36136a2c28f5326a0';

export async function readEgm96Grid(buffer){
  const grid=new DataView(buffer);
  if(grid.byteLength!==headerBytes+rows*columns*4||grid.getFloat64(0)!==-90||grid.getFloat64(8)!==-180||
    grid.getFloat64(16)!==step||grid.getFloat64(24)!==step||grid.getInt32(32)!==rows||grid.getInt32(36)!==columns)
    throw Error('Grade EGM96 incompatível.');
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
  if(Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('')!==egm96Sha256)
    throw Error('A grade EGM96 não passou na verificação de integridade.');
  const sample=(row,column)=>grid.getFloat32(headerBytes+4*(row*columns+column));
  return (latitude,longitude)=>{
    if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
    const y=(latitude+90)/step,x=((longitude+180)%360)/step;
    const row=Math.min(rows-2,Math.floor(y)),column=Math.floor(x),next=(column+1)%columns;
    const t=x-column,u=y-row;
    const south=sample(row,column)*(1-t)+sample(row,next)*t;
    const north=sample(row+1,column)*(1-t)+sample(row+1,next)*t;
    return south*(1-u)+north*u;
  };
}
