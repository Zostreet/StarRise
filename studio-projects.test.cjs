const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { IDBFactory } = require('fake-indexeddb');

const html = fs.readFileSync('studio.html', 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];

// DOM and IndexedDB run independently of the page code. Only audio hardware
// and drawing are stubbed: these tests check session data and UI controls.
class AudioBufferStub {
  constructor(channels, length, sampleRate) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
  copyToChannel(samples, channel, offset = 0) { this.channels[channel].set(samples, offset); }
}

function page(indexedDB = new IDBFactory(), confirmation = true) {
  const { window, document } = parseHTML(html);
  const storage = new Map();
  window.HTMLCanvasElement.prototype.getContext = () => ({
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}
  });
  window.indexedDB = indexedDB;
  window.confirm = () => confirmation;
  // linkedom omits the native select.value setter used by project restore.
  Object.defineProperty(document.getElementById('countIn'), 'value', {
    value:'4', writable:true, configurable:true
  });
  window.AudioContext = class {
    constructor() { this.state = 'running'; this.currentTime = 0; }
    createBuffer(channels, length, rate) { return new AudioBufferStub(channels, length, rate); }
    async resume() {}
  };
  const context = vm.createContext({
    window, document, indexedDB, console, Blob, URL, Float32Array, Uint8Array,
    ArrayBuffer, DataView, btoa, atob, setTimeout, clearTimeout, queueMicrotask,
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value)
    }
  });
  vm.runInContext(script, context);
  return context;
}
const run = (context, code) => vm.runInContext(code, context);
const plain = value => JSON.parse(JSON.stringify(value));

function seed(context) {
  run(context, `
    const voice = getContext().createBuffer(2, 4, 48000);
    voice.copyToChannel(new Float32Array([0, .00001, -.7, 1.2]), 0);
    voice.copyToChannel(new Float32Array([.5, -.25, .125, 0]), 1);
    const lead = makeTrack('Lead 🎤', voice, 'vocal', .125);
    Object.assign(lead, {volume: .63, pan: -.4, eq: 3, compression: 35, reverb: 20, delay: 15});
    const sample = getContext().createBuffer(1, 3, 44100);
    sample.copyToChannel(new Float32Array([-.25, .75, -.125]), 0);
    pads[12].name = 'Recorded Sample 1'; pads[12].buffer = sample; pads[12].pattern[3] = true;
    $('projectName').value = 'A real saved session'; $('bpm').value = '92';
    renderTracks();
  `);
}

async function portable(context) {
  run(context, 'download = (blob, name) => { window.testDownload = {blob, name}; };');
  await run(context, '$(' + JSON.stringify('exportProject') + ').onclick()');
  return run(context, 'window.testDownload');
}

async function importText(context, text) {
  context.importEvent = { target: { files: [{ text: async () => text }], value: 'selected-file' } };
  await run(context, '$(' + JSON.stringify('importProject') + ').onchange(importEvent)');
}

test('Save and Load reopen all track and pad PCM, sample rates, and mix settings in a new page', async () => {
  const database = new IDBFactory(), first = page(database);
  seed(first);
  const expected = plain(run(first, 'projectToJSON(projectSnapshot())'));
  await run(first, '$(' + JSON.stringify('saveProject') + ').onclick()');
  assert.match(run(first, '$(' + JSON.stringify('status') + ').textContent'), /Saved on this device, including 1 audio tracks and 1 imported samples/);
  // Reload means a fresh JS context with none of the old in-memory audio.
  const reopened = page(database);
  assert.equal(run(reopened, 'tracks.length'), 0);
  await run(reopened, '$(' + JSON.stringify('loadProject') + ').onclick()');
  const actual = plain(run(reopened, 'projectToJSON(projectSnapshot())'));
  delete actual.savedAt; delete expected.savedAt;
  assert.deepEqual(actual, expected);
  assert.equal(run(reopened, 'nextTrackId'), 2);
});

test('portable project restores sample-exact stereo and imported pad audio on another device', async () => {
  const source = page(); seed(source);
  const output = await portable(source);
  assert.equal(output.name, 'A-real-saved-session-project.json');
  const text = await output.blob.text(), destination = page();
  await importText(destination, text);
  assert.equal(run(destination, '$(' + JSON.stringify('projectName') + ').value'), 'A real saved session');
  assert.deepEqual(Array.from(run(destination, 'tracks[0].buffer.getChannelData(0)')), Array.from(new Float32Array([0, .00001, -.7, 1.2])));
  assert.deepEqual(Array.from(run(destination, 'tracks[0].buffer.getChannelData(1)')), [.5, -.25, .125, 0]);
  assert.equal(run(destination, 'tracks[0].buffer.sampleRate'), 48000);
  assert.equal(run(destination, 'pads[12].buffer.sampleRate'), 44100);
  assert.equal(run(destination, 'pads[12].pattern[3]'), true);
  assert.match(run(destination, '$(' + JSON.stringify('status') + ').textContent'), /Full project imported with its audio/);
  assert.equal(destination.importEvent.target.value, '');
});

test('damaged or missing audio is rejected before replacing a current session', async () => {
  const source = page(); seed(source);
  const output = await portable(source), original = JSON.parse(await output.blob.text());
  for (const mutate of [
    data => { data.tracks[0].audio = null; },
    data => { data.tracks[0].audio.channels[0] = 'AA=='; },
    data => { data.tracks[0].pan = 100; },
    data => { data.pads[0].pattern = [true]; },
    data => { data.tracks[0].audio.channels[0] = '!!!!'; }
  ]) {
    const destination = page(); seed(destination);
    const expected = plain(run(destination, 'projectToJSON(projectSnapshot())'));
    const damaged = structuredClone(original); mutate(damaged);
    await importText(destination, JSON.stringify(damaged));
    const actual = plain(run(destination, 'projectToJSON(projectSnapshot())'));
    delete actual.savedAt; delete expected.savedAt;
    assert.deepEqual(actual, expected);
    assert.match(run(destination, '$(' + JSON.stringify('status') + ').textContent'), /Project action failed:/);
    assert.equal(run(destination, 'projectBusy'), false);
  }
});

test('an aborted save reports failure and keeps the previous committed audio', async () => {
  const context = page(); seed(context);
  await run(context, '$(' + JSON.stringify('saveProject') + ').onclick()');
  const before = await run(context, 'readProject()');
  const db = await run(context, 'openProjectDatabase()');
  const transaction = db.transaction.bind(db);
  db.transaction = (...args) => {
    const tx = transaction(...args);
    if (args[1] === 'readwrite') queueMicrotask(() => tx.abort());
    return tx;
  };
  run(context, '$(' + JSON.stringify('projectName') + ').value = "Unsaved revision"');
  await run(context, '$(' + JSON.stringify('saveProject') + ').onclick()');
  const after = await run(context, 'readProject()');
  assert.equal(after.name, before.name);
  assert.deepEqual(after.tracks[0].audio, before.tracks[0].audio);
  assert.match(run(context, '$(' + JSON.stringify('status') + ').textContent'), /Project action failed:/);
  assert.equal(run(context, '$(' + JSON.stringify('saveProject') + ').disabled'), false);
});

test('unavailable storage keeps audio in-session and full-file backup still works', async () => {
  const context = page(); seed(context);
  context.window.indexedDB = undefined;
  await run(context, '$(' + JSON.stringify('saveProject') + ').onclick()');
  assert.match(run(context, '$(' + JSON.stringify('status') + ').textContent'), /Device storage is unavailable/);
  assert.equal(run(context, 'tracks.length'), 1);
  const output = await portable(context);
  assert.equal(JSON.parse(await output.blob.text()).tracks[0].audio.channels.length, 2);
});

test('older settings remain importable without removing current audio', async () => {
  const context = page(); seed(context);
  const legacy = plain(run(context, 'projectSettings()'));
  legacy.version = 1; delete legacy.format; legacy.name = 'Older session'; legacy.tracks[0].volume = .2;
  await importText(context, JSON.stringify(legacy));
  assert.equal(run(context, 'tracks[0].buffer.length'), 4);
  assert.equal(run(context, 'pads[12].buffer.length'), 3);
  assert.equal(run(context, 'tracks[0].volume'), .2);
  assert.match(run(context, '$(' + JSON.stringify('status') + ').textContent'), /backup contains no audio/);
});

test('declining project replacement keeps the current tracks and settings', async () => {
  const source = page(); seed(source);
  const output = await portable(source), destination = page(new IDBFactory(), false);
  seed(destination); run(destination, '$(' + JSON.stringify('projectName') + ').value = "Keep this one"');
  await importText(destination, await output.blob.text());
  assert.equal(run(destination, '$(' + JSON.stringify('projectName') + ').value'), 'Keep this one');
  assert.equal(run(destination, 'tracks.length'), 1);
  assert.match(run(destination, '$(' + JSON.stringify('status') + ').textContent'), /Import cancelled/);
});

test('mixer controls change actual track volume/mute and Remove works from the mixer', () => {
  const context = page(); seed(context);
  run(context, `
    const mixerVolume = $('mixerTracks').querySelector('input[data-setting="volume"]');
    mixerVolume.value = '.37'; mixerVolume.oninput({currentTarget: mixerVolume});
    const mixerMute = $('mixerTracks').querySelector('input[data-setting="mute"]');
    mixerMute.checked = true; mixerMute.onchange({currentTarget: mixerMute});
  `);
  assert.equal(run(context, 'tracks[0].volume'), .37);
  assert.equal(run(context, 'tracks[0].mute'), true);
  assert.equal(run(context, '$(' + JSON.stringify('recordTracks') + ').querySelector(\'input[data-setting="volume"]\').value'), '0.37');
  assert.equal(run(context, '$(' + JSON.stringify('recordTracks') + ').querySelector(\'input[data-setting="mute"]\').checked'), true);
  run(context, '[...$("mixerTracks").querySelectorAll("button")].find(b=>b.textContent==="Remove").onclick()');
  assert.equal(run(context, 'tracks.length'), 0);
});

test('all dry, reverb, and delay paths pass through track volume', () => {
  const context = page(); seed(context);
  const nodes = [];
  const node = () => {
    const value = { value: 0 };
    const result = { edges: [], gain: {...value}, frequency: {...value}, Q: {...value},
      threshold: {...value}, ratio: {...value}, attack: {...value},
      release: {...value}, pan: {...value}, delayTime: {...value},
      connect(target) { this.edges.push(target); return target; } };
    nodes.push(result); return result;
  };
  context.graph = { sampleRate: 8000, createBufferSource: node, createGain: node,
    createBiquadFilter: node, createDynamicsCompressor: node,
    createStereoPanner: node, createConvolver: node, createDelay: node,
    createBuffer: (channels, length, rate) => new AudioBufferStub(channels, length, rate) };
  context.output = { edges: [] };
  run(context, 'Object.assign(tracks[0], {volume:0, reverb:100, delay:100}); connectTrack(tracks[0], graph, output)');
  const volume = nodes.find(n => n.gain.value === 0 && n.edges.some(next => next.pan));
  assert.ok(volume, 'track-volume node exists');
  const reachable = (start, excluded) => {
    const queue = [start], visited = new Set();
    while (queue.length) {
      const next = queue.shift();
      if (next === excluded || visited.has(next)) continue;
      if (next === context.output) return true;
      visited.add(next); queue.push(...next.edges);
    }
    return false;
  };
  assert.equal(reachable(nodes[0]), true);
  assert.equal(reachable(nodes[0], volume), false, 'effects cannot bypass track volume');
});

test('ending the final source clears playback state and all-muted sessions do not start', async () => {
  const context = page(); seed(context);
  run(context, 'const finishedSource = {stop(){}}; addSource(finishedSource, getContext()); playing=true; finishedSource.onended()');
  assert.equal(run(context, 'playing'), false);
  assert.match(run(context, '$(' + JSON.stringify('status') + ').textContent'), /Playback finished/);
  run(context, 'tracks[0].mute=true');
  await run(context, 'playSession()');
  assert.equal(run(context, 'playing'), false);
  assert.match(run(context, '$(' + JSON.stringify('status') + ').textContent'), /All tracks are muted/);
});

function seedEditable(context) {
  run(context, `
    const originalAudio = getContext().createBuffer(2, 16000, 8000);
    originalAudio.getChannelData(0)[2000] = .8;
    originalAudio.getChannelData(1)[6000] = -.7;
    makeTrack('Lead Vocal', originalAudio, 'vocal');
  `);
}

function applyFromView(context, view, values) {
  context.editValues = values;
  context.editView = view;
  return run(context, `
    (() => {
      const row = $(editView).querySelector('.track');
      for (const [key, value] of Object.entries(editValues)) row.querySelector('[data-edit="'+key+'"]').value = String(value);
      [...row.querySelectorAll('button')].find(b=>b.textContent==='Apply Track Edit').onclick();
    })()
  `);
}

test('recording and mixer editors position and trim audio without changing original PCM', () => {
  const context = page(); seedEditable(context);
  applyFromView(context, 'recordTracks', {name:'Chorus',offset:2.5,trimStart:.25,trimEnd:1.25});
  assert.equal(run(context, 'tracks[0].name'), 'Chorus');
  assert.equal(run(context, 'tracks[0].buffer===originalAudio'), true);
  assert.equal(run(context, 'tracks[0].buffer.length'), 16000);
  assert.equal(run(context, 'sessionDuration()'), 3.5);
  assert.match(run(context, '$("arrangement").querySelector("[role=img]").getAttribute("aria-label")'), /Chorus: starts at 2.5 seconds, plays 1 seconds/);
  assert.equal(run(context, '$("mixerTracks").querySelector("[data-edit=offset]").value'), '2.5');
  applyFromView(context, 'mixerTracks', {offset:4,trimStart:.5,trimEnd:1.5});
  assert.equal(run(context, 'tracks[0].offset'), 4);
  assert.equal(run(context, '$("recordTracks").querySelector("[data-edit=trimStart]").value'), '0.5');
  assert.equal(run(context, 'tracks[0].buffer.getChannelData(0)[2000]'), Math.fround(.8));
  assert.equal(run(context, 'tracks[0].buffer.getChannelData(1)[6000]'), Math.fround(-.7));
});

test('playback, full mix, and stems use the selected source interval at the arranged start', async () => {
  const context = page(); seedEditable(context);
  applyFromView(context, 'recordTracks', {offset:2.5,trimStart:.25,trimEnd:1.25});
  run(context, `
    connectTrack = () => ({start(...args){window.scheduled = args;}});
    scheduleTrack(tracks[0], getContext(), 10, {});
  `);
  assert.deepEqual(plain(run(context, 'window.scheduled')), [12.5,.25,1]);
  context.OfflineAudioContext = class {
    constructor(channels, frames, rate) { this.destination = {}; this.frames=frames; this.rate=rate; }
    async startRendering() { return {frames:this.frames,rate:this.rate}; }
  };
  const mix = await run(context, 'renderSession()');
  assert.equal(mix.frames, Math.ceil(6.5*44100));
  assert.deepEqual(plain(run(context, 'window.scheduled')), [2.5,.25,1]);
  const stem = await run(context, 'renderSession(tracks[0])');
  assert.equal(stem.frames, mix.frames, 'stem uses the trimmed length plus its song position and FX tail');
});

test('invalid and empty trim windows leave the current track and undo history intact', () => {
  const context = page(); seedEditable(context);
  const before = plain(run(context, 'projectSettings()'));
  for (const changes of [
    {offset:-1,trimStart:0,trimEnd:2},
    {offset:0,trimStart:.5,trimEnd:.5},
    {offset:0,trimStart:0,trimEnd:2.1},
    {offset:0,trimStart:-.1,trimEnd:1},
    {offset:0,trimStart:0,trimEnd:Infinity}
  ]) {
    context.badChanges = changes;
    assert.equal(run(context, 'editTrack(tracks[0],{name:"Bad edit",...badChanges})'), false);
    assert.deepEqual(plain(run(context, 'projectSettings()')), before);
    assert.equal(run(context, 'trackEditHistory.length'), 0);
  }
  applyFromView(context,'recordTracks',{offset:'',trimStart:0,trimEnd:2});
  assert.deepEqual(plain(run(context, 'projectSettings()')), before);
  assert.match(run(context, '$("status").textContent'), /Enter a number/);
});

test('duplicates follow the trimmed section and undo restores removed audio without dropping newer tracks', () => {
  const context = page(); seedEditable(context);
  applyFromView(context,'recordTracks',{offset:2.5,trimStart:.25,trimEnd:1.25});
  run(context, '[...$("mixerTracks").querySelectorAll("button")].find(b=>b.textContent==="Duplicate").onclick()');
  assert.equal(run(context, 'tracks.length'), 2);
  assert.equal(run(context, 'tracks[1].offset'), 3.5);
  assert.equal(run(context, 'tracks[1].trimStart'), .25);
  assert.equal(run(context, 'tracks[1].buffer===tracks[0].buffer'), true);
  run(context, 'tracks[1].volume=.3; removeTrack(tracks[0]); makeTrack("New audio",originalAudio)');
  assert.equal(run(context, 'tracks.length'), 2);
  run(context, '$("undoTrackEdit").onclick()');
  assert.deepEqual(plain(run(context, 'tracks.map(t=>t.name)')), ['Lead Vocal','Lead Vocal copy','New audio']);
  assert.equal(run(context, 'tracks[0].buffer===originalAudio'), true);
  assert.equal(run(context, 'tracks[0].volume'), 1);
  assert.equal(run(context, 'tracks[1].volume'), .3);
  run(context, '$("undoTrackEdit").onclick()');
  assert.deepEqual(plain(run(context, 'tracks.map(t=>t.name)')), ['Lead Vocal','New audio']);
});

test('restoring full audio and undoing edits recover source bounds while retaining later mix changes', () => {
  const context = page(); seedEditable(context);
  applyFromView(context,'recordTracks',{offset:1,trimStart:.25,trimEnd:1.5});
  run(context, '[...$("recordTracks").querySelectorAll("button")].find(b=>b.textContent==="Restore Full Audio").onclick()');
  assert.equal(run(context, 'clipRange(tracks[0]).duration'), 2);
  assert.equal(run(context, 'tracks[0].offset'), 1);
  run(context, 'tracks[0].volume=.37; $("undoTrackEdit").onclick()');
  assert.equal(run(context, 'clipRange(tracks[0]).duration'), 1.25);
  assert.equal(run(context, 'tracks[0].volume'), .37);
  run(context, '$("undoTrackEdit").onclick()');
  assert.equal(run(context, 'tracks[0].offset'), 0);
  assert.equal(run(context, 'clipRange(tracks[0]).duration'), 2);
  assert.equal(run(context, 'tracks[0].volume'), .37);
  assert.equal(run(context, '$("undoTrackEdit").disabled'), true);
});

test('edited arrangements survive device saves and portable backups with full original stereo audio', async () => {
  const database=new IDBFactory(), first=page(database); seedEditable(first);
  applyFromView(first,'recordTracks',{name:'Edited lead',offset:4,trimStart:.25,trimEnd:1.25});
  run(first, 'duplicateTrack(tracks[0])');
  await run(first, '$("saveProject").onclick()');
  const output=await portable(first);
  const saved=page(database);
  await run(saved, '$("loadProject").onclick()');
  const imported=page();
  await importText(imported,await output.blob.text());
  for (const context of [saved,imported]) {
    assert.equal(run(context, 'tracks.length'), 2);
    assert.equal(run(context, 'tracks[0].trimStart'), .25);
    assert.equal(run(context, 'tracks[0].trimEnd'), 1.25);
    assert.equal(run(context, 'tracks[1].offset'), 5);
    assert.equal(run(context, 'sessionDuration()'), 6);
    assert.equal(run(context, 'tracks[0].buffer.length'), 16000);
    assert.equal(run(context, 'tracks[0].buffer.getChannelData(1)[6000]'), Math.fround(-.7));
    assert.equal(run(context, 'trackEditHistory.length'), 0);
    assert.equal(run(context, '$("undoTrackEdit").disabled'), true);
  }
});

test('older full-audio backups remain compatible and invalid saved trim bounds cannot replace a session', async () => {
  const source=page(); seedEditable(source);
  const output=await portable(source), original=JSON.parse(await output.blob.text());
  delete original.tracks[0].trimStart; delete original.tracks[0].trimEnd;
  const destination=page();
  await importText(destination,JSON.stringify(original));
  assert.equal(run(destination, 'clipRange(tracks[0]).duration'), 2);
  assert.equal(run(destination, 'tracks[0].trimStart'), 0);
  for (const end of [0,-1,2.1]) {
    const broken=structuredClone(original); broken.tracks[0].trimEnd=end; broken.name='Damaged';
    await importText(destination,JSON.stringify(broken));
    assert.equal(run(destination, 'tracks[0].name'), 'Lead Vocal');
    assert.equal(run(destination, 'clipRange(tracks[0]).duration'), 2);
    assert.match(run(destination, '$("status").textContent'), /Project action failed/);
  }
});

test('edits and undo are blocked during playback or recording and history holds at most twenty edits', () => {
  const context=page(); seedEditable(context);
  for(let i=1;i<=25;i++)applyFromView(context,'recordTracks',{offset:i,trimStart:0,trimEnd:2});
  assert.equal(run(context, 'trackEditHistory.length'), 20);
  for (const state of ['playing','recording']) {
    run(context, state+'=true; $("undoTrackEdit").onclick(); duplicateTrack(tracks[0]); removeTrack(tracks[0])');
    assert.equal(run(context, 'tracks.length'), 1);
    assert.equal(run(context, 'tracks[0].offset'), 25);
    assert.equal(run(context, 'trackEditHistory.length'), 20);
    run(context, state+'=false');
  }
  for(let i=0;i<20;i++)run(context,'$("undoTrackEdit").onclick()');
  assert.equal(run(context, 'tracks[0].offset'), 5);
  assert.equal(run(context, '$("undoTrackEdit").disabled'), true);
});

function recordingHarness({fallback=false,workletFailure=false,permission}={}) {
  const context=page(), h={context,nodes:[],worklets:[],timers:new Map(),requests:0};
  let timerId=0;
  context.setTimeout=(fn,ms)=>{const id=++timerId;h.timers.set(id,{fn,ms});return id;};
  context.clearTimeout=id=>h.timers.delete(id);
  h.track={stops:0,handlers:[],stop(){this.stops++;},addEventListener(type,handler){if(type==='ended')this.handlers.push(handler);}};
  h.stream={getTracks:()=>[h.track],getAudioTracks:()=>[h.track]};
  context.navigator={mediaDevices:{getUserMedia:async()=>{h.requests++;return permission?permission():h.stream;}}};
  function node(kind) {
    const param=()=>({value:0,setValueAtTime(){},exponentialRampToValueAtTime(){}});
    const n={kind,starts:[],stops:0,disconnected:false,gain:param(),frequency:param(),Q:param(),threshold:param(),ratio:param(),attack:param(),release:param(),pan:param(),delayTime:param(),
      connect(target){return target;},disconnect(){this.disconnected=true;},start(...args){this.starts.push(args);},stop(){this.stops++;}};
    h.nodes.push(n);return n;
  }

  h.ac=run(context,'getContext()');
  Object.assign(h.ac,{sampleRate:8000,destination:{},createOscillator:()=>node('click'),createGain:()=>node('gain'),
    createBufferSource:()=>node('backing'),createBiquadFilter:()=>node('eq'),createDynamicsCompressor:()=>node('compressor'),createStereoPanner:()=>node('pan'),
    createMediaStreamSource:()=>node('microphone')});
  if(!fallback)h.ac.audioWorklet={addModule:async path=>{
    assert.equal(path,'css/studio-recorder-worklet.js');
    if(workletFailure)throw Error('Worklet unavailable');
  }};
  context.window.AudioWorkletNode=class {
    constructor(ac,name) {
      assert.equal(name,'starrise-recorder');
      let Processor;
      const main=this;
      this.connected=false;this.disconnected=false;
      this.port={postMessage:message=>queueMicrotask(()=>{if(!h.ignoreStop||message.type!=='stop')this.worker.port.onmessage({data:message});})};
      class Base { constructor(){this.port={postMessage:message=>queueMicrotask(()=>main.port.onmessage?.({data:message}))};} }
      this.workerContext=vm.createContext({AudioWorkletProcessor:Base,Float32Array,currentFrame:0,registerProcessor:(_,type)=>Processor=type});
      vm.runInContext(fs.readFileSync('css/studio-recorder-worklet.js','utf8'),this.workerContext);
      this.worker=new Processor();h.worklets.push(this);
    }
    connect(){this.connected=true;}
    disconnect(){this.disconnected=true;}
  };
  context.window.MediaRecorder=class {
    static isTypeSupported(){return true;}
    constructor(){this.state='inactive';this.mimeType='audio/webm';h.encoded=this;}
    start(){this.state='recording';this.onstart?.();}
    stop(){this.state='inactive';queueMicrotask(()=>{this.ondataavailable?.({data:new Blob(['encoded audio'])});void this.onstop?.();});}
  };
  h.feed=(frame,...channels)=>{
    const processor=h.worklets.at(-1);
    processor.workerContext.currentFrame=frame;
    const output=new Float32Array(channels[0].length);output.fill(9);
    processor.worker.process([channels],[[output]]);
    assert.ok(output.every(value=>value===0),'live microphone never reaches the output');
    h.ac.currentTime=(frame+channels[0].length)/h.ac.sampleRate;
  };
  h.advance=seconds=>{
    h.ac.currentTime=seconds;
    const timer=[...h.timers].find(([,value])=>value.ms===40);
    if(timer){h.timers.delete(timer[0]);timer[1].fn();}
  };
  h.fire=ms=>{
    const timer=[...h.timers].find(([,value])=>value.ms===ms);
    assert.ok(timer,'expected timer '+ms);h.timers.delete(timer[0]);timer[1].fn();
  };
  run(context,'$("bpm").value="120"');
  return h;
}

test('recording from a song position schedules only the remaining trimmed backing audio', () => {
  const h=recordingHarness(),context=h.context;seedEditable(context);
  run(context, 'Object.assign(tracks[0],{offset:0,trimStart:.25,trimEnd:1.25}); scheduleTrack(tracks[0],getContext(),10,{},.5)');
  assert.deepEqual(h.nodes.filter(n=>n.kind==='backing')[0].starts[0],[10,.75,.5]);
  run(context,'scheduleTrack(tracks[0],getContext(),10,{},1.1)');
  assert.equal(h.nodes.filter(n=>n.kind==='backing').length,1,'completed tracks are skipped');
  run(context,'tracks[0].offset=2; scheduleTrack(tracks[0],getContext(),10,{},.5)');
  assert.deepEqual(h.nodes.filter(n=>n.kind==='backing')[1].starts[0],[11.5,.25,1]);
});

test('PCM recording excludes the full count-in, captures only microphone PCM, and positions the take', async () => {
  const h=recordingHarness(),context=h.context;
  run(context,'$("recordFrom").value="5"');
  await run(context,'beginVocal()');
  assert.equal(run(context,'recordingSession.mode'),'pcm');
  assert.equal(run(context,'recordingSession.startAt'),2.15);
  assert.equal(run(context,'$("recordVocal").disabled'),true);
  assert.equal(run(context,'$("bpm").disabled'),true);
  h.feed(0,new Float32Array(17200).fill(.9));
  h.feed(17200,new Float32Array(800).fill(.6),new Float32Array(800).fill(.2));
  await run(context,'$("stop").onclick()');
  assert.equal(run(context,'tracks.length'),1);
  assert.equal(run(context,'tracks[0].offset'),5);
  assert.equal(run(context,'tracks[0].buffer.length'),800);
  assert.equal(run(context,'tracks[0].buffer.numberOfChannels'),1);
  assert.ok(Math.abs(run(context,'tracks[0].buffer.getChannelData(0)[0]')-.4)<1e-6);
  assert.equal(run(context,'recording'),false);
  assert.equal(run(context,'$("recordVocal").disabled'),false);
  assert.equal(run(context,'$("stopVocal").disabled'),true);
  assert.ok(h.track.stops>0);
  assert.equal(h.worklets[0].disconnected,true);
});

test('count-in clicks use the audio clock and optional recording clicks never enter the track list', async () => {
  const h=recordingHarness(),context=h.context;
  run(context,'$("recordMetronome").checked=true');
  await run(context,'beginVocal()');
  h.advance(.1);h.advance(.6);h.advance(1.1);h.advance(1.6);h.advance(2.1);
  const clicks=h.nodes.filter(n=>n.kind==='click');
  assert.deepEqual(clicks.map(n=>n.starts[0][0]),[.15,.65,1.15,1.65,2.15]);
  assert.deepEqual(clicks.map(n=>n.frequency.value),[1000,750,750,750,1000]);
  assert.match(run(context,'$("recordClock").textContent'),/Count-in/);
  h.feed(17200,new Float32Array(800).fill(.25));h.advance(2.25);
  assert.match(run(context,'$("recordClock").textContent'),/Recording 0:00/);
  await run(context,'stopVocal()');
  assert.equal(run(context,'tracks.length'),1);
  assert.equal(run(context,'tracks[0].type'),'vocal');
  assert.ok(clicks.every(n=>n.stops>0));
  assert.equal(h.timers.size,0);
});

test('metronome-off records without a click at the first recorded beat and skips stale beats after a pause', async () => {
  const h=recordingHarness(),context=h.context;
  await run(context,'beginVocal()');
  h.advance(.1);h.advance(2.1);
  assert.equal(h.nodes.filter(n=>n.kind==='click').length,1);
  assert.equal(h.nodes.filter(n=>n.kind==='click')[0].starts[0][0],.15);
  h.advance(10);
  assert.equal(h.nodes.filter(n=>n.kind==='click').length,1,'missed count-in clicks are not replayed as a burst');
  await run(context,'stopVocal()');
  assert.equal(run(context,'tracks.length'),0);
});

test('stopping during count-in cancels both backing audio and microphone without an empty take', async () => {
  const h=recordingHarness(),context=h.context;seedEditable(context);
  await run(context,'beginVocal()');h.advance(.1);
  await run(context,'stopAll()');
  assert.equal(run(context,'tracks.length'),1,'existing audio remains');
  assert.equal(run(context,'recordingSession'),null);
  assert.match(run(context,'$("status").textContent'),/cancelled before the take began/);
  assert.ok(h.nodes.filter(n=>['backing','click'].includes(n.kind)).every(n=>n.stops>0));
  assert.ok(h.track.stops>0);
  assert.equal(h.timers.size,0);
});

test('cancelling a pending microphone request blocks duplicate starts and stops a late stream', async () => {
  let grant;
  const h=recordingHarness({permission:()=>new Promise(resolve=>grant=resolve)}),context=h.context;
  const pending=run(context,'beginVocal()');
  await new Promise(resolve=>setImmediate(resolve));
  await run(context,'beginVocal()');
  assert.equal(h.requests,1);
  await run(context,'stopAll()');
  grant(h.stream);await pending;
  assert.equal(run(context,'recording'),false);
  assert.equal(run(context,'tracks.length'),0);
  assert.ok(h.track.stops>0);
  assert.equal(h.worklets.length,0);
});

for (const mode of ['unsupported','load failure']) {
  test('encoded recording fallback excludes count-in when PCM is '+mode, async () => {
    const h=recordingHarness({fallback:mode==='unsupported',workletFailure:mode==='load failure'}),context=h.context;
    const decoded=new AudioBufferStub(1,20000,8000);
    decoded.channels[0].fill(.1,0,17200);decoded.channels[0].fill(.6,17200);
    h.ac.decodeAudioData=async()=>decoded;
    run(context,'$("recordFrom").value="3"');
    await run(context,'beginVocal()');
    assert.equal(run(context,'recordingSession.mode'),'encoded');
    h.advance(2.5);await run(context,'stopVocal()');
    assert.equal(run(context,'tracks[0].buffer.length'),2800);
    assert.equal(run(context,'tracks[0].offset'),3);
    assert.equal(run(context,'tracks[0].buffer.getChannelData(0)[0]'),Math.fround(.6));
    assert.equal(run(context,'recording'),false);
    assert.ok(h.track.stops>0);
  });
}

test('microphone denial and decode errors release controls while retaining existing tracks', async () => {
  const denied=recordingHarness({permission:()=>Promise.reject(Error('Permission denied'))});seedEditable(denied.context);
  await run(denied.context,'beginVocal()');
  assert.equal(run(denied.context,'recording'),false);
  assert.equal(run(denied.context,'tracks.length'),1);
  assert.equal(run(denied.context,'$("recordVocal").disabled'),false);
  const broken=recordingHarness({fallback:true});seedEditable(broken.context);
  broken.ac.decodeAudioData=async()=>{throw Error('Damaged capture');};
  await run(broken.context,'beginVocal()');broken.advance(3);await run(broken.context,'stopVocal()');
  assert.equal(run(broken.context,'tracks.length'),1);
  assert.equal(run(broken.context,'recording'),false);
  assert.equal(run(broken.context,'$("bpm").disabled'),false);
  assert.match(run(broken.context,'$("status").textContent'),/Recording decode failed/);
  assert.ok(broken.track.stops>0);
});

test('a stalled PCM stop keeps the received portion and reports a partial take', async () => {
  const h=recordingHarness(),context=h.context;h.ignoreStop=true;
  run(context,'$("countIn").value="0"');
  await run(context,'beginVocal()');
  h.feed(1200,new Float32Array(8200).fill(.4));
  await new Promise(resolve=>setImmediate(resolve));
  const finishing=run(context,'stopVocal()');h.fire(1500);await finishing;
  assert.equal(run(context,'tracks[0].buffer.length'),8192);
  assert.match(run(context,'$("status").textContent'),/partial vocal take was kept/);
  assert.equal(run(context,'recording'),false);
});

test('recording settings survive project saves and old projects receive safe defaults', async () => {
  const database=new IDBFactory(),source=page(database);seedEditable(source);
  run(source,'$("recordFrom").value="6.5"; $("countIn").value="8"; $("recordMetronome").checked=true');
  await run(source,'$("saveProject").onclick()');
  const reopened=page(database);await run(reopened,'$("loadProject").onclick()');
  assert.deepEqual(plain(run(reopened,'recordingSettings()')),{from:6.5,countIn:8,metronome:true});
  const output=await portable(source),data=JSON.parse(await output.blob.text());
  const restored=page();await importText(restored,JSON.stringify(data));
  assert.deepEqual(plain(run(restored,'recordingSettings()')),{from:6.5,countIn:8,metronome:true});
  delete data.recording;await importText(restored,JSON.stringify(data));
  assert.deepEqual(plain(run(restored,'recordingSettings()')),{from:0,countIn:4,metronome:false});
  data.recording={from:-1,countIn:4,metronome:false};data.name='Bad';
  await importText(restored,JSON.stringify(data));
  assert.equal(run(restored,'$("projectName").value'),'My StarRise Song');
  assert.match(run(restored,'$("status").textContent'),/Project action failed/);
});

test('direct capture joins complete and final partial PCM chunks in the original order', async () => {
  const h=recordingHarness(),context=h.context;
  run(context,'$("countIn").value="0"');
  await run(context,'beginVocal()');
  const input=new Float32Array(9000);input.fill(.2,0,8192);input.fill(.7,8192);
  h.feed(1200,input);await run(context,'stopVocal()');
  assert.equal(run(context,'tracks[0].buffer.length'),9000);
  assert.equal(run(context,'tracks[0].buffer.getChannelData(0)[8191]'),Math.fround(.2));
  assert.equal(run(context,'tracks[0].buffer.getChannelData(0)[8192]'),Math.fround(.7));
  assert.equal(run(context,'tracks[0].buffer.getChannelData(0)[8999]'),Math.fround(.7));
});

test('a late cancelled microphone permission cannot stop a newer recording request', async () => {
  let grant,calls=0,h;
  h=recordingHarness({permission:()=>++calls===1?new Promise(resolve=>grant=resolve):h.stream});
  const context=h.context,first=run(context,'beginVocal()');
  await new Promise(resolve=>setImmediate(resolve));await run(context,'stopVocal()');
  await run(context,'beginVocal()');
  const oldTrack={stops:0,stop(){this.stops++;}};
  grant({getTracks:()=>[oldTrack]});await first;
  assert.equal(oldTrack.stops,1);
  assert.equal(h.track.stops,0);
  assert.equal(run(context,'recording'),true);
  assert.equal(run(context,'recordingSession.mode'),'pcm');
  await run(context,'stopVocal()');
});

test('named empty tracks, exclusive arming, and rename stay in sync', () => {
  const context = page();
  run(context, `
    addEmptyTrack('Verse', 'vocal');
    addEmptyTrack('Hook', 'vocal');
    addEmptyTrack('Verse', 'vocal');
  `);
  assert.deepEqual(plain(run(context, 'tracks.map(t=>t.name)')), ['Verse', 'Hook', 'Verse 2']);
  assert.equal(run(context, 'tracks.every(t=>t.buffer===null)'), true);
  assert.equal(run(context, 'sessionDuration()'), 0);
  assert.deepEqual(plain(run(context, 'clipRange(tracks[0])')), {first:0,last:0,start:0,end:0,duration:0});
  assert.equal(run(context, 'armedTrackId'), run(context, 'tracks[2].id'));
  assert.equal(run(context, "$('recordVocal').textContent"), 'Record onto Verse 2');
  assert.equal(run(context, "$('recordTracks').querySelectorAll('.track.armed').length"), 1);
  assert.equal(run(context, "$('mixerTracks').querySelectorAll('.track.armed').length"), 1);
  assert.match(run(context, "$('recordTracks').textContent"), /Empty — this track is armed/);
  assert.match(run(context, "$('recordTracks').textContent"), /Empty — tap Arm, then Record Vocal to fill it/);
  run(context, 'armTrack(tracks[0])');
  assert.equal(run(context, 'armedTrackId'), run(context, 'tracks[0].id'));
  assert.equal(run(context, "$('recordTracks').querySelectorAll('.track.armed').length"), 1);
  run(context, 'armTrack(tracks[0])');
  assert.equal(run(context, 'armedTrackId'), null);
  assert.equal(run(context, "$('recordVocal').textContent"), 'Record Vocal');
  run(context, `
    const nameInput = $('mixerTracks').querySelector('.track-name-input');
    nameInput.value = 'Main Verse'; nameInput.onchange();
  `);
  assert.equal(run(context, 'tracks[0].name'), 'Main Verse');
  assert.equal(run(context, "$('recordTracks').querySelector('.track-name-input').value"), 'Main Verse');
  run(context, 'armTrack(tracks[1])');
  run(context, '[...$("recordTracks").querySelectorAll(".track.armed button")].find(b=>b.textContent==="Remove").onclick()');
  assert.equal(run(context, 'tracks.length'), 2);
  assert.equal(run(context, 'armedTrackId'), null);
  assert.equal(run(context, "$('recordVocal').textContent"), 'Record Vocal');
});

test('quick names and the custom name field add and arm a track in one tap', () => {
  const context = page();
  run(context, `[...$("quickNames").querySelectorAll("button")].find(b=>b.textContent==="Hook").onclick()`);
  assert.equal(run(context, 'tracks.length'), 1);
  assert.equal(run(context, 'tracks[0].name'), 'Hook');
  assert.equal(run(context, 'tracks[0].type'), 'vocal');
  assert.equal(run(context, 'armedTrackId'), run(context, 'tracks[0].id'));
  run(context, `$("newTrackName").value="My Verse"; $("addTrack").onclick();`);
  assert.equal(run(context, 'tracks.length'), 2);
  assert.equal(run(context, 'tracks[1].name'), 'My Verse');
  assert.equal(run(context, 'armedTrackId'), run(context, 'tracks[1].id'));
});

test('a real take records onto the armed empty track while other tracks play back', async () => {
  const h = recordingHarness(), context = h.context; seedEditable(context);
  run(context, `addEmptyTrack('Hook','vocal');`);
  run(context, `$("recordFrom").value="0"`);
  await run(context, 'beginVocal()');
  assert.equal(h.nodes.filter(n=>n.kind==='backing').length, 1, 'existing tracks play during the take');
  assert.equal(run(context, 'recordingSession.mode'), 'pcm');
  h.feed(0, new Float32Array(17200).fill(.9));
  h.feed(17200, new Float32Array(800).fill(.6));
  await run(context, 'stopVocal()');
  assert.equal(run(context, 'tracks.length'), 2);
  assert.equal(run(context, 'tracks[1].name'), 'Hook');
  assert.equal(run(context, 'tracks[1].buffer.length'), 800);
  assert.equal(run(context, 'tracks[1].offset'), 0);
  assert.equal(run(context, 'tracks[0].buffer.length'), 16000, 'backing track untouched');
  assert.equal(run(context, 'recording'), false);
  assert.equal(run(context, "$('recordVocal').textContent"), 'Record onto Hook');
});

test('a second take on a filled armed track becomes a new track right after it', async () => {
  const h = recordingHarness(), context = h.context;
  run(context, `addEmptyTrack('Verse','vocal');`);
  run(context, `$("recordFrom").value="0"`);
  await run(context, 'beginVocal()');
  h.feed(17200, new Float32Array(800).fill(.6));
  await run(context, 'stopVocal()');
  assert.equal(run(context, 'tracks.length'), 1);
  assert.equal(run(context, 'tracks[0].name'), 'Verse');
  assert.equal(run(context, 'tracks[0].buffer.length'), 800);
  await run(context, 'beginVocal()');
  // The clock advanced during the first take, so the second take starts later.
  const startFrame = Math.round(run(context, 'recordingSession.startAt') * 8000);
  h.feed(startFrame, new Float32Array(400).fill(.3));
  await run(context, 'stopVocal()');
  assert.equal(run(context, 'tracks.length'), 2);
  assert.equal(run(context, 'tracks[0].name'), 'Verse');
  assert.equal(run(context, 'tracks[0].buffer.length'), 800, 'first take never overwritten');
  assert.match(run(context, 'tracks[1].name'), /^Vocal Take/);
  assert.equal(run(context, 'tracks[1].buffer.length'), 400);
});

test('empty tracks add silence: no song length, no export frames, no playback source', async () => {
  const context = page(); seedEditable(context);
  applyFromView(context, 'recordTracks', {offset:2.5,trimStart:.25,trimEnd:1.25});
  run(context, `addEmptyTrack('Verse','vocal'); tracks[1].offset=99;`);
  assert.equal(run(context, 'sessionDuration()'), 3.5);
  run(context, `
    window.scheduledNames = [];
    connectTrack = (track) => ({start(){window.scheduledNames.push(track.name);}});
  `);
  context.OfflineAudioContext = class {
    constructor(channels, frames, rate) { this.destination = {}; this.frames=frames; this.rate=rate; }
    async startRendering() { return {frames:this.frames,rate:this.rate}; }
  };
  const mix = await run(context, 'renderSession()');
  assert.deepEqual(plain(run(context, 'window.scheduledNames')), ['Lead Vocal']);
  assert.equal(mix.frames, Math.ceil(6.5*44100));
  const emptyOnly = page();
  run(emptyOnly, `addEmptyTrack('Verse','vocal');`);
  await assert.rejects(run(emptyOnly, 'renderSession()'), /No audio to export/);
  await run(emptyOnly, 'playSession()');
  assert.equal(run(emptyOnly, 'playing'), false);
  assert.match(run(emptyOnly, '$("status").textContent'), /No audio on any track yet/);
});

test('renames and empty tracks survive a portable round-trip; arming does not', async () => {
  const context = page(); seed(context);
  run(context, `
    renameTrack(tracks[0], 'Hook');
    addEmptyTrack('Ad-libs', 'vocal');
    addEmptyTrack('Harmony', 'vocal');
  `);
  const output = await portable(context);
  const destination = page();
  await importText(destination, await output.blob.text());
  assert.deepEqual(plain(run(destination, 'tracks.map(t=>t.name)')), ['Hook', 'Ad-libs', 'Harmony']);
  assert.equal(run(destination, 'tracks[0].buffer.length'), 4);
  assert.equal(run(destination, 'tracks[1].buffer'), null);
  assert.equal(run(destination, 'tracks[2].buffer'), null);
  assert.equal(run(destination, 'armedTrackId'), null);
  assert.equal(run(destination, "$('recordVocal').textContent"), 'Record Vocal');
});

test('projects saved before multi-track recording load without the empty flag', async () => {
  const context = page(); seed(context);
  const output = await portable(context);
  const original = JSON.parse(await output.blob.text());
  delete original.tracks[0].empty;
  const destination = page();
  await importText(destination, JSON.stringify(original));
  assert.equal(run(destination, 'tracks[0].name'), 'Lead 🎤');
  assert.equal(run(destination, 'tracks[0].buffer.length'), 4);
});

test('STARRISE_COMPAT: missing mic API disables recording with a plain note, a real mic keeps it enabled', () => {
  // Fresh page: the vm harness has no navigator, like a TV browser with no
  // microphone API — the load-time check disables Record and explains why.
  const context = page();
  assert.equal(run(context, "$('recordVocal').disabled"), true);
  assert.equal(run(context, "$('micNote').hidden"), false);
  assert.match(run(context, "$('micNote').textContent"), /no microphone/i);
  assert.equal(run(context, 'micSupport().available'), false);
  // A device with a mic API: the note hides and the button is not forced off.
  context.navigator = {mediaDevices: {getUserMedia: async () => ({})}};
  assert.equal(run(context, 'micSupport().available'), true);
  run(context, 'updateMicAvailability()');
  assert.equal(run(context, "$('micNote').hidden"), true);
  run(context, 'recordingButtons(false); refreshRecordButton();');
  assert.equal(run(context, "$('recordVocal').disabled"), false);
});

test('STARRISE_COMPAT: mic errors map to plain messages; only a missing mic is permanent', () => {
  const context = page();
  assert.match(run(context, "micErrorMessage({name:'NotFoundError'})"), /No microphone was found/);
  assert.match(run(context, "micErrorMessage({name:'OverconstrainedError'})"), /No microphone was found/);
  assert.match(run(context, "micErrorMessage({name:'NotAllowedError'})"), /blocked/);
  assert.match(run(context, "micErrorMessage({name:'NotReadableError'})"), /busy/);
  assert.match(run(context, "micErrorMessage({name:'Error',message:'boom'})"), /boom/);
  assert.equal(run(context, "micErrorIsPermanent({name:'NotFoundError'})"), true);
  assert.equal(run(context, "micErrorIsPermanent({name:'NotAllowedError'})"), false);
  assert.equal(run(context, "micErrorIsPermanent({})"), false);
});

test('STARRISE_COMPAT: no Web Audio means a plain error, not a raw TypeError', () => {
  const context = page();
  run(context, 'delete window.AudioContext; delete window.webkitAudioContext;');
  assert.equal(run(context, 'audioSupport().available'), false);
  assert.match(run(context, 'audioSupport().reason'), /not supported/);
  assert.throws(() => run(context, 'getContext()'), /not supported/);
});

test('STARRISE_COMPAT: offline export needs OfflineAudioContext and says so when it is missing', async () => {
  const context = page();
  assert.equal(run(context, 'offlineAudioSupport().available'), false);
  assert.throws(() => run(context, 'createOfflineContext(2, 100, 44100)'), /Export is not supported/);
  context.OfflineAudioContext = class {
    constructor(channels, frames, rate) { this.numberOfChannels = channels; this.length = frames; this.sampleRate = rate; }
  };
  assert.equal(run(context, 'offlineAudioSupport().available'), true);
  const made = run(context, 'createOfflineContext(2, 100, 44100)');
  assert.equal(made.length, 100);
  assert.equal(made.sampleRate, 44100);
});

test('STARRISE_COMPAT: decoding without decodeAudioData fails with a plain message', async () => {
  const context = page();
  await assert.rejects(run(context, 'decodeAudioBytes({}, new Uint8Array(0))'), /cannot decode audio/);
});

test('STARRISE_COMPAT: D-pad focus steps wrap around the control list', () => {
  const context = page();
  assert.equal(run(context, 'focusStep(0, 5, 1)'), 1);
  assert.equal(run(context, 'focusStep(4, 5, 1)'), 0);
  assert.equal(run(context, 'focusStep(0, 5, -1)'), 4);
  assert.equal(run(context, 'focusStep(2, 5, -1)'), 1);
  assert.equal(run(context, 'focusStep(0, 0, 1)'), -1);
});

test('STARRISE_COMPAT: page carries the cross-device CSS hooks', () => {
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /@media\(min-width:1600px\)/);
  assert.match(html, /:focus-visible/);
  assert.match(html, /touch-action:manipulation/);
  assert.match(html, /font-size:16px/);
});
