import {isolateTvProgram} from './tv-program.js';

self.onmessage=async({data})=>{
  try{
    const {file,result,selection}=data;
    const video=isolateTvProgram(new Uint8Array(await file.arrayBuffer()),result,selection);
    self.postMessage({video});
  }catch(error){self.postMessage({error:error.message});}
};
