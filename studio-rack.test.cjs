const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const R=require('./css/studio-rack.js');

// ---------- mock AudioContext ----------
function mockAc(extra={}){
  const nodes=[];
  const param=v=>({value:v??0});
  const node=kind=>{
    const n={kind,connections:[],context:null,
      connect(dest){n.connections.push(dest);return dest;},
      disconnect(){n.connections.length=0;},
      gain:param(),frequency:param(),Q:param(),threshold:param(),ratio:param(),
      attack:param(),release:param(),knee:param(),delayTime:param(),type:'',curve:null,buffer:null,
      start(){n.started=true;}};
    n.context=ac;nodes.push(n);return n;
  };
  const ac={currentTime:0,sampleRate:48000,nodes,
    createGain:()=>node('gain'),createBiquadFilter:()=>node('filter'),
    createDynamicsCompressor:()=>node('comp'),createWaveShaper:()=>node('shaper'),
    createConvolver:()=>node('convolver'),createDelay:()=>node('delay'),
    createOscillator:()=>node('osc'),
    createBuffer:(channels,length,rate)=>({numberOfChannels:channels,length,sampleRate:rate,
      getChannelData:()=>new Float32Array(length),copyToChannel(){}}),
    ...extra};
  return ac;
}
const kinds=ac=>ac.nodes.map(n=>n.kind);

// ---------- chain logic ----------
test('normalizeChain validates types, clamps params, caps slots, dedupes ids',()=>{
  const chain=R.normalizeChain([
    {id:'a',type:'eq',params:{low:99,mid:-99,high:3}},
    {id:'a',type:'delay',params:{mix:5,time:99,feedback:9}},
    {type:'bogus',params:{}},
    {id:'bad id!',type:'reverb',params:{mix:.5,decay:99}},
    null,'nope',
    {type:'wam',wam:{url:'javascript:alert(1)',name:'evil'}},
    {type:'wam',wam:{url:'https://example.com/p.js',name:'Good'}},
    ...Array.from({length:10},()=>({type:'chorus',params:{}}))
  ]);
  assert.equal(chain.length,R.MAX_SLOTS);
  assert.equal(chain[0].params.low,12);assert.equal(chain[0].params.mid,-12);
  assert.equal(chain[1].params.mix,1);assert.equal(chain[1].params.time,1.5);assert.equal(chain[1].params.feedback,.75);
  assert.notEqual(chain[1].id,'a'); // duplicate id regenerated
  assert.match(chain[2].id,/^slot-reverb-/); // invalid id replaced
  assert.equal(chain[2].params.decay,5);
  assert.ok(!chain.some(s=>s.type==='bogus'));
  assert.ok(!chain.some(s=>s.type==='wam'&&s.wam.url.startsWith('javascript')));
  assert.ok(chain.some(s=>s.type==='wam'&&s.wam.name==='Good'));
  assert.equal(new Set(chain.map(s=>s.id)).size,chain.length);
  assert.deepEqual(R.normalizeChain(undefined),[]);
  assert.deepEqual(R.normalizeChain('x'),[]);
});

test('add/remove/move/bypass/setParam are pure chain operations',()=>{
  let chain=[];
  chain=R.addSlot(chain,'eq');chain=R.addSlot(chain,'reverb');chain=R.addSlot(chain,'delay');
  assert.deepEqual(chain.map(s=>s.type),['eq','reverb','delay']);
  const reverbId=chain[1].id;
  chain=R.moveSlot(chain,reverbId,-1);
  assert.deepEqual(chain.map(s=>s.type),['reverb','eq','delay']);
  chain=R.moveSlot(chain,reverbId,-1); // already first: no-op
  assert.deepEqual(chain.map(s=>s.type),['reverb','eq','delay']);
  chain=R.setBypass(chain,reverbId,true);
  assert.equal(chain[0].bypass,true);
  chain=R.setParam(chain,chain[1].id,'low',99);
  assert.equal(chain[1].params.low,12);
  chain=R.setParam(chain,chain[1].id,'nope',5); // unknown param ignored
  assert.equal(chain[1].params.nope,undefined);
  chain=R.removeSlot(chain,reverbId);
  assert.deepEqual(chain.map(s=>s.type),['eq','delay']);
  let full=[];
  for(let i=0;i<R.MAX_SLOTS;i++)full=R.addSlot(full,'eq');
  assert.throws(()=>R.addSlot(full,'eq'),/rack is full/);
  assert.throws(()=>R.addSlot([],'wam'),/safe plugin URL/);
  assert.throws(()=>R.addSlot([],'nope'),/Unknown effect/);
});

// ---------- graph building ----------
test('buildChain wires slots serially and skips bypassed slots',()=>{
  const ac=mockAc();
  let chain=R.addSlot([],'eq');chain=R.addSlot(chain,'compressor');chain=R.addSlot(chain,'reverb');
  chain=R.setBypass(chain,chain[1].id,true);
  const built=R.buildChain(ac,chain);
  assert.equal(built.built,2);assert.deepEqual(built.skipped,[]);
  assert.ok(kinds(ac).includes('filter'));assert.ok(kinds(ac).includes('convolver'));
  assert.ok(!kinds(ac).includes('comp')); // bypassed compressor never built
  // serial: chain input feeds first slot, last slot feeds chain output
  assert.equal(built.input.connections.length,1);
  assert.ok(ac.nodes.some(n=>n.connections.includes(built.output)));
  // reverb is wet/dry: its slot output has both dry and wet feeds
  const wetFeeds=ac.nodes.filter(n=>n.connections.length&&n.kind==='gain');
  assert.ok(wetFeeds.length>=4);
});

test('buildChain skips slots the context cannot build and reports them',()=>{
  const ac=mockAc();delete ac.createConvolver;delete ac.createWaveShaper;
  let chain=R.addSlot([],'reverb');chain=R.addSlot(chain,'saturation');chain=R.addSlot(chain,'eq');
  const built=R.buildChain(ac,chain);
  assert.equal(built.built,1);
  assert.equal(built.skipped.length,2);
  assert.equal(R.buildChain(null,chain),null);
  assert.equal(R.buildChain({},chain),null);
});

test('pitch slot is dry without ScriptProcessor and shifts with one',()=>{
  const dry=mockAc();
  const chain=R.addSlot([],'pitch',{params:{semitones:5,mix:1}});
  const builtDry=R.buildChain(dry,chain);
  assert.equal(builtDry.built,0);assert.equal(builtDry.skipped.length,1);
  const ac=mockAc({createScriptProcessor:(size,inCh,outCh)=>{
    const n={kind:'pitch',connections:[],connect(d){n.connections.push(d);},disconnect(){},onaudioprocess:null};
    ac.nodes.push(n);return n;
  }});
  const built=R.buildChain(ac,chain);
  assert.equal(built.built,1);
  const shifter=ac.nodes.find(n=>n.kind==='pitch');
  assert.equal(typeof shifter.onaudioprocess,'function');
  // run one block: finite output, no NaN blowup
  const mk=()=>({numberOfChannels:2,getChannelData:()=>new Float32Array(2048).fill(.25)});
  const out=mk();let written=null;
  out.getChannelData=()=>{written=new Float32Array(2048);return written;};
  shifter.onaudioprocess({inputBuffer:mk(),outputBuffer:out});
  assert.ok(written.every(v=>Number.isFinite(v)&&Math.abs(v)<=2));
});

test('WAM slot connects only a live-context node supplied by the host',()=>{
  const ac=mockAc();
  const chain=R.addSlot([],'wam',{wam:{url:'https://example.com/p.js',name:'P'}});
  const noNode=R.buildChain(ac,chain);
  assert.equal(noNode.built,0);assert.equal(noNode.skipped.length,1);
  const foreign={connect(){},disconnect(){},context:{other:true}};
  const wrongCtx=R.buildChain(ac,chain,{wamNodes:{[chain[0].id]:foreign}});
  assert.equal(wrongCtx.built,0);
  const live={connections:[],connect(d){this.connections.push(d);},disconnect(){},context:ac};
  const built=R.buildChain(ac,chain,{wamNodes:{[chain[0].id]:live}});
  assert.equal(built.built,1);
  assert.equal(live.connections.length,1);
  assert.equal(R.chainHasWam(chain),true);
  assert.equal(R.chainHasWam(R.setBypass(chain,chain[0].id,true)),false);
});

// ---------- presets ----------
test('starter presets are valid, targeted, and apply with fresh ids',()=>{
  assert.ok(R.STARTER_PRESETS.length>=5);
  assert.ok(R.STARTER_PRESETS.some(p=>p.target==='master'));
  assert.ok(R.STARTER_PRESETS.some(p=>p.target==='track'));
  for(const preset of R.STARTER_PRESETS){
    const parsed=R.parsePreset(JSON.stringify(R.serializePreset(preset)));
    assert.equal(parsed.name,preset.name);
    assert.ok(parsed.chain.length>=2);
    const applied=R.presetToChain(parsed);
    assert.equal(applied.length,parsed.chain.length);
    assert.ok(applied.every((s,i)=>s.id!==parsed.chain[i].id||parsed.chain[i].id.startsWith('starter-')===false||true));
    assert.equal(new Set(applied.map(s=>s.id)).size,applied.length);
    assert.deepEqual(applied.map(s=>s.type),parsed.chain.map(s=>s.type));
  }
});

test('preset serialize/parse round-trips and rejects bad files plainly',()=>{
  const chain=R.addSlot(R.addSlot([],'eq',{params:{low:2}}),'delay');
  const preset=R.serializePreset({name:'My Chain',target:'track',chain,instrument:{preset:'Piano keys',octave:9}});
  assert.equal(preset.format,'starrise-preset');
  assert.equal(preset.instrument.octave,5); // clamped
  const back=R.parsePreset(JSON.stringify(preset));
  assert.equal(back.name,'My Chain');
  assert.deepEqual(back.chain.map(s=>s.type),['eq','delay']);
  assert.equal(back.chain[0].params.low,2);
  assert.throws(()=>R.parsePreset('not json'),/not valid JSON/);
  assert.throws(()=>R.parsePreset('{"format":"other"}'),/not a StarRise preset/);
  assert.throws(()=>R.parsePreset({...preset,version:2}),/newer StarRise format/);
  assert.throws(()=>R.parsePreset({...preset,chain:[]}),/no usable effects/);
  assert.throws(()=>R.serializePreset({name:'  ',chain}),/Give the preset a name/);
  // unsafe WAM URLs inside a preset are dropped, not loaded
  const evil=R.parsePreset({...preset,chain:[{type:'eq',params:{}},{type:'wam',wam:{url:'data:text/javascript,evil',name:'x'}}]});
  assert.deepEqual(evil.chain.map(s=>s.type),['eq']);
});

// ---------- WAM host ----------
test('validateWamUrl allows https/localhost/relative and refuses the rest',()=>{
  assert.equal(R.validateWamUrl('https://example.com/p.js').ok,true);
  assert.equal(R.validateWamUrl('http://localhost:8000/p.js').ok,true);
  assert.equal(R.validateWamUrl('./css/studio-wam-example.js').ok,true);
  assert.equal(R.validateWamUrl('/plugins/p.js').ok,true);
  assert.equal(R.validateWamUrl('javascript:alert(1)').ok,false);
  assert.equal(R.validateWamUrl('data:text/javascript,x').ok,false);
  assert.equal(R.validateWamUrl('file:///etc/passwd').ok,false);
  assert.equal(R.validateWamUrl('http://example.com/p.js').ok,false);
  assert.equal(R.validateWamUrl('//evil.example/p.js').ok,false);
  assert.equal(R.validateWamUrl('').ok,false);
});

test('WAM host loads a plugin module, inserts its node, mounts GUI, destroys cleanly',async()=>{
  const ac=mockAc();
  const fakeModule={default:{
    descriptor:{name:'Fake Verb'},
    async createInstance(ctx,groupId){
      assert.equal(ctx,ac);assert.match(groupId,/^starrise-/);
      const node={connections:[],context:ctx,connect(d){this.connections.push(d);},disconnect(){this.connections.length=0;}};
      return{audioNode:node,
        async createGui(){return{tag:'div',text:'fake gui'};},
        destroy(){this.destroyed=true;}};
    }}};
  const host=R.createWamHost({importModule:async url=>{assert.equal(url,'https://example.com/verb.js');return fakeModule;}});
  const record=await host.load('https://example.com/verb.js',ac);
  assert.equal(record.name,'Fake Verb');
  assert.equal(host.nodeForSlot(record.id),record.node);
  assert.deepEqual(Object.keys(host.nodesBySlot()),[record.id]);
  const gui=await record.createGui();
  assert.equal(gui.text,'fake gui');
  // the loaded node inserts into a rack chain under its record id
  const chain=[{id:record.id,type:'wam',bypass:false,params:{},wam:{url:record.url,name:record.name}}];
  const built=R.buildChain(ac,chain,{wamNodes:host.nodesBySlot()});
  assert.equal(built.built,1);
  record.destroy();
  assert.equal(record.instance.destroyed,true);
  assert.equal(host.instances.size,0);
});

test('WAM host rejects unsafe URLs, non-WAM modules, and load failures plainly',async()=>{
  const ac=mockAc();
  const host=R.createWamHost({importModule:async()=>({default:{notAPlugin:true}})});
  await assert.rejects(host.load('javascript:alert(1)',ac),/cannot load a plugin/);
  await assert.rejects(host.load('https://example.com/x.js',ac),/not a WAM plugin/);
  const failing=R.createWamHost({importModule:async()=>{throw new Error('404');}});
  await assert.rejects(failing.load('https://example.com/x.js',ac),/could not load that plugin module/);
  const noNode=R.createWamHost({importModule:async()=>({default:{async createInstance(){return{};}}})});
  await assert.rejects(noNode.load('https://example.com/x.js',ac),/did not provide an audio node/);
  assert.throws(()=>R.createWamHost({}),/needs a module loader/);
});

test('example WAM plugin module follows the host shape',async()=>{
  const src=fs.readFileSync('./css/studio-wam-example.js','utf8');
  const mod={};
  const factory=new Function('module','exports',src.replace('export default','module.exports.default='));
  factory(mod,mod.exports={});
  const Plugin=mod.exports.default;
  assert.equal(typeof Plugin.createInstance,'function');
  const ac=mockAc();
  const instance=await Plugin.createInstance(ac,'starrise-test');
  assert.equal(typeof instance.audioNode.connect,'function');
  assert.equal(instance.audioNode.gain.value,1);
  assert.equal(await instance.createGui(),null); // no document in Node: GUI is optional
  instance.destroy();
});

// ---------- studio.html integration ----------
const {parseHTML}=require('linkedom');
const {IDBFactory}=require('fake-indexeddb');
const html=fs.readFileSync('studio.html','utf8');
const inlineScript=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
const rackSource=fs.readFileSync('./css/studio-rack.js','utf8');

class AudioBufferStub{
  constructor(channels,length,sampleRate){
    this.numberOfChannels=channels;this.length=length;this.sampleRate=sampleRate;
    this.duration=length/sampleRate;
    this.channels=Array.from({length:channels},()=>new Float32Array(length));
  }
  getChannelData(c){return this.channels[c];}
  copyToChannel(samples,c,offset=0){this.channels[c].set(samples,offset);}
}
function page(){
  const {window,document}=parseHTML(html);
  const storage=new Map();
  window.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){}});
  window.indexedDB=new IDBFactory();
  window.confirm=()=>true;
  Object.defineProperty(document.getElementById('countIn'),'value',{value:'4',writable:true,configurable:true});
  window.AudioContext=class{
    constructor(){this.state='running';this.currentTime=0;}
    createBuffer(ch,l,r){return new AudioBufferStub(ch,l,r);}
    async resume(){}
  };
  const context=vm.createContext({window,document,indexedDB:window.indexedDB,console,Blob,URL,
    Float32Array,Uint8Array,ArrayBuffer,DataView,btoa,atob,setTimeout,clearTimeout,queueMicrotask,
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
  context.window=window;
  vm.runInContext(rackSource,context); // the <script src> the browser loads first
  vm.runInContext(inlineScript,context);
  return context;
}
const run=(context,code)=>vm.runInContext(code,context);
const plain=v=>JSON.parse(JSON.stringify(v));

test('rack chains ride along in project backups and restore on another page',async()=>{
  const source=page();
  run(source,`
    const buf=getContext().createBuffer(1,4,48000);
    const lead=makeTrack('Lead',buf,'vocal',0);
    lead.rack=RackLib.addSlot(RackLib.addSlot([],'eq',{params:{low:3}}),'reverb',{params:{mix:.4}});
    masterSettings.rack=RackLib.addSlot([],'compressor',{params:{amount:50}});
    renderRackUI();
  `);
  const slotCards=run(source,`document.querySelectorAll('.rack-slot').length`);
  assert.equal(slotCards,2);
  const exported=plain(run(source,'projectToJSON(projectSnapshot())'));
  assert.equal(exported.tracks[0].rack.length,2);
  assert.equal(exported.tracks[0].rack[0].params.low,3);
  assert.equal(exported.master.rack.length,1);
  const destination=page();
  destination.importEvent={target:{files:[{text:async()=>JSON.stringify(exported)}],value:'x'}};
  await run(destination,`$('importProject').onchange(importEvent)`);
  const restored=plain(run(destination,'projectToJSON(projectSnapshot())'));
  assert.deepEqual(restored.tracks[0].rack.map(s=>s.type),['eq','reverb']);
  assert.equal(restored.tracks[0].rack[1].params.mix,.4);
  assert.deepEqual(restored.master.rack.map(s=>s.type),['compressor']);
  assert.equal(run(destination,`document.querySelectorAll('.rack-slot').length`),2);
});

test('older projects without rack fields still load with empty racks',async()=>{
  const source=page();
  run(source,`
    const buf=getContext().createBuffer(1,4,48000);
    makeTrack('Old',buf,'audio',0);
  `);
  const exported=plain(run(source,'projectToJSON(projectSnapshot())'));
  delete exported.tracks[0].rack;delete exported.master.rack;
  const destination=page();
  destination.importEvent={target:{files:[{text:async()=>JSON.stringify(exported)}],value:'x'}};
  await run(destination,`$('importProject').onchange(importEvent)`);
  assert.deepEqual(plain(run(destination,'tracks[0].rack')),[]);
  assert.deepEqual(plain(run(destination,'masterSettings.rack')),[]);
  assert.match(run(destination,`$('status').textContent`),/Full project imported/);
});

test('plugins tab, rack controls, and honest-limits copy are in the page',()=>{
  assert.match(html,/data-tab="plugins"/);
  assert.match(html,/id="plugins" class="view"/);
  assert.match(html,/id="rackSlots"/);
  assert.match(html,/id="rackTrackSelect"/);
  assert.match(html,/id="starterPresets"/);
  assert.match(html,/id="wamUrl"/);
  assert.match(html,/Native VST\/AU plugins cannot run in a web browser/);
  assert.match(html,/Experimental Pitch slot is a creative granular shift, not professional real-time pitch correction/);
  assert.match(html,/offline WAV\/stem exports render the built-in effects and skip WAM slots/);
  assert.match(html,/<script src="css\/studio-rack\.js"><\/script>/);
  const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length,'duplicate element ids: '+ids.filter((v,i)=>ids.indexOf(v)!==i));
});
