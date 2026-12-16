const order=255,parity=24,capacity=12;
const powers=new Uint8Array(order*2),logs=new Uint8Array(256);
for(let index=0,value=1;index<order;index++){
  powers[index]=powers[index+order]=value;
  logs[value]=index;
  value<<=1;
  if(value&0x100)value^=0x11d;
}
const multiply=(a,b)=>a&&b?powers[logs[a]+logs[b]]:0;
const divide=(a,b)=>a?powers[logs[a]+order-logs[b]]:0;

function evaluate(coefficients,x){
  let result=0;
  for(let index=coefficients.length-1;index>=0;index--)result=multiply(result,x)^coefficients[index];
  return result;
}

function syndromes(word){
  return Uint8Array.from({length:parity},(_,exponent)=>evaluate(word,powers[exponent]));
}

function locateErrors(syndrome){
  const locator=Uint8Array.of(1,...new Uint8Array(parity));
  let previous=locator.slice(),degree=0,shift=1,scale=1;
  for(let step=0;step<parity;step++){
    let discrepancy=syndrome[step];
    for(let index=1;index<=degree;index++)discrepancy^=multiply(locator[index],syndrome[step-index]);
    if(!discrepancy){shift++;continue;}
    const before=locator.slice(),ratio=divide(discrepancy,scale);
    for(let index=0;index+shift<=parity;index++)locator[index+shift]^=multiply(ratio,previous[index]);
    if(degree*2<=step){
      degree=step+1-degree;
      previous=before;
      scale=discrepancy;
      shift=1;
    }else shift++;
  }
  if(degree>capacity)return null;
  const positions=[],polynomial=locator.subarray(0,degree+1);
  for(let position=0;position<order;position++){
    if(evaluate(polynomial,powers[order-position])===0)positions.push(position);
  }
  return positions.length===degree?positions:null;
}

function solveMagnitudes(positions,syndrome){
  const size=positions.length;
  const matrix=Array.from({length:size},(_,row)=>Uint8Array.of(
    ...positions.map(position=>powers[(row*position)%order]),syndrome[row]));
  for(let column=0;column<size;column++){
    const pivot=matrix.findIndex((row,index)=>index>=column&&row[column]!==0);
    if(pivot<0)return null;
    [matrix[column],matrix[pivot]]=[matrix[pivot],matrix[column]];
    const lead=matrix[column],factor=lead[column];
    for(let i=column;i<=size;i++)lead[i]=divide(lead[i],factor);
    for(let row=0;row<size;row++){
      if(row===column)continue;
      const target=matrix[row],coefficient=target[column];
      for(let i=column;i<=size;i++)target[i]^=multiply(coefficient,lead[i]);
    }
  }
  return matrix.map(row=>row[size]);
}

function correctWord(word,dataLength){
  const syndrome=syndromes(word);
  if(syndrome.every(value=>value===0))return [];
  const positions=locateErrors(syndrome);
  if(!positions||positions.some(position=>position>=parity+dataLength))return null;
  const magnitudes=solveMagnitudes(positions,syndrome);
  if(!magnitudes||magnitudes.some(value=>!value))return null;
  positions.forEach((position,index)=>{word[position]^=magnitudes[index];});
  return syndromes(word).every(value=>value===0)?positions:null;
}

export function correctRs41(bytes){
  const counts=[],corrected=[];
  const dataLength=(bytes.length-56)/2;
  for(let parityLane=0;parityLane<2;parityLane++){
    const parityStart=8+parityLane*parity;
    const word=new Uint8Array(order);
    word.set(bytes.subarray(parityStart,parityStart+parity));
    for(let i=0;i<dataLength;i++)word[parity+i]=bytes[56+i*2+parityLane];
    const positions=correctWord(word,dataLength);
    counts.push(positions?.length??null);
    for(const position of positions??[]){
      const offset=position<parity?parityStart+position:56+2*(position-parity)+parityLane;
      bytes[offset]=word[position];
      corrected.push(offset);
    }
  }
  return {counts,corrected:corrected.sort((a,b)=>a-b),valid:counts.every(count=>count!==null)};
}
