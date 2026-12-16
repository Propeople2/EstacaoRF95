// MRZN public version-1 telemetry, applied only to an AX.25 frame with valid FCS.
// https://mrz-sat.unah.edu.hn/english/radio-club/technical-parameters/
const modes={1:'SAFE',2:'SAFE_ENTRY',3:'SAFE_CONTROL',4:'SAFE_NO_CONTROL',5:'IDLE',
  6:'MISSION',7:'DATA',8:'HELL',9:'DATA_UPLINK',11:'MISSION_PHOTO',12:'MISSION_QSL'};
const attitudeStates=['ROOT','RUN','TRIGGER','IDLE','NOT_INIT'];
const beaconProfiles={0:'off',1:'text',3:'not-applied'};

export function readMrznTelemetry(frame){
  const [destination,source]=frame.addresses;
  if(source!=='HR0UNA-1'||destination!=='CQ'||frame.control!==3||
    frame.data.length!==74||frame.data[0]!==0xf0||frame.data[1]!==1)return null;

  const data=new DataView(frame.data.buffer,frame.data.byteOffset+1,73);
  const u16=offset=>data.getUint16(offset,true),i16=offset=>data.getInt16(offset,true);
  const u32=offset=>data.getUint32(offset,true);
  const validity=u16(3),mode=data.getUint8(2);
  const fresh=bit=>(validity&bit)!==0;
  const radioTemperature=i16(43);
  const panelTemperature=(offset)=>{
    const raw=i16(offset);
    return raw===-32768?null:raw/100;
  };
  const attitude=data.getUint8(69),beacon=data.getUint8(70),nadir=u16(71);
  const axes=['x','y','z'],panelPlusFirst=['x+','y+','z+','x-','y-','z-'];
  const panelPaired=['x-','x+','y-','y+','z-','z+'];
  const values=(names,offset,read)=>Object.fromEntries(names.map((name,index)=>[name,read(offset+index*2)]));
  return {mission:'MRZN',version:1,sequence:data.getUint8(1),mode,modeName:modes[mode]??null,validity,
    uptimeSeconds:fresh(1)?u32(5):null,resets:fresh(1)?u16(9):null,
    batteryMv:fresh(2)?u16(11):null,batteryMa:fresh(2)?i16(13):null,
    batteryTemperatureC:fresh(2)?i16(15)/100:null,
    epsTemperatureC:fresh(4)?i16(17)/100:null,panelCurrentMa:fresh(4)?values(panelPaired,19,u16):null,
    packetsReceived:fresh(8)?u32(31):null,packetsWithCrcError:fresh(16)?u32(35):null,
    packetsTransmitted:fresh(32)?u32(39):null,
    radioTemperatureC:fresh(64)&&radioTemperature!==-32768?radioTemperature/100:null,
    gyroDegreesPerSecond:fresh(128)?values(axes,45,offset=>i16(offset)/100):null,
    magneticFieldNt:fresh(256)?values(axes,51,offset=>i16(offset)*10):null,
    panelTemperatureC:fresh(512)?values(panelPlusFirst,57,panelTemperature):null,
    attitude:{raw:attitude,state:attitudeStates[attitude&15]??null,bDot:!!(attitude&16),
      backupBDot:!!(attitude&32),nadirPointing:!!(attitude&64)},
    beacon:{raw:beacon,identityWritten:!!(beacon&1),identityError:!!(beacon&2),
      profile:beaconProfiles[(beacon>>>2)&3]??null,configurationError:!!(beacon&16),
      callsignFromSd:!!(beacon&32),windowOpen:!!(beacon&64),configuring:!!(beacon&128)},
    cameraNadirOffsetDegrees:fresh(1024)&&nadir!==0xffff?nadir/100:null};
}
