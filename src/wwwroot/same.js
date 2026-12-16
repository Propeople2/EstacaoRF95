const header=/^ZCZC-([A-Z]{3})-([A-Z]{3})-((?:\d{6}-){0,30}\d{6})\+(\d{2})(\d{2})-(\d{3})(\d{2})(\d{2})-([\x20-\x7e]{8})-$/;

export function readSameRecords(lines){
  const rows=[];
  for(const raw of lines){
    if(raw==='NNNN'){
      rows.push({kind:'end',raw});
      continue;
    }
    const match=header.exec(raw);
    if(!match)continue;
    const [,originator,event,areas,validHours,validMinutes,issueDay,issueHour,issueMinute,station]=match;
    const durationMinutes=Number(validHours)*60+Number(validMinutes);
    const day=Number(issueDay),hour=Number(issueHour),minute=Number(issueMinute);
    const issue=day>=1&&day<=366&&hour<24&&minute<60?{day,hour,minute}:null;
    rows.push({kind:'header',originator,event,areas:areas.split('-'),durationMinutes,issue,station:station.trim(),raw});
  }
  return rows;
}
