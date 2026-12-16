const radians=Math.PI/180;
const equator=6378137, pole=6356752.31414, satellite=35786023+equator;
const axisRatio=(equator/pole)**2;

export function abiMapPixel(grid,longitude,latitude) {
  const lat=latitude*radians, delta=(longitude-grid.longitudeOrigin)*radians;
  const sin=Math.sin(lat),cos=Math.cos(lat);
  const normal=equator/Math.sqrt(cos*cos+sin*sin/axisRatio);
  const x=normal*cos*Math.cos(delta),y=normal*cos*Math.sin(delta),z=normal*sin/axisRatio;
  const distance=satellite-x;
  if(distance*x<y*y+axisRatio*z*z)return null;
  const scanX=Math.atan2(y,Math.hypot(distance,z));
  const scanY=Math.atan2(z,distance);
  return [(scanX-grid.xOrigin)/grid.xStep+.5,(scanY-grid.yOrigin)/grid.yStep+.5];
}

export function projectAbiMap({width,height,grid},cartography) {
  const project=(lon,lat)=>abiMapPixel(grid,lon,lat);
  const paths=lines=>{
    const result=[];
    for(const line of lines){
      let segment=[];
      for(let i=0;i<line.length;i+=2){
        const point=project(line[i],line[i+1]);
        if(point)segment.push(...point);
        else{
          if(segment.length>2)result.push(segment);
          segment=[];
        }
      }
      if(segment.length>2)result.push(segment);
    }
    return result;
  };
  const cities=[];
  for(const [name,lon,lat] of cartography.cities){
    const point=project(lon,lat);
    if(!point)continue;
    const [x,y]=point;
    if(x<4||y<4||x>=width*.98||y>=height-4)continue;
    if(!cities.some(([,column,row])=>Math.abs(x-column)<width*.08&&Math.abs(y-row)<height*.04))
      cities.push([name,x,y]);
  }
  const graticule=[];
  for(let lon=-180;lon<180;lon+=10){
    const line=[];
    for(let lat=-89;lat<=89;lat++)line.push(lon,lat);
    graticule.push(line);
  }
  for(let lat=-80;lat<=80;lat+=10){
    const line=[];
    for(let lon=-180;lon<=180;lon++)line.push(lon,lat);
    graticule.push(line);
  }
  return {width,height,coast:paths(cartography.coast),borders:paths(cartography.borders),cities,
    graticule:paths(graticule)};
}
