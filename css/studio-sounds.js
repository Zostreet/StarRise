(function(root,factory){"use strict";const api=factory(typeof module==="object"&&module.exports?require("./creator-studio-core-v3.js"):root.StarRiseStudioCore);if(typeof module==="object"&&module.exports)module.exports=api;else root.StarRiseStudioSounds=api;})(typeof globalThis!=="undefined"?globalThis:this,function(C){
  "use strict";
  const NOTES=["C","C♯","D","D♯","E","F","F♯","G","G♯","A","A♯","B"];
  const frequency=note=>440*Math.pow(2,(note-69)/12);
  const noteName=note=>NOTES[((note%12)+12)%12]+(Math.floor(note/12)-1);
  function slices(start,end,count){if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||start<0||![4,8,16].includes(count))throw new Error("Choose a valid region and four, eight, or sixteen slices.");return Array.from({length:count},(_,i)=>({start:start+(end-start)*i/count,end:start+(end-start)*(i+1)/count}));}
  function region(lane,duration){if(!Number.isFinite(duration)||duration<=0)throw new Error("This sample has no playable audio.");const start=Math.max(0,Math.min(duration-1e-6,lane.trimStart||0)),end=Math.max(start+1e-6,Math.min(duration,lane.trimEnd||duration)),rate=Math.max(.25,Math.min(4,lane.rate||1));return {start,end,rate,seconds:(end-start)/rate,fade:Math.min(lane.fade||0,(end-start)/rate/2)};}
  function release(preset){return {"Piano keys":.3,"Electric keys":.22,"Organ":.05,"Pluck":.16,"Sub bass":.06,"Strings":.35,"Warm pad":.6,"Lead":.12,"Electric Piano":.4,"808 Bass":.55,"Brass Lead":.28}[preset]??.2;}
  function events(beat,buffers={},only=null){const plan=C.beatEvents(beat),events=[];for(let bar=0;bar<plan.banks.length;bar++){const bank=plan.banks[bar];for(const lane of beat.sounds||[]){if(lane.muted||(only&&lane.id!==only))continue;lane.patterns[bank].forEach((note,step)=>{if(!note||note.velocity<=0)return;const time=(bar*16+step)*plan.stepSeconds+(step%2?plan.stepSeconds*beat.swing/100:0);const duration=lane.kind==="sample"?region(lane,buffers[lane.sourceId]?.duration||beat.sources.find(s=>s.id===lane.sourceId)?.seconds||1).seconds:note.length*plan.stepSeconds+release(lane.preset);events.push({time,duration,laneId:lane.id,bank,step,...note});});}}return {...plan,events,duration:Math.max(plan.duration,...events.map(e=>e.time+e.duration))};}
  function preparedSample(context,buffer,lane){const r=region(lane,buffer.duration);if(!lane.reverse)return {buffer,offset:r.start,duration:r.end-r.start,settings:r};const first=Math.floor(r.start*buffer.sampleRate),last=Math.min(buffer.length,Math.ceil(r.end*buffer.sampleRate)),out=context.createBuffer(Math.min(2,buffer.numberOfChannels),Math.max(1,last-first),buffer.sampleRate);for(let c=0;c<out.numberOfChannels;c++){const source=buffer.getChannelData(c),target=out.getChannelData(c);for(let i=0;i<target.length;i++)target[i]=source[last-1-i]||0;}return {buffer:out,offset:0,duration:out.duration,settings:r};}
  // Instrument presets: filter, envelope, partials [type, multiple, amount,
  // detune, decay]. The 5th partial element is that partial's relative decay
  // (1 = full note length; lower = dies faster, like real harmonics).
  // Optional voice character: bright (velocity -> filter brightness), thunk
  // (hammer attack noise), tremolo {rate, depth}, vibrato {rate, depth in
  // cents, delay}, filterLfo {rate, depth in Hz}, breath (breath noise at
  // attack), drive (per-voice tape saturation), velPartials (extra partials
  // whose amount scales with velocity squared — the hard-hit "bark").
  // Kept in sync with the Studio Pro page engine (studio.html).
  const INSTRUMENT_PRESETS={
  "Piano keys":{filter:5500,release:.3,attack:.006,sustain:.42,bright:.7,thunk:.6,partials:[["sine",1,.62,0,1],["sine",2.01,.22,0,.65],["sine",3.03,.11,0,.45],["sine",4.21,.05,0,.3]]},
  "Electric keys":{filter:3500,release:.22,attack:.006,sustain:.75,bright:.5,thunk:.3,partials:[["sine",1,.68,0,1],["sine",3,.2,0,.7],["sine",7,.08,0,.4]]},
  "Organ":{filter:8000,release:.05,attack:.006,sustain:.75,thunk:.25,tremolo:{rate:5,depth:.22},partials:[["sine",1,.5,0,1],["sine",2,.24,0,1],["sine",4,.18,0,1],["sine",6.01,.08,0,1]]},
  "Pluck":{filter:3200,release:.16,attack:.004,sustain:.15,bright:.8,thunk:.4,partials:[["triangle",1,.75,0,1],["sine",2,.2,0,.5],["sine",3.98,.05,0,.3]]},
  "Sub bass":{filter:650,release:.06,attack:.006,sustain:.75,bright:.4,partials:[["sine",1,.88,0,1],["triangle",2,.12,0,.8]],velPartials:[["sine",3,.1,0,.8]]},
  "Strings":{filter:2400,release:.35,attack:.055,sustain:.75,bright:.4,filterLfo:{rate:.18,depth:500},vibrato:{rate:4.5,depth:4,delay:.2},partials:[["sawtooth",1,.45,-5,1],["sawtooth",1,.45,5,1],["sawtooth",1.005,.1,0,1]]},
  "Warm pad":{filter:1800,release:.6,attack:.09,sustain:.75,bright:.3,filterLfo:{rate:.12,depth:400},partials:[["triangle",1,.45,-7,1],["sawtooth",1,.22,7,1],["sine",.5,.22,0,1],["sine",2.01,.11,0,.8]]},
  "Lead":{filter:4200,release:.12,attack:.006,sustain:.75,bright:.7,vibrato:{rate:5.5,depth:5,delay:.12},partials:[["sawtooth",1,.6,0,1],["square",1,.25,3,1],["sawtooth",1.007,.15,-3,1]]},
  "Electric Piano":{filter:3400,release:.4,attack:.003,sustain:.6,bright:.65,thunk:.5,tremolo:{rate:4.5,depth:.32},partials:[["sine",1,.68,0,1],["sine",2,.12,0,.8],["sine",3.98,.16,0,.55]],velPartials:[["sine",7.92,.14,0,.4],["sine",1,.1,0,1]]},
  "808 Bass":{filter:400,release:.55,attack:.002,sustain:.9,glide:1.6,bright:.5,drive:.5,partials:[["sine",1,.92,0,1],["sine",2,.06,0,.9]],velPartials:[["sine",3,.16,0,.7],["triangle",2,.08,0,.8]]},
  "Brass Lead":{filter:3000,release:.28,attack:.12,sustain:.85,bright:.6,vibrato:{rate:5.2,depth:7,delay:.15},breath:.4,partials:[["sawtooth",1,.45,-6,1],["sawtooth",1,.45,6,1],["sawtooth",2,.18,0,.9]]}
  };
  // Tanh saturation curve for the per-voice drive (same shape as the page
  // engine's saturationCurve and the studio-audio module's curve()).
  function driveCurve(amount){const n=1024,out=new Float32Array(n),drive=1+amount/100*12,scale=Math.tanh(drive);for(let i=0;i<n;i++){const x=i/(n-1)*2-1;out[i]=amount?Math.tanh(x*drive)/scale:x;}return out;}
  function synth(context,destination,preset,note,when,hold,velocity=1,voices=new Set()){
    const table=INSTRUMENT_PRESETS[preset]||INSTRUMENT_PRESETS["Piano keys"];
    const envelope=context.createGain(),filter=context.createBiquadFilter();
    filter.type="lowpass";filter.Q.value=.6;
    const hz=frequency(note),tail=table.release,attack=table.attack;
    const end=when+Math.max(.025,hold)+tail;
    const vel=Math.max(0,Math.min(1,velocity));
    const level=vel*.24;
    const brightScale=.55+.65*vel*(table.bright??.6);
    filter.frequency.setValueAtTime(Math.min(18000,table.filter*1.8*brightScale),when);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40,table.filter*brightScale),when+Math.max(attack,hold));
    envelope.connect(filter);
    if(table.drive>0&&typeof context.createWaveShaper==="function"){
      const shaper=context.createWaveShaper();
      shaper.curve=driveCurve(table.drive*60);
      if(typeof shaper.oversample!=="undefined")shaper.oversample="4x";
      filter.connect(shaper);shaper.connect(destination);
    }else filter.connect(destination);
    envelope.gain.setValueAtTime(0,when);
    envelope.gain.linearRampToValueAtTime(level,when+Math.min(attack,Math.max(.01,hold/2)));
    envelope.gain.exponentialRampToValueAtTime(Math.max(.0001,level*table.sustain),when+Math.max(attack,hold));
    envelope.gain.exponentialRampToValueAtTime(.0001,end);
    let remaining=0;
    const track=(node,...extras)=>{
      remaining++;voices.add(node);
      node.onended=()=>{voices.delete(node);try{node.disconnect();}catch{} for(const e of extras)try{e.disconnect();}catch{} if(--remaining===0){try{envelope.disconnect();}catch{} try{filter.disconnect();}catch{}}};
      return node;
    };
    if(table.tremolo&&typeof context.createOscillator==="function"){
      const lfo=context.createOscillator(),lfoGain=context.createGain();
      lfo.type="sine";lfo.frequency.value=table.tremolo.rate;lfoGain.gain.value=table.tremolo.depth*level;
      lfo.connect(lfoGain);lfoGain.connect(envelope.gain);
      track(lfo,lfoGain);lfo.start(when);lfo.stop(end+.005);
    }
    if(table.filterLfo&&typeof context.createOscillator==="function"){
      const lfo=context.createOscillator(),lfoGain=context.createGain();
      lfo.type="sine";lfo.frequency.value=table.filterLfo.rate;lfoGain.gain.value=table.filterLfo.depth;
      lfo.connect(lfoGain);lfoGain.connect(filter.frequency);
      track(lfo,lfoGain);lfo.start(when);lfo.stop(end+.005);
    }
    let vibratoGain=null;
    if(table.vibrato&&typeof context.createOscillator==="function"){
      const lfo=context.createOscillator(),lfoGain=context.createGain();
      lfo.type="sine";lfo.frequency.value=table.vibrato.rate;
      vibratoGain=context.createGain();
      vibratoGain.gain.setValueAtTime(0,when);
      vibratoGain.gain.linearRampToValueAtTime(table.vibrato.depth,when+(table.vibrato.delay??.15));
      lfo.connect(vibratoGain);
      track(lfo,lfoGain);lfo.start(when);lfo.stop(end+.005);
    }
    const allPartials=(table.partials||[]).concat((table.velPartials||[]).map(p=>[p[0],p[1],p[2]*vel*vel,p[3]??0,p[4]??1])).filter(p=>p[2]>.0001);
    for(const [type,multiple,amount,detune=0,decay=1]of allPartials){
      const oscillator=context.createOscillator(),gain=context.createGain();
      oscillator.type=type;
      if(table.glide){oscillator.frequency.setValueAtTime(hz*multiple*table.glide,when);oscillator.frequency.exponentialRampToValueAtTime(hz*multiple,when+.08);}
      else oscillator.frequency.value=hz*multiple;
      oscillator.detune.value=detune;
      if(vibratoGain)vibratoGain.connect(oscillator.detune);
      gain.gain.setValueAtTime(amount,when);
      gain.gain.exponentialRampToValueAtTime(.0001,when+Math.max(.05,(end-when)*Math.max(.05,Math.min(1,decay))));
      oscillator.connect(gain);gain.connect(envelope);
      track(oscillator,gain);oscillator.start(when);oscillator.stop(end+.005);
    }
    const attackNoise=table.thunk||table.breath||0;
    if(attackNoise>0&&typeof context.createBufferSource==="function"){
      const noise=context.createBufferSource(),noiseGain=context.createGain();
      noise.buffer=noiseBufferFor(context);noise.loop=true;
      const noiseFilter=context.createBiquadFilter();
      noiseFilter.type="bandpass";noiseFilter.frequency.value=table.breath?2800:2500;noiseFilter.Q.value=1;
      const noiseDecay=table.breath?.12:.02;
      noiseGain.gain.setValueAtTime(level*attackNoise*.5,when);
      noiseGain.gain.exponentialRampToValueAtTime(.0001,when+noiseDecay);
      noise.connect(noiseFilter);noiseFilter.connect(noiseGain);noiseGain.connect(destination);
      track(noise,noiseGain);noise.start(when);noise.stop(when+noiseDecay+.01);
    }
    return end;
  }

  function sample(context,destination,prepared,when,velocity=1,voices=new Set()){
    const source=context.createBufferSource(),gain=context.createGain(),r=prepared.settings;source.buffer=prepared.buffer;source.playbackRate.value=r.rate;source.connect(gain);gain.connect(destination);const end=when+r.seconds,fade=Math.min(.008+r.fade,r.seconds/2),level=Math.max(0,Math.min(1,velocity));gain.gain.setValueAtTime(0,when);gain.gain.linearRampToValueAtTime(level,when+fade);gain.gain.setValueAtTime(level,end-fade);gain.gain.linearRampToValueAtTime(0,end);voices.add(source);source.onended=()=>{voices.delete(source);source.disconnect();gain.disconnect();};source.start(when,prepared.offset,prepared.duration);source.stop(end+.002);return end;
  }
  // Per-kit layer character for the drum voices (all optional; synthDrum
  // falls back to these defaults when a pad does not carry its own value).
  // sub: kick sub-tail level · crack: snare crack level · metal: hat metallic
  // resonance · dust: lo-fi vinyl-noise bed level · room: room-send level
  // (the Creator Studio room lives on the beat bus; kept here so the tables
  // stay in sync with the Studio Pro page engine).
  const DRUM_KIT_STYLE={
  "Classic":{sub:.5,crack:.6,metal:.5,dust:0,room:.5},
  "Trap 808":{sub:.9,crack:.7,metal:.7,dust:0,room:.25},
  "Lo-Fi Dust":{sub:.4,crack:.5,metal:.4,dust:.5,room:.8},
  "Afrobeats":{sub:.6,crack:.65,metal:.6,dust:.05,room:.6},
  "808":{sub:.9,crack:.6,metal:.5,dust:0,room:.3},
  "Electronic":{sub:.6,crack:.6,metal:.6,dust:0,room:.4},
  "Soft acoustic":{sub:.35,crack:.5,metal:.35,dust:.1,room:.7}
  };
  // Drum kit voice parameters, mirroring the Studio Pro page engine.
  // Each kit covers pads 0-11: tone body (osc) + noise layer + click.
  const DRUM_KITS={
  "Classic":[
  {type:"kick",osc:"sine",freq:145,end:45,decay:.3,level:.7,click:true},
  {type:"snare",osc:"triangle",freq:185,end:185,decay:.13,level:.5,noise:.25,noiseFreq:1800},
  {type:"hat",noise:1,noiseFreq:8000,decay:.06,level:.3},
  {type:"hat",noise:1,noiseFreq:7500,decay:.18,level:.32},
  {type:"clap",osc:"triangle",freq:185,end:185,decay:.13,level:.5,noise:.6,noiseFreq:1500},
  {type:"tom",osc:"sine",freq:505,end:200,decay:.15,level:.5},
  {type:"rim",osc:"square",freq:1200,end:900,decay:.05,level:.3,noise:.3,noiseFreq:3000},
  {type:"shaker",noise:1,noiseFreq:4500,decay:.09,level:.28},
  {type:"perc",osc:"triangle",freq:640,end:640,decay:.1,level:.4},
  {type:"perc",osc:"triangle",freq:685,end:685,decay:.1,level:.4},
  {type:"crash",noise:1,noiseFreq:5000,decay:.5,level:.4},
  {type:"ride",noise:1,noiseFreq:6000,decay:.3,level:.35}
  ],
  "Trap 808":[
  {type:"kick",osc:"sine",freq:150,end:35,decay:.7,level:.9,click:true},
  {type:"snare",osc:"triangle",freq:200,end:200,decay:.18,level:.55,noise:.5,noiseFreq:2000},
  {type:"hat",noise:1,noiseFreq:9000,decay:.04,level:.32},
  {type:"hat",noise:1,noiseFreq:8500,decay:.25,level:.34},
  {type:"clap",osc:"triangle",freq:200,end:200,decay:.2,level:.55,noise:.7,noiseFreq:1600},
  {type:"tom",osc:"sine",freq:300,end:120,decay:.25,level:.55},
  {type:"rim",osc:"square",freq:1400,end:1000,decay:.04,level:.3,noise:.3,noiseFreq:3200},
  {type:"shaker",noise:1,noiseFreq:5000,decay:.07,level:.3},
  {type:"perc",osc:"triangle",freq:700,end:700,decay:.08,level:.42},
  {type:"perc",osc:"triangle",freq:750,end:750,decay:.08,level:.42},
  {type:"crash",noise:1,noiseFreq:5500,decay:.6,level:.42},
  {type:"ride",noise:1,noiseFreq:6500,decay:.35,level:.36}
  ],
  "Lo-Fi Dust":[
  {type:"kick",osc:"sine",freq:120,end:50,decay:.28,level:.6,click:false},
  {type:"snare",osc:"triangle",freq:170,end:170,decay:.12,level:.48,noise:.45,noiseFreq:1400},
  {type:"hat",noise:1,noiseFreq:6000,decay:.08,level:.26},
  {type:"hat",noise:1,noiseFreq:5500,decay:.22,level:.28},
  {type:"clap",osc:"triangle",freq:170,end:170,decay:.12,level:.48,noise:.6,noiseFreq:1300},
  {type:"tom",osc:"sine",freq:400,end:180,decay:.18,level:.48},
  {type:"rim",osc:"square",freq:1100,end:850,decay:.05,level:.28,noise:.3,noiseFreq:2600},
  {type:"shaker",noise:1,noiseFreq:3500,decay:.1,level:.26},
  {type:"perc",osc:"triangle",freq:500,end:500,decay:.12,level:.38},
  {type:"perc",osc:"triangle",freq:540,end:540,decay:.12,level:.38},
  {type:"crash",noise:1,noiseFreq:4000,decay:.7,level:.36},
  {type:"ride",noise:1,noiseFreq:4500,decay:.4,level:.32}
  ],
  "Afrobeats":[
  {type:"kick",osc:"sine",freq:130,end:48,decay:.32,level:.8,click:true},
  {type:"snare",osc:"triangle",freq:210,end:210,decay:.12,level:.52,noise:.4,noiseFreq:1900},
  {type:"hat",noise:1,noiseFreq:8000,decay:.05,level:.3},
  {type:"hat",noise:1,noiseFreq:7500,decay:.15,level:.32},
  {type:"clap",osc:"square",freq:1200,end:1000,decay:.1,level:.5,noise:.5,noiseFreq:2200},
  {type:"tom",osc:"sine",freq:380,end:240,decay:.2,level:.55},
  {type:"rim",osc:"square",freq:1500,end:1100,decay:.06,level:.34,noise:.3,noiseFreq:3400},
  {type:"shaker",noise:1,noiseFreq:5500,decay:.06,level:.32},
  {type:"perc",osc:"triangle",freq:660,end:660,decay:.09,level:.42},
  {type:"perc",osc:"triangle",freq:880,end:880,decay:.09,level:.42},
  {type:"crash",noise:1,noiseFreq:5200,decay:.4,level:.38},
  {type:"ride",noise:1,noiseFreq:6200,decay:.25,level:.34}
  ],
  // Legacy kits from the Creator Studio beat desk: translated from its
  // original drum synth so every kit name in core-v3 KITS has a voice.
  // 808: long sub kick, stretched noise hits. Electronic: triangle kick,
  // brighter filters. Soft acoustic: short soft kick, muted filters.
  "808":[
  {type:"kick",osc:"sine",freq:145,end:36,decay:.72,level:.8,click:true},
  {type:"snare",decay:.25,level:.45,noise:.45,noiseFreq:1200},
  {type:"hat",noise:1,noiseFreq:6800,decay:.07,level:.25},
  {type:"hat",noise:1,noiseFreq:6800,decay:.46,level:.25},
  {type:"clap",decay:.17,level:.55,noise:.55,noiseFreq:1500},
  {type:"tom",osc:"sine",freq:300,end:120,decay:.25,level:.55},
  {type:"rim",osc:"square",freq:1200,end:900,decay:.05,level:.3,noise:.3,noiseFreq:3000},
  {type:"shaker",noise:1,noiseFreq:4500,decay:.09,level:.28},
  {type:"perc",osc:"sine",freq:390,end:160,decay:.23,level:.3},
  {type:"perc",osc:"sine",freq:440,end:180,decay:.23,level:.3},
  {type:"crash",noise:1,noiseFreq:5000,decay:.5,level:.4},
  {type:"ride",noise:1,noiseFreq:6000,decay:.3,level:.35}
  ],
  "Electronic":[
  {type:"kick",osc:"triangle",freq:190,end:42,decay:.23,level:.8,click:true},
  {type:"snare",decay:.19,level:.45,noise:.45,noiseFreq:1620},
  {type:"hat",noise:1,noiseFreq:9180,decay:.06,level:.25},
  {type:"hat",noise:1,noiseFreq:9180,decay:.35,level:.25},
  {type:"clap",decay:.13,level:.55,noise:.55,noiseFreq:2025},
  {type:"tom",osc:"sine",freq:505,end:200,decay:.15,level:.5},
  {type:"rim",osc:"square",freq:1200,end:900,decay:.05,level:.3,noise:.3,noiseFreq:3000},
  {type:"shaker",noise:1,noiseFreq:4500,decay:.09,level:.28},
  {type:"perc",osc:"triangle",freq:390,end:160,decay:.23,level:.3},
  {type:"perc",osc:"triangle",freq:440,end:180,decay:.23,level:.3},
  {type:"crash",noise:1,noiseFreq:5000,decay:.5,level:.4},
  {type:"ride",noise:1,noiseFreq:6000,decay:.3,level:.35}
  ],
  "Soft acoustic":[
  {type:"kick",osc:"sine",freq:145,end:55,decay:.16,level:.8,click:false},
  {type:"snare",decay:.12,level:.45,noise:.45,noiseFreq:840},
  {type:"hat",noise:1,noiseFreq:4760,decay:.04,level:.25},
  {type:"hat",noise:1,noiseFreq:4760,decay:.23,level:.25},
  {type:"clap",decay:.08,level:.55,noise:.55,noiseFreq:1050},
  {type:"tom",osc:"sine",freq:505,end:200,decay:.12,level:.5},
  {type:"rim",osc:"square",freq:1200,end:900,decay:.04,level:.3,noise:.3,noiseFreq:2100},
  {type:"shaker",noise:1,noiseFreq:3150,decay:.07,level:.28},
  {type:"perc",osc:"triangle",freq:390,end:160,decay:.23,level:.3},
  {type:"perc",osc:"triangle",freq:440,end:180,decay:.23,level:.3},
  {type:"crash",noise:1,noiseFreq:3500,decay:.4,level:.36},
  {type:"ride",noise:1,noiseFreq:4200,decay:.25,level:.32}
  ]
  };
  const noiseBuffers=new WeakMap();
  function noiseBufferFor(context){
    let buffer=noiseBuffers.get(context);
    if(buffer)return buffer;
    const length=Math.floor(context.sampleRate);
    buffer=context.createBuffer(1,length,context.sampleRate);
    const data=buffer.getChannelData(0);
    for(let i=0;i<length;i++)data[i]=Math.random()*2-1;
    noiseBuffers.set(context,buffer);
    return buffer;
  }
  function synthDrum(context,kitName,index,when,destination,velocity=1,voices=new Set()){
    const kit=DRUM_KITS[kitName]||DRUM_KITS.Classic;
    const params=kit[index]||{type:"perc",osc:"triangle",freq:280+index*45,end:280+index*45,decay:.1,level:.4};
    const style=DRUM_KIT_STYLE[kitName]||{};
    const level=Math.max(0,Math.min(1,velocity))*params.level;
    const decay=params.decay;
    const end=when+decay+.01;
    const track=(node,gain)=>{
      voices.add(node);
      node.onended=()=>{voices.delete(node);try{node.disconnect();}catch{} if(gain)try{gain.disconnect();}catch{}};
      return node;
    };
    function tone(type,freq,endFreq,peak,at,dur){
      const oscillator=context.createOscillator(),gain=context.createGain();
      oscillator.type=type;
      oscillator.frequency.setValueAtTime(freq,at);
      if(endFreq&&endFreq!==freq)oscillator.frequency.exponentialRampToValueAtTime(Math.max(20,endFreq),at+Math.min(.25,dur));
      gain.gain.setValueAtTime(.0001,at);
      gain.gain.exponentialRampToValueAtTime(Math.max(.0001,peak),at+.005);
      gain.gain.exponentialRampToValueAtTime(.0001,at+dur);
      oscillator.connect(gain);gain.connect(destination);
      track(oscillator,gain);
      oscillator.start(at);oscillator.stop(at+dur+.01);
      return gain;
    }
    function noiseHit(filterType,freq,peak,at,dur,q){
      const noise=context.createBufferSource(),gain=context.createGain();
      noise.buffer=noiseBufferFor(context);noise.loop=true;
      const filter=context.createBiquadFilter();
      filter.type=filterType;filter.frequency.value=freq;if(q)filter.Q.value=q;
      gain.gain.setValueAtTime(.0001,at);
      gain.gain.exponentialRampToValueAtTime(Math.max(.0001,peak),at+.003);
      gain.gain.exponentialRampToValueAtTime(.0001,at+dur);
      noise.connect(filter);filter.connect(gain);gain.connect(destination);
      track(noise,gain);
      noise.start(at);noise.stop(at+dur+.01);
      return gain;
    }
    const subLevel=params.sub??style.sub??.5;
    const crackLevel=params.crack??style.crack??.6;
    const metalLevel=params.metal??style.metal??.5;
    const dustLevel=params.dust??style.dust??0;
    let mainGain=null;
    if(params.osc)mainGain=tone(params.osc,params.freq,params.end,level,when,decay);
    if(params.click){
      const click=context.createOscillator(),clickGain=context.createGain();
      click.type="square";click.frequency.value=2200;
      clickGain.gain.setValueAtTime(level*.25,when);clickGain.gain.exponentialRampToValueAtTime(.0001,when+.005);
      click.connect(clickGain);clickGain.connect(destination);
      track(click,clickGain);
      click.start(when);click.stop(when+.006);
    }
    if(params.type==="kick"&&subLevel>0){
      const sub=context.createOscillator(),subGain=context.createGain();
      sub.type="sine";sub.frequency.value=params.end||params.freq;
      subGain.gain.setValueAtTime(.0001,when);
      subGain.gain.exponentialRampToValueAtTime(Math.max(.0001,level*subLevel*.55),when+.008);
      subGain.gain.exponentialRampToValueAtTime(Math.max(.0001,level*subLevel*.22),when+decay*.45);
      subGain.gain.exponentialRampToValueAtTime(.0001,when+decay);
      sub.connect(subGain);subGain.connect(destination);
      track(sub,subGain);
      sub.start(when);sub.stop(when+decay+.01);
      noiseHit("bandpass",180,level*.3,when,Math.min(.03,decay),1);
    }
    if(params.type==="snare"){
      noiseHit("bandpass",2200,level*crackLevel,when,Math.min(.06,decay),1);
      noiseHit("bandpass",1800,level*crackLevel*.6,when+.012,Math.max(.01,Math.min(.05,decay-.012)),1);
    }
    if(params.type==="hat"){
      noiseHit("bandpass",7800,level*metalLevel*.5,when,decay,8);
      noiseHit("bandpass",12300,level*metalLevel*.4,when,decay,9);
    }
    if(params.type==="clap"){
      noiseHit("bandpass",1500,level*.7,when,Math.min(.06,decay),1);
      noiseHit("bandpass",1600,level*.8,when+.011,Math.max(.01,Math.min(.06,decay-.011)),1);
      noiseHit("bandpass",1400,level*.6,when+.023,Math.max(.01,Math.min(.07,decay-.023)),1);
    }
    if(params.type==="tom"){
      noiseHit("bandpass",800,level*.25,when,Math.min(.03,decay),1);
      tone("sine",(params.freq||300)*2,null,level*.15,when,Math.min(.06,decay));
    }
    if(params.type==="rim"){
      noiseHit("bandpass",3000,level*.4,when,Math.min(.02,decay),1);
    }
    if(params.type==="shaker"){
      noiseHit("bandpass",(params.noiseFreq||4500)*1.8,level*.3,when+.015,Math.max(.01,Math.min(.07,decay-.015)),2);
    }
    if(params.type==="perc"){
      noiseHit("bandpass",3200,level*.2,when,Math.min(.02,decay),1);
    }
    if(params.type==="crash"||params.type==="ride"){
      noiseHit("bandpass",5200,level*.35,when,decay,6);
      noiseHit("bandpass",8400,level*.28,when,decay,7);
    }
    if(params.noise){
      const noise=context.createBufferSource(),gain=context.createGain();
      noise.buffer=noiseBufferFor(context);noise.loop=true;
      const filter=context.createBiquadFilter();
      filter.type=params.type==="hat"||params.type==="crash"||params.type==="ride"?"highpass":"bandpass";
      filter.frequency.value=params.noiseFreq||5000;
      gain.gain.setValueAtTime(.0001,when);
      gain.gain.exponentialRampToValueAtTime(Math.max(.0001,level*params.noise),when+.003);
      gain.gain.exponentialRampToValueAtTime(.0001,when+decay);
      noise.connect(filter);filter.connect(gain);gain.connect(destination);
      track(noise,gain);
      noise.start(when);noise.stop(end);
      if(!mainGain)mainGain=gain;
    }
    if(dustLevel>0){
      noiseHit("lowpass",1200,level*dustLevel*.12,when,Math.min(.08,decay),.7);
    }
    return end;
  }

  return {NOTES,frequency,noteName,slices,region,release,events,preparedSample,synth,sample,DRUM_KITS,synthDrum};
});
