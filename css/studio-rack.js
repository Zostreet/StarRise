(function(root,factory){"use strict";const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.StarRiseStudioRack=api;})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  // STARRISE_RACK: Phase 2 plugins — chainable per-track/master effects
  // rack, preset packs, and a WAM 2.0 third-party plugin host.
  // Chain/preset logic is pure and unit-tested in Node; buildChain only
  // needs an AudioContext-shaped object, so graph wiring is testable too.
  // Honest limits: native VST/AU plugins cannot run in a browser (WAM is
  // the web equivalent); the pitch slot is an experimental granular
  // shifter, not professional real-time pitch correction; WAM plugins
  // render on the live context only and are skipped in offline exports.

  const MAX_SLOTS=8;
  const PRESET_FORMAT="starrise-preset";

  const EFFECTS={
    eq:{label:"EQ",params:[
      {key:"low",label:"Low (dB)",min:-12,max:12,step:.5,def:0},
      {key:"mid",label:"Mid (dB)",min:-12,max:12,step:.5,def:0},
      {key:"high",label:"High (dB)",min:-12,max:12,step:.5,def:0}]},
    compressor:{label:"Compressor",params:[
      {key:"amount",label:"Amount (%)",min:0,max:100,step:1,def:40},
      {key:"makeup",label:"Makeup (dB)",min:0,max:12,step:.5,def:2}]},
    saturation:{label:"Saturation",params:[
      {key:"amount",label:"Drive (%)",min:0,max:100,step:1,def:25},
      {key:"mix",label:"Mix",min:0,max:1,step:.01,def:1}]},
    pitch:{label:"Experimental Pitch",params:[
      {key:"semitones",label:"Shift (semitones)",min:-12,max:12,step:1,def:0},
      {key:"mix",label:"Mix",min:0,max:1,step:.01,def:1}]},
    reverb:{label:"Reverb",params:[
      {key:"mix",label:"Mix",min:0,max:1,step:.01,def:.25},
      {key:"decay",label:"Decay (sec)",min:.2,max:5,step:.1,def:1.8}]},
    delay:{label:"Delay",params:[
      {key:"mix",label:"Mix",min:0,max:1,step:.01,def:.2},
      {key:"time",label:"Time (sec)",min:.05,max:1.5,step:.01,def:.28},
      {key:"feedback",label:"Feedback",min:0,max:.75,step:.01,def:.3}]},
    chorus:{label:"Chorus",params:[
      {key:"mix",label:"Mix",min:0,max:1,step:.01,def:.3},
      {key:"rate",label:"Rate (Hz)",min:.1,max:8,step:.1,def:1.2},
      {key:"depth",label:"Depth (ms)",min:0,max:10,step:.5,def:4}]},
    wam:{label:"WAM Plugin",params:[]}
  };

  const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
  const num=(v,fallback)=>typeof v==="number"&&Number.isFinite(v)?v:fallback;
  let slotCounter=0;
  function freshId(type){slotCounter++;return "slot-"+type+"-"+slotCounter+"-"+Math.random().toString(36).slice(2,7);}

  // Only http(s) and same-origin relative URLs may load a WAM plugin.
  // javascript:, data:, file: and friends are refused outright.
  function validateWamUrl(url){
    const raw=String(url||"").trim();
    if(!raw)return{ok:false,reason:"Enter a WAM plugin URL first."};
    if(/^(javascript|data|file|blob|vbscript):/i.test(raw))return{ok:false,reason:"That URL type cannot load a plugin. Use an https:// address or a plugin file served with StarRise."};
    if(/^https:\/\//i.test(raw))return{ok:true,url:raw};
    if(/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(raw))return{ok:true,url:raw};
    if(/^(\.\/|\.\.\/|\/)[^\s]*$/i.test(raw)&&!raw.startsWith("//"))return{ok:true,url:raw};
    return{ok:false,reason:"Use an https:// plugin address (or a plugin file served with StarRise). Plain http:// is only allowed for localhost testing."};
  }

  function defaultParams(type){
    const out={};
    for(const p of (EFFECTS[type]?.params||[]))out[p.key]=p.def;
    return out;
  }
  function normalizeParams(type,raw){
    const out=defaultParams(type);
    for(const p of (EFFECTS[type]?.params||[]))out[p.key]=clamp(num(raw?.[p.key],p.def),p.min,p.max);
    return out;
  }
  function normalizeWam(raw){
    if(!raw||typeof raw!=="object")return null;
    const check=validateWamUrl(raw.url);
    if(!check.ok)return null;
    return{url:check.url,name:String(raw.name||"WAM Plugin").slice(0,80)};
  }
  function normalizeSlot(raw,index){
    if(!raw||typeof raw!=="object"||!EFFECTS[raw.type])return null;
    const id=/^[a-zA-Z0-9_-]{1,64}$/.test(raw.id||"")?raw.id:"slot-"+raw.type+"-"+(index+1);
    const slot={id,type:raw.type,bypass:raw.bypass===true,params:normalizeParams(raw.type,raw.params)};
    if(raw.type==="wam"){
      slot.wam=normalizeWam(raw.wam);
      if(!slot.wam)return null; // a WAM slot without a safe URL is dropped
    }
    return slot;
  }
  function normalizeChain(raw){
    if(!Array.isArray(raw))return[];
    const out=[],seen=new Set();
    raw.forEach((entry,i)=>{
      if(out.length>=MAX_SLOTS)return;
      const slot=normalizeSlot(entry,i);
      if(!slot)return;
      if(seen.has(slot.id))slot.id=freshId(slot.type);
      seen.add(slot.id);
      out.push(slot);
    });
    return out;
  }
  function makeSlot(type,overrides){
    if(!EFFECTS[type])throw new Error("Unknown effect: "+type);
    const slot={id:freshId(type),type,bypass:false,params:normalizeParams(type,overrides?.params)};
    if(type==="wam"){
      slot.wam=normalizeWam(overrides?.wam);
      if(!slot.wam)throw new Error("A WAM slot needs a safe plugin URL.");
    }
    if(overrides?.bypass===true)slot.bypass=true;
    return slot;
  }
  function addSlot(chain,type,overrides){
    const next=normalizeChain(chain);
    if(next.length>=MAX_SLOTS)throw new Error("This rack is full ("+MAX_SLOTS+" effects). Remove one before adding another.");
    next.push(makeSlot(type,overrides));
    return next;
  }
  function removeSlot(chain,id){return normalizeChain(chain).filter(s=>s.id!==id);}
  function moveSlot(chain,id,dir){
    const next=normalizeChain(chain);
    const i=next.findIndex(s=>s.id===id),j=i+(dir<0?-1:1);
    if(i<0||j<0||j>=next.length)return next;
    [next[i],next[j]]=[next[j],next[i]];
    return next;
  }
  function setBypass(chain,id,value){
    return normalizeChain(chain).map(s=>s.id===id?{...s,bypass:value===true}:s);
  }
  function setParam(chain,id,key,value){
    return normalizeChain(chain).map(s=>{
      if(s.id!==id)return s;
      const spec=(EFFECTS[s.type]?.params||[]).find(p=>p.key===key);
      if(!spec)return s;
      return{...s,params:{...s.params,[key]:clamp(num(value,spec.def),spec.min,spec.max)}};
    });
  }
  function chainSignature(chain){return JSON.stringify(normalizeChain(chain));}
  function chainHasWam(chain){return normalizeChain(chain).some(s=>s.type==="wam"&&!s.bypass);}

  // ---- audio graph building ----
  function saturationCurve(amount){
    const n=1024,out=new Float32Array(n),drive=1+clamp(num(amount,0),0,100)/100*24;
    const scale=Math.tanh(drive);
    for(let i=0;i<n;i++){const x=i/(n-1)*2-1;out[i]=amount?Math.tanh(x*drive)/scale:x;}
    return out;
  }
  function makeImpulse(ac,seconds){
    if(typeof ac.createBuffer!=="function")return null;
    const rate=ac.sampleRate||48000,len=Math.max(1,Math.round(rate*clamp(num(seconds,1.8),.2,5)));
    const buffer=ac.createBuffer(2,len,rate);
    for(let ch=0;ch<2;ch++){
      const data=buffer.getChannelData?buffer.getChannelData(ch):new Float32Array(len);
      let seed=1234567+ch*987654;
      for(let i=0;i<len;i++){seed=(seed*1103515245+12345)&0x7fffffff;data[i]=(seed/0x40000000-1)*Math.pow(1-i/len,2.2);}
      if(buffer.copyToChannel)buffer.copyToChannel(data,ch);
    }
    return buffer;
  }
  // Experimental granular pitch shifter (two crossfaded grains). Rough by
  // design — a creative shift, not pitch correction. Returns null where
  // ScriptProcessor is unavailable so the slot passes dry instead.
  function createPitchShifter(ac,semitones){
    if(typeof ac.createScriptProcessor!=="function")return null;
    const ratio=Math.pow(2,clamp(num(semitones,0),-12,12)/12);
    const node=ac.createScriptProcessor(2048,2,2);
    const size=8192,grain=1024;
    const buffers=[new Float32Array(size),new Float32Array(size)];
    let write=0,phase=0;
    node.onaudioprocess=event=>{
      const input=event.inputBuffer,output=event.outputBuffer;
      const channels=Math.min(2,input.numberOfChannels||1,output.numberOfChannels||1);
      for(let ch=0;ch<channels;ch++){
        const inData=input.getChannelData(ch),outData=output.getChannelData(ch),buf=buffers[ch];
        for(let i=0;i<inData.length;i++){
          buf[write]=inData[i];
          let sample=0;
          for(let g=0;g<2;g++){
            const pos=phase+g*.5;
            const grainPhase=pos-Math.floor(pos);
            const readPos=(write-grainPhase*grain*ratio+size*2)%size;
            const idx=Math.floor(readPos),frac=readPos-idx;
            const a=buf[idx%size],b=buf[(idx+1)%size];
            const window=Math.sin(Math.PI*grainPhase);
            sample+=(a+(b-a)*frac)*window*window;
          }
          outData[i]=sample;
          write=(write+1)%size;
          phase+=1/grain;
        }
      }
    };
    return node;
  }
  function buildSlot(ac,slot,helpers){
    const p=slot.params;
    const input=ac.createGain(),output=ac.createGain();
    const dryWet=(wetNode,mix,wetScale)=>{
      const dry=ac.createGain();dry.gain.value=1-clamp(mix,0,1)*.7;
      const wet=ac.createGain();wet.gain.value=clamp(mix,0,1)*(wetScale??1);
      input.connect(dry);dry.connect(output);
      input.connect(wetNode);wetNode.connect(wet);wet.connect(output);
    };
    switch(slot.type){
      case "eq":{
        if(typeof ac.createBiquadFilter!=="function")return null;
        const low=ac.createBiquadFilter();low.type="lowshelf";low.frequency.value=160;low.gain.value=p.low;
        const mid=ac.createBiquadFilter();mid.type="peaking";mid.frequency.value=1200;mid.Q.value=.9;mid.gain.value=p.mid;
        const high=ac.createBiquadFilter();high.type="highshelf";high.frequency.value=8000;high.gain.value=p.high;
        input.connect(low);low.connect(mid);mid.connect(high);high.connect(output);
        break;}
      case "compressor":{
        if(typeof ac.createDynamicsCompressor!=="function")return null;
        const comp=ac.createDynamicsCompressor();
        const amount=clamp(p.amount,0,100)/100;
        comp.threshold.value=-6-amount*30;comp.ratio.value=1+amount*7;
        comp.attack.value=.01;comp.release.value=.2;
        if(comp.knee)comp.knee.value=6;
        const makeup=ac.createGain();makeup.gain.value=Math.pow(10,clamp(p.makeup,0,12)/20);
        input.connect(comp);comp.connect(makeup);makeup.connect(output);
        break;}
      case "saturation":{
        if(typeof ac.createWaveShaper!=="function")return null;
        const shaper=ac.createWaveShaper();
        shaper.curve=(helpers.saturationCurve||saturationCurve)(p.amount);
        if(typeof shaper.oversample!=="undefined")shaper.oversample="4x";
        if(p.mix>=1){input.connect(shaper);shaper.connect(output);}
        else dryWet(shaper,p.mix);
        break;}
      case "pitch":{
        const shifter=createPitchShifter(ac,p.semitones);
        if(!shifter)return null;
        if(p.mix>=1){input.connect(shifter);shifter.connect(output);}
        else dryWet(shifter,p.mix);
        break;}
      case "reverb":{
        if(typeof ac.createConvolver!=="function")return null;
        const convolver=ac.createConvolver();
        convolver.buffer=(helpers.makeImpulse||makeImpulse)(ac,p.decay);
        if(!convolver.buffer)return null;
        dryWet(convolver,p.mix,.9);
        break;}
      case "delay":{
        if(typeof ac.createDelay!=="function")return null;
        const delay=ac.createDelay(2);delay.delayTime.value=clamp(p.time,.05,1.5);
        const feedback=ac.createGain();feedback.gain.value=clamp(p.feedback,0,.75);
        delay.connect(feedback);feedback.connect(delay);
        dryWet(delay,p.mix,.8);
        break;}
      case "chorus":{
        if(typeof ac.createDelay!=="function"||typeof ac.createOscillator!=="function")return null;
        const delay=ac.createDelay(.05);delay.delayTime.value=.008+clamp(p.depth,0,10)/1000;
        const lfo=ac.createOscillator();lfo.type="sine";lfo.frequency.value=clamp(p.rate,.1,8);
        const lfoGain=ac.createGain();lfoGain.gain.value=clamp(p.depth,0,10)/1000;
        lfo.connect(lfoGain);lfoGain.connect(delay.delayTime);
        if(typeof lfo.start==="function")lfo.start();
        dryWet(delay,p.mix,.7);
        break;}
      case "wam":{
        const node=helpers.wamNodes?.[slot.id];
        if(!node||typeof node.connect!=="function")return null;
        if(node.context&&node.context!==ac)return null; // live-context only
        try{if(typeof node.disconnect==="function")node.disconnect();}catch(e){/* fresh node */}
        input.connect(node);node.connect(output);
        break;}
      default:return null;
    }
    return{input,output};
  }
  // Build a serial rack: input -> slot -> slot -> output. Bypassed slots
  // and slots this context cannot build are skipped (reported in
  // `skipped`) so playback and exports never break on a rack edit.
  function buildChain(ac,chain,helpers){
    if(!ac||typeof ac.createGain!=="function")return null;
    const slots=normalizeChain(chain);
    const input=ac.createGain(),output=ac.createGain();
    let tail=input;const skipped=[];let built=0;
    for(const slot of slots){
      if(slot.bypass)continue;
      let builtSlot=null;
      try{builtSlot=buildSlot(ac,slot,helpers||{});}catch(e){builtSlot=null;}
      if(!builtSlot){skipped.push(slot.id);continue;}
      tail.connect(builtSlot.input);
      tail=builtSlot.output;
      built++;
    }
    tail.connect(output);
    return{input,output,built,skipped};
  }

  // ---- presets ----
  function starterChain(entries){return normalizeChain(entries.map(([type,params],i)=>({id:"starter-"+type+"-"+(i+1),type,params})));}
  const STARTER_PRESETS=[
    {name:"Clean Vocal",target:"track",description:"Clear, upfront vocal: gentle EQ, steady compression, a touch of room.",
     chain:starterChain([["eq",{low:-2,mid:1,high:3}],["compressor",{amount:45,makeup:3}],["reverb",{mix:.18,decay:1.6}]])},
    {name:"Warm Vocal",target:"track",description:"Round and close: low warmth, soft saturation, short echo.",
     chain:starterChain([["eq",{low:2,mid:1,high:-1}],["saturation",{amount:18,mix:.7}],["compressor",{amount:35,makeup:2}],["delay",{mix:.12,time:.22,feedback:.25}]])},
    {name:"Trap Beat",target:"track",description:"Punchy beat chain: low lift, firm compression, light drive.",
     chain:starterChain([["eq",{low:4,mid:-1,high:2}],["compressor",{amount:55,makeup:2}],["saturation",{amount:12,mix:.6}]])},
    {name:"Lo-Fi Beat",target:"track",description:"Dusty and mellow: rolled-off top, warm drive, woozy chorus.",
     chain:starterChain([["eq",{low:2,mid:1,high:-4}],["saturation",{amount:22,mix:.8}],["chorus",{mix:.25,rate:.7,depth:5}],["reverb",{mix:.15,decay:1.2}]])},
    {name:"Big Room",target:"track",description:"Space first: long reverb with a dotted echo behind it.",
     chain:starterChain([["reverb",{mix:.45,decay:3.2}],["delay",{mix:.2,time:.375,feedback:.35}]])},
    {name:"Master Polish",target:"master",description:"Final glue for the whole song: gentle EQ, light compression, a hint of warmth.",
     chain:starterChain([["eq",{low:1,mid:0,high:1.5}],["compressor",{amount:30,makeup:1}],["saturation",{amount:8,mix:.5}]])}
  ];
  function serializePreset(preset){
    const name=String(preset?.name||"").trim().slice(0,80);
    if(!name)throw new Error("Give the preset a name first.");
    const target=preset?.target==="master"?"master":"track";
    const out={format:PRESET_FORMAT,version:1,name,target,
      description:String(preset?.description||"").slice(0,240),
      chain:normalizeChain(preset?.chain)};
    if(preset?.instrument&&typeof preset.instrument==="object"){
      out.instrument={preset:String(preset.instrument.preset||"").slice(0,80),
        octave:clamp(Math.round(num(preset.instrument.octave,4)),3,5)};
    }
    return out;
  }
  function parsePreset(raw){
    let data=raw;
    if(typeof raw==="string"){try{data=JSON.parse(raw);}catch(e){throw new Error("That preset file is not valid JSON.");}}
    if(!data||data.format!==PRESET_FORMAT)throw new Error("That file is not a StarRise preset.");
    if(data.version!==1)throw new Error("That preset uses a newer StarRise format. Update StarRise to open it.");
    const preset=serializePreset(data);
    if(!preset.chain.length)throw new Error("That preset has no usable effects in it.");
    return preset;
  }
  // Fresh slot ids so an applied preset never collides with live WAM nodes.
  function presetToChain(preset){
    return normalizeChain(preset?.chain).map(slot=>({...slot,id:freshId(slot.type),params:{...slot.params},...(slot.wam?{wam:{...slot.wam}}:{})}));
  }

  // ---- WAM 2.0 host ----
  // Minimal host subset: dynamic-import the plugin module, call its
  // createInstance(audioContext, groupId), insert instance.audioNode in
  // the rack, and mount instance.createGui() when offered. Plugins built
  // on the @webaudiomodules/sdk v2 follow exactly this shape.
  function createWamHost(options){
    const importModule=options?.importModule;
    if(typeof importModule!=="function")throw new Error("WAM host needs a module loader.");
    const instances=new Map();
    let counter=0;
    async function load(url,ac){
      const check=validateWamUrl(url);
      if(!check.ok)throw new Error(check.reason);
      if(!ac||typeof ac.createGain!=="function")throw new Error("Start the studio audio first, then load the plugin.");
      let mod;
      try{mod=await importModule(check.url);}
      catch(e){throw new Error("StarRise could not load that plugin module. Check the URL and that the plugin allows cross-origin loading.");}
      const Plugin=mod?.default||mod;
      if(!Plugin||typeof Plugin.createInstance!=="function")throw new Error("That module is not a WAM plugin (no createInstance). WAM 2.0 plugins export one by default.");
      const groupId="starrise-"+(++counter);
      const instance=await Plugin.createInstance(ac,groupId);
      const node=instance?.audioNode||instance?.node;
      if(!node||typeof node.connect!=="function")throw new Error("That WAM plugin did not provide an audio node StarRise can insert.");
      const name=String(Plugin.descriptor?.name||Plugin.name||instance?.name||"WAM Plugin").slice(0,80);
      const record={id:"wam-"+counter,url:check.url,name,instance,node,groupId,
        async createGui(){
          if(typeof instance.createGui!=="function")return null;
          return instance.createGui();
        },
        destroy(){
          try{if(typeof node.disconnect==="function")node.disconnect();}catch(e){/* already out */}
          if(typeof instance.destroy==="function")instance.destroy();
          instances.delete(record.id);
        }};
      instances.set(record.id,record);
      return record;
    }
    return{load,instances,
      nodeForSlot(slotId){const r=instances.get(slotId);return r?r.node:null;},
      nodesBySlot(){const out={};for(const r of instances.values())out[r.id]=r.node;return out;}};
  }

  return{MAX_SLOTS,PRESET_FORMAT,EFFECTS,validateWamUrl,defaultParams,normalizeChain,makeSlot,addSlot,removeSlot,moveSlot,setBypass,setParam,chainSignature,chainHasWam,saturationCurve,makeImpulse,createPitchShifter,buildChain,STARTER_PRESETS,serializePreset,parsePreset,presetToChain,createWamHost};
});
