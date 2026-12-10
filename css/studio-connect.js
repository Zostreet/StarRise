(function(root,factory){"use strict";const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.StarRiseStudioConnect=api;})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  // STARRISE_CONNECT: pure helpers for the open-studio connections
  // (Web MIDI messages, Standard MIDI File import/export, device lists).
  // No DOM, no audio graph: everything here is testable in Node.

  // General MIDI drum notes for the 16 StarRise pads (channel 10).
  const PAD_MIDI_NOTES=[36,38,42,46,39,45,37,70,60,61,49,51,36,38,42,46];
  const NOTE_NAMES=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
  function noteName(note){const n=Math.max(0,Math.min(127,Math.round(note)||0));return NOTE_NAMES[n%12]+(Math.floor(n/12)-1);}

  // Parse one Web MIDI message. Returns {type:'noteon'|'noteoff'|'other',...}.
  function parseMidiMessage(data){
    if(!data||data.length<1)return{type:"other"};
    const status=data[0]&0xf0,channel=data[0]&0x0f;
    if(status===0x90&&data.length>=3){
      const note=data[1]&0x7f,velocity=data[2]&0x7f;
      return velocity>0?{type:"noteon",channel,note,velocity}:{type:"noteoff",channel,note,velocity:0};
    }
    if(status===0x80&&data.length>=3)return{type:"noteoff",channel,note:data[1]&0x7f,velocity:data[2]&0x7f};
    return{type:"other",channel,status};
  }

  // Which pad (0-15) a drum-channel note hits, or -1. Notes 36-51 map
  // straight onto the 16 pads (MPC-style); GM drum notes map by sound.
  // GM drum notes map by sound first (38 = snare -> pad 1); other notes
  // in 36-51 map straight onto the pads (MPC-style chromatic layout).
  function padForMidiNote(note){
    const gm={35:0,36:0,38:1,40:1,42:2,44:2,46:3,39:4,41:5,43:5,45:5,47:5,37:6,70:7,54:7,49:10,57:10,51:11,59:11};
    if(Object.prototype.hasOwnProperty.call(gm,note))return gm[note];
    if(note>=36&&note<=51)return note-36;
    return -1;
  }

  function shapeDevices(devices){
    const inputs=[],outputs=[];
    for(const d of devices||[]){
      if(!d)continue;
      const entry={deviceId:String(d.deviceId||""),label:String(d.label||"").trim(),groupId:String(d.groupId||"")};
      if(d.kind==="audioinput")inputs.push(entry);
      else if(d.kind==="audiooutput")outputs.push(entry);
    }
    const name=(list,kind)=>list.map((e,i)=>({...e,label:e.label||(kind+" "+(i+1))}));
    return{inputs:name(inputs,"Microphone"),outputs:name(outputs,"Output")};
  }

  // ---- Standard MIDI File (SMF) reading ----
  function readVarLen(bytes,pos){
    let value=0,read=0;
    while(pos+read<bytes.length&&read<5){
      const b=bytes[pos+read++];value=(value<<7)|(b&0x7f);
      if(!(b&0x80))break;
    }
    return{value,read};
  }
  // Returns {format,ppq,bpm,notes:[{note,velocity,channel,startSec,endSec}],durationSec}
  // Notes carry absolute seconds using the file's tempo map (default 120 BPM).
  function parseMidiFile(input){
    const bytes=input instanceof Uint8Array?input:new Uint8Array(input||[]);
    const text=(off,len)=>Array.from(bytes.slice(off,off+len)).map(c=>String.fromCharCode(c)).join("");
    if(bytes.length<14||text(0,4)!=="MThd")throw new Error("That file is not a MIDI file (.mid).");
    const u16=o=>(bytes[o]<<8)|bytes[o+1],u32=o=>(bytes[o]*0x1000000)+(bytes[o+1]<<16)+(bytes[o+2]<<8)+bytes[o+3];
    const format=u16(8),trackCount=u16(10),division=u16(12);
    if(division&0x8000)throw new Error("SMPTE-time MIDI files are not supported yet. Export the file with PPQ timing from your DAW.");
    const ppq=division||480;
    let pos=8+u32(4);
    const rawNotes=[]; // {note,velocity,channel,startTick,endTick}
    const tempos=[{tick:0,mpqn:500000}]; // microseconds per quarter note
    let maxTick=0;
    for(let t=0;t<trackCount&&pos+8<=bytes.length;t++){
      if(text(pos,4)!=="MTrk"){pos+=8+u32(pos+4);continue;}
      const len=u32(pos+4);let p=pos+8;const end=Math.min(bytes.length,p+len);
      let tick=0,running=0;const open=new Map();
      while(p<end){
        const delta=readVarLen(bytes,p);p+=delta.read;tick+=delta.value;
        if(p>=end)break;
        let status=bytes[p];
        if(status<0x80){status=running;}else{p++;if(status<0xf0)running=status;}
        const kind=status&0xf0,channel=status&0x0f;
        if(kind===0x90||kind===0x80){
          const note=bytes[p]&0x7f,vel=bytes[p+1]&0x7f;p+=2;
          const key=channel+":"+note;
          if(kind===0x90&&vel>0){open.set(key,{note,velocity:vel,channel,startTick:tick});}
          else{const on=open.get(key);if(on){rawNotes.push({...on,endTick:tick});open.delete(key);}}
        }else if(kind===0xa0||kind===0xb0||kind===0xe0){p+=2;}
        else if(kind===0xc0||kind===0xd0){p+=1;}
        else if(status===0xff){
          const type=bytes[p++];const l=readVarLen(bytes,p);p+=l.read;
          if(type===0x51&&l.value===3)tempos.push({tick,mpqn:(bytes[p]<<16)+(bytes[p+1]<<8)+bytes[p+2]});
          p+=l.value;
        }else if(status===0xf0||status===0xf7){const l=readVarLen(bytes,p);p+=l.read+l.value;}
        else{p++;}
        if(tick>maxTick)maxTick=tick;
      }
      for(const on of open.values())rawNotes.push({...on,endTick:Math.max(tick,on.startTick+ppq/4)});
      pos+=8+len;
    }
    tempos.sort((a,b)=>a.tick-b.tick);
    const tickToSec=tick=>{
      let sec=0,lastTick=0,mpqn=500000;
      for(const tp of tempos){if(tp.tick>tick)break;sec+=(tp.tick-lastTick)*mpqn/1e6/ppq;lastTick=tp.tick;mpqn=tp.mpqn;}
      return sec+(tick-lastTick)*mpqn/1e6/ppq;
    };
    const notes=rawNotes.map(n=>({note:n.note,velocity:n.velocity,channel:n.channel,startSec:tickToSec(n.startTick),endSec:Math.max(tickToSec(n.endTick),tickToSec(n.startTick)+0.05),startTick:n.startTick,endTick:n.endTick}))
      .sort((a,b)=>a.startSec-b.startSec||a.note-b.note);
    const bpm=Math.round(60000000/(tempos[tempos.length-1]?.mpqn||500000));
    return{format,ppq,bpm,notes,durationSec:notes.length?Math.max(...notes.map(n=>n.endSec)):tickToSec(maxTick)};
  }

  // Quantize parsed notes onto the 16-step melody grid (one 4/4 bar).
  // Returns {steps, placed, beyond} — beyond counts notes past bar 1,
  // which still render to the imported audio track.
  function quantizeToSteps(notes,bpm){
    const stepSec=60/Math.max(40,Math.min(240,bpm||100))/4;
    const steps=Array.from({length:16},()=>null);
    let placed=0,beyond=0;
    for(const n of notes||[]){
      if(n.channel===9)continue; // drums go to pads/render, not the melody
      const step=Math.round(n.startSec/stepSec);
      if(step<0||step>=16){beyond++;continue;}
      const velocity=Math.max(.05,Math.min(1,(n.velocity||100)/127));
      if(!steps[step]||velocity>steps[step].velocity)steps[step]={note:n.note,velocity};
      placed++;
    }
    return{steps,placed,beyond};
  }

  // ---- Standard MIDI File writing ----
  function varLen(value){
    let v=Math.max(0,Math.round(value));const out=[v&0x7f];v>>=7;
    while(v>0){out.unshift((v&0x7f)|0x80);v>>=7;}
    return out;
  }
  function trackChunk(events){
    const data=[];
    for(const e of events)data.push(...e);
    const len=data.length;
    return[0x4d,0x54,0x72,0x6b,(len>>>24)&0xff,(len>>>16)&0xff,(len>>>8)&0xff,len&0xff,...data];
  }
  // encodeMidi({bpm, steps, pads}) -> Uint8Array (SMF format 1, 480 PPQ).
  // steps: 16 melody cells {note,velocity}|null (channel 1).
  // pads: [{pattern:[16 bool], velocity:[16 0-1]}] on channel 10.
  function encodeMidi(options){
    const bpm=Math.max(40,Math.min(240,Number(options?.bpm)||100));
    const ppq=480,stepTicks=ppq/4,mpqn=Math.round(60000000/bpm);
    const conductor=trackChunk([
      [...varLen(0),0xff,0x03,0x08,...Array.from("StarRise").map(c=>c.charCodeAt(0))],
      [...varLen(0),0xff,0x51,0x03,(mpqn>>16)&0xff,(mpqn>>8)&0xff,mpqn&0xff],
      [...varLen(0),0xff,0x58,0x04,0x04,0x02,0x18,0x08],
      [...varLen(0),0xff,0x2f,0x00]
    ]);
    const buildTrack=(noteEvents,name)=>{
      // noteEvents: [{tick,note,velocity,durationTicks,channel}]
      const events=[];
      const flat=[];
      for(const n of noteEvents){
        flat.push({tick:n.tick,bytes:[0x90|(n.channel&0x0f),n.note&0x7f,Math.max(1,Math.min(127,n.velocity))],order:1});
        flat.push({tick:n.tick+Math.max(1,n.durationTicks),bytes:[0x80|(n.channel&0x0f),n.note&0x7f,0x40],order:0});
      }
      flat.sort((a,b)=>a.tick-b.tick||a.order-b.order);
      events.push([...varLen(0),0xff,0x03,name.length,...Array.from(name).map(c=>c.charCodeAt(0))]);
      let last=0;
      for(const e of flat){events.push([...varLen(e.tick-last),...e.bytes]);last=e.tick;}
      events.push([...varLen(0),0xff,0x2f,0x00]);
      return trackChunk(events);
    };
    const melody=[];
    (options?.steps||[]).forEach((cell,step)=>{
      if(!cell)return;
      melody.push({tick:step*stepTicks,note:cell.note,velocity:Math.round(Math.max(.05,Math.min(1,cell.velocity||1))*127),durationTicks:Math.round(stepTicks*.9),channel:0});
    });
    const drums=[];
    (options?.pads||[]).forEach((pad,padIndex)=>{
      (pad.pattern||[]).forEach((on,step)=>{
        if(!on)return;
        drums.push({tick:step*stepTicks,note:PAD_MIDI_NOTES[padIndex]||36,velocity:Math.round(Math.max(.05,Math.min(1,pad.velocity?.[step]??1))*127),durationTicks:60,channel:9});
      });
    });
    const tracks=[conductor];
    if(melody.length)tracks.push(buildTrack(melody,"StarRise Melody"));
    if(drums.length)tracks.push(buildTrack(drums,"StarRise Drums"));
    if(tracks.length===1)tracks.push(buildTrack([],"StarRise"));
    const header=[0x4d,0x54,0x68,0x64,0,0,0,6,0,1,(tracks.length>>8)&0xff,tracks.length&0xff,(ppq>>8)&0xff,ppq&0xff];
    return new Uint8Array([...header,...tracks.flat()]);
  }

  return{PAD_MIDI_NOTES,noteName,parseMidiMessage,padForMidiNote,shapeDevices,parseMidiFile,quantizeToSteps,encodeMidi};
});
