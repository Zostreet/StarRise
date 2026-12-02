const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { IDBFactory } = require('fake-indexeddb');
const C = require('./css/creator-studio-core-v3.js');
const S = require('./css/studio-sounds.js');

const html = fs.readFileSync('creator-studio.html', 'utf8');
const v4Source = fs.readFileSync('css/creator-studio-v4.js', 'utf8');
const soundUISource = fs.readFileSync('css/studio-sound-ui.js', 'utf8');
const collabSource = fs.readFileSync('css/studio-collaboration.js', 'utf8');

// ---------- static helpers ----------
// Every id="..." in the restored shell.
function htmlIds(source) {
  return new Set([...source.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
}
// Literal $("id") lookups (not $$ selectors) and getElementById("id").
function literalDollarIds(source) {
  const ids = new Set();
  for (const m of source.matchAll(/(?<!\$)\$\(\s*['"]([^'"]+)['"]\s*\)/g)) ids.add(m[1]);
  for (const m of source.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) ids.add(m[1]);
  return ids;
}
// #id tokens inside $$ / querySelector(All) selector strings.
function selectorHashIds(source) {
  const ids = new Set();
  for (const m of source.matchAll(/(?:\$\$|querySelectorAll|querySelector)\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    for (const h of m[1].matchAll(/#([A-Za-z][\w-]*)/g)) ids.add(h[1]);
  }
  return ids;
}
function optionValues(source, selectId) {
  const m = source.match(new RegExp(`<select id="${selectId}"[^>]*>([\\s\\S]*?)</select>`));
  assert.ok(m, `select #${selectId} exists in the shell`);
  return [...m[1].matchAll(/<option[^>]*value="([^"]+)"/g)].map(x => x[1]);
}
function optionTexts(source, selectId) {
  const m = source.match(new RegExp(`<select id="${selectId}"[^>]*>([\\s\\S]*?)</select>`));
  assert.ok(m, `select #${selectId} exists in the shell`);
  return [...m[1].matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map(x => x[1]);
}

test('restored shell has every id the studio modules look up (the Oct 11 regression test)', () => {
  const ids = htmlIds(html);
  const missing = [];
  for (const source of [v4Source, soundUISource, collabSource]) {
    for (const id of literalDollarIds(source)) if (!ids.has(id)) missing.push(id);
    for (const id of selectorHashIds(source)) if (!ids.has(id)) missing.push(id);
  }
  const rooms = [...html.matchAll(/data-room="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(rooms, ['song', 'beat', 'audio', 'art', 'story', 'stage']);
  for (const room of rooms) if (!ids.has(`room-${room}`)) missing.push(`room-${room}`);
  assert.deepEqual(missing, [], 'every looked-up id must exist in creator-studio.html');
  // Collaboration dialog ids (the shell must carry the whole dialog, not just the button).
  // cancelCloudUpload is not in the shell: publish() creates that button at runtime.
  for (const id of ['collaborationDialog', 'collaborationStatus', 'sharedSessionList', 'sharedSessionDetail', 'createSharedSession', 'refreshSharedSessions', 'closeCollaboration', 'cloudSignedIn', 'cloudSignedOut', 'collaborationLogin', 'openCollaboration']) {
    assert.ok(ids.has(id), `collaboration id #${id} present`);
  }
});

test('drum kit, instrument and groove selects match the project model', () => {
  assert.deepEqual(optionTexts(html, 'drumKit'), [...C.KITS]);
  assert.deepEqual(optionTexts(html, 'newInstrumentSound'), [...C.INSTRUMENTS]);
  const grooves = optionValues(html, 'grooveType');
  assert.deepEqual(grooves, ['hiphop', 'rnb', 'trap', 'house', 'lofi', 'afrobeats', 'blank']);
});

test('every kit name in core-v3 KITS has twelve pads in DRUM_KITS', () => {
  for (const kit of C.KITS) {
    assert.ok(Array.isArray(S.DRUM_KITS[kit]), `DRUM_KITS has ${kit}`);
    assert.equal(S.DRUM_KITS[kit].length, 12, `${kit} has twelve pads`);
    for (const pad of S.DRUM_KITS[kit]) assert.ok(pad.type && Number.isFinite(pad.decay), `${kit} pad has a type and decay`);
  }
});

// Recording stub context: captures exactly what synthDrum schedules.
function recordingContext() {
  const events = [];
  const param = () => {
    const calls = [];
    return {
      value: 0,
      setValueAtTime(value, time) { calls.push({ kind: 'set', value, time }); },
      exponentialRampToValueAtTime(value, time) { calls.push({ kind: 'ramp', value, time }); },
      linearRampToValueAtTime(value, time) { calls.push({ kind: 'linear', value, time }); },
      calls,
    };
  };
  const node = kind => ({
    kind,
    type: '',
    frequency: param(),
    gain: param(),
    Q: param(),
    buffer: null,
    loop: false,
    connect() {},
    disconnect() {},
    start() {},
    stop() {},
  });
  return {
    events,
    sampleRate: 48000,
    currentTime: 0,
    createBuffer(channels, length) {
      return { numberOfChannels: channels, length, sampleRate: 48000, getChannelData: () => new Float32Array(length) };
    },
    createOscillator() { const n = node('oscillator'); events.push(n); return n; },
    createGain() { const n = node('gain'); events.push(n); return n; },
    createBufferSource() { const n = node('buffer'); events.push(n); return n; },
    createBiquadFilter() { const n = node('filter'); events.push(n); return n; },
    createStereoPanner() { const n = node('pan'); n.pan = { value: 0 }; events.push(n); return n; },
  };
}

test('each kit renders its own kick through synthDrum instead of silently falling back to Classic', () => {
  const kicks = {};
  for (const kit of C.KITS) {
    const context = recordingContext();
    const destination = {};
    const voices = new Set();
    const end = S.synthDrum(context, kit, 0, 0, destination, 1, voices);
    assert.ok(end > 0, `${kit} kick schedules an end time`);
    assert.ok(voices.size > 0, `${kit} kick creates a voice`);
    const osc = context.events.find(n => n.kind === 'oscillator' && n.type !== 'square');
    assert.ok(osc, `${kit} kick uses an oscillator`);
    const pad = S.DRUM_KITS[kit][0];
    assert.equal(osc.type, pad.osc, `${kit} kick oscillator type matches its own pad`);
    assert.equal(osc.frequency.calls[0].value, pad.freq, `${kit} kick start frequency matches its own pad`);
    const tail = context.events.filter(n => n.kind === 'gain').flatMap(n => n.gain.calls).filter(c => c.kind === 'ramp' && c.value === 0.0001);
    assert.ok(tail.length, `${kit} kick has a decay ramp to silence`);
    assert.equal(Math.max(...tail.map(c => c.time)), pad.decay, `${kit} kick decay matches its own pad`);
    const click = context.events.filter(n => n.kind === 'oscillator' && n.type === 'square');
    assert.equal(click.length > 0, !!pad.click, `${kit} kick click matches its own pad`);
    kicks[kit] = { type: pad.osc, freq: pad.freq, decay: pad.decay, click: !!pad.click };
  }
  // The kits are audibly distinct, not seven copies of one voice.
  assert.ok(new Set(Object.values(kicks).map(k => k.decay)).size >= 4, 'kick decays differ across kits');
  assert.ok(new Set(Object.values(kicks).map(k => k.type)).size >= 2, 'kick oscillator types differ across kits');
  assert.notDeepEqual(kicks['808'], kicks.Classic, '808 kick differs from Classic');
  assert.notDeepEqual(kicks['Soft acoustic'], kicks.Classic, 'Soft acoustic kick differs from Classic');
});

test('synthDrum voices all twelve pads of every kit without throwing', () => {
  for (const kit of C.KITS) {
    for (let index = 0; index < 12; index++) {
      const context = recordingContext();
      const voices = new Set();
      S.synthDrum(context, kit, index, 0, {}, 1, voices);
      assert.ok(voices.size > 0, `${kit} pad ${index} creates a voice`);
    }
  }
});

test('v4 delegates drum voices to studio-sounds instead of its old inline synth', () => {
  assert.match(v4Source, /S\.synthDrum\(context,kit,pad,when/);
  assert.match(v4Source, /DRUM_PAD_MAP=\[0,1,4,2,3,8\]/);
  assert.doesNotMatch(v4Source, /kit==="808"&&instrument===0/);
  assert.doesNotMatch(v4Source, /kit==="Soft acoustic"\?\.65/);
});

test('art room merge: size presets, circle and move tools, text placement', () => {
  assert.deepEqual(optionValues(html, 'artSizePreset'), ['1200x1200', '1080x1080', '1080x1920', '1920x1080', '1600x1600']);
  const tools = optionValues(html, 'artTool');
  for (const tool of ['brush', 'eraser', 'line', 'rectangle', 'circle', 'move']) {
    assert.ok(tools.includes(tool), `art tool ${tool} offered`);
  }
  assert.ok(html.includes('id="artTextX"'), 'text across select present');
  assert.ok(html.includes('id="artTextY"'), 'text down select present');
  assert.match(html, /export its PNG first/, 'old cover-tool save warning present');
  assert.match(v4Source, /ART_SIZES=\{"1200x1200":\[1200,1200\]/);
  assert.match(v4Source, /function applyArtSize\(\)/);
  assert.match(v4Source, /\$\("artSizePreset"\)\.addEventListener\("change"/);
  assert.match(v4Source, /drawing\.snapshot/);
  assert.match(v4Source, /current\.tool==="circle"/);
  assert.match(v4Source, /\$\("artTextX"\)\.value/);
});

test('art size persists in the project model and invalid sizes fall back to square', () => {
  const p = C.createProject('art-size-1');
  assert.equal(p.art.size, '1200x1200');
  p.art.size = '1080x1920';
  assert.equal(C.normalizeProject(p).art.size, '1080x1920');
  p.art.size = '999x999';
  assert.equal(C.normalizeProject(p).art.size, '1200x1200');
  const old = C.createProject('art-size-2');
  delete old.art.size;
  assert.equal(C.normalizeProject(old).art.size, '1200x1200');
});

// ---------- boot test: real modules in a stubbed browser ----------
function canvas2dStub() {
  return {
    fillRect() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    drawImage() {}, fillText() {}, strokeRect() {}, rect() {}, ellipse() {}, arc() {}, closePath() {},
    save() {}, restore() {}, setLineDash() {}, clip() {},
    getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
    putImageData() {},
  };
}

async function boot() {
  const { window: domWindow, document } = parseHTML(html);
  // linkedom exposes select.value as a getter only, so the studio's
  // .value assignments throw — including on selects the studio creates at
  // render time (v4 selectField, sound-ui select()). Patch the prototype
  // once so every select, static or dynamic, gets a working setter
  // (same workaround studio-projects.test.cjs uses for #countIn).
  Object.defineProperty(domWindow.HTMLSelectElement.prototype, 'value', {
    configurable: true,
    get() {
      const selected = [...this.options].find(o => o.selected);
      const current = selected || this.options[0];
      return current ? (current.getAttribute('value') ?? current.textContent) : '';
    },
    set(next) {
      // Never assign selected=false: in linkedom that clears the whole
      // selection. Setting the match true deselects the rest on its own.
      const target = String(next);
      const match = [...this.options].find(o => (o.getAttribute('value') ?? o.textContent) === target);
      if (match) match.selected = true;
    },
  });
  domWindow.HTMLCanvasElement.prototype.getContext = () => canvas2dStub();
  domWindow.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  domWindow.HTMLCanvasElement.prototype.toBlob = function (callback) {
    callback(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
  };
  const storage = new Map();
  const context = vm.createContext({
    document,
    indexedDB: new IDBFactory(),
    console,
    Blob, URL, URLSearchParams, TextEncoder, TextDecoder, btoa, atob,
    structuredClone, performance,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    navigator: {},
    location: { search: '', href: 'http://localhost/creator-studio.html' },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    crypto: globalThis.crypto,
    Image: class {
      constructor() { this.width = 0; this.height = 0; }
      set src(value) { this._src = value; setTimeout(() => this.onload && this.onload(), 0); }
      get src() { return this._src; }
    },
  });
  // In the browser window === globalThis, so the UMD modules land on the
  // same object the page code reads window.* from.
  context.window = context;
  context.window.addEventListener = () => {};
  context.window.removeEventListener = () => {};
  for (const file of ['css/creator-studio-core-v3.js', 'css/studio-audio.js', 'css/studio-sounds.js', 'css/studio-sound-ui.js', 'css/studio-package.js', 'css/creator-studio-v4.js', 'css/studio-collaboration.js']) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  await context.window.StarRiseStudioBridge.ready;
  return { context, document, domWindow };
}
const run = (context, code) => vm.runInContext(code, context);
async function backupProject(context) {
  const blob = await run(context, 'window.StarRiseStudioBridge.backupBlob()');
  return JSON.parse(await blob.text()).project;
}
function selectOption(document, domWindow, selectId, value) {
  const select = document.getElementById(selectId);
  // Drum kit and instrument options carry no value attribute; their value is their text.
  const option = [...select.options].find(o => (o.getAttribute('value') ?? o.textContent) === value);
  assert.ok(option, `option ${value} exists in #${selectId}`);
  select.value = value;
  assert.equal(select.value, value, `#${selectId} now shows ${value}`);
  select.dispatchEvent(new domWindow.Event('change', { bubbles: true }));
}

test('boot: all six rooms load, song is first, nav switches rooms', async () => {
  const { context, document, domWindow } = await boot();
  const $ = id => document.getElementById(id);
  const nav = room => document.querySelector(`[data-room="${room}"]`);
  assert.equal($('room-song').hidden, false);
  for (const room of ['beat', 'audio', 'art', 'story', 'stage']) assert.equal($(`room-${room}`).hidden, true);
  nav('beat').dispatchEvent(new domWindow.Event('click', { bubbles: true }));
  assert.equal($('room-beat').hidden, false);
  assert.equal($('room-song').hidden, true);
  assert.equal(nav('beat').getAttribute('aria-selected'), 'true');
  nav('art').dispatchEvent(new domWindow.Event('click', { bubbles: true }));
  assert.equal($('room-art').hidden, false);
  assert.equal($('room-beat').hidden, true);
  // The story room renders its scenes at boot (v4 selectField builds a
  // shot select per scene); a failed render would leave it empty.
  nav('story').dispatchEvent(new domWindow.Event('click', { bubbles: true }));
  assert.equal($('room-story').hidden, false);
  assert.ok($('storyScenes').children.length >= 1, 'story scenes rendered');
  assert.equal(run(context, 'window.StarRiseStudioBridge.projectInfo().id').length > 0, true);
});

test('boot: changing the drum kit persists to the project backup', async () => {
  const { context, document, domWindow } = await boot();
  selectOption(document, domWindow, 'drumKit', 'Trap 808');
  const project = await backupProject(context);
  assert.equal(project.beat.kit, 'Trap 808');
  selectOption(document, domWindow, 'drumKit', 'Afrobeats');
  assert.equal((await backupProject(context)).beat.kit, 'Afrobeats');
});

test('boot: changing the artwork size resizes the canvas and persists', async () => {
  const { context, document, domWindow } = await boot();
  const $ = id => document.getElementById(id);
  assert.equal($('artCanvas').width, 1200);
  assert.equal($('artCanvas').height, 1200);
  selectOption(document, domWindow, 'artSizePreset', '1080x1920');
  assert.equal($('artCanvas').width, 1080);
  assert.equal($('artCanvas').height, 1920);
  const project = await backupProject(context);
  assert.equal(project.art.size, '1080x1920');
  assert.match($('studioStatus').textContent, /1080 × 1920/);
  selectOption(document, domWindow, 'artSizePreset', '1920x1080');
  assert.equal((await backupProject(context)).art.size, '1920x1080');
});

test('boot: collaboration dialog opens without crashing the bridge when not signed in', async () => {
  const { context, document, domWindow } = await boot();
  const $ = id => document.getElementById(id);
  assert.ok($('collaborationDialog'), 'dialog exists');
  assert.ok($('openCollaboration'), 'open button exists');
  $('openCollaboration').dispatchEvent(new domWindow.Event('click', { bubbles: true }));
  // The open chain is async (ready, pause, save); wait for its note instead
  // of a fixed delay so a busy machine cannot read a stale status.
  const deadline = Date.now() + 2000;
  while (!/showModal/i.test($('studioStatus').textContent) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  // The dialog cannot showModal in this stubbed browser; the failure is
  // caught and noted instead of breaking the studio.
  assert.match($('studioStatus').textContent, /showModal/);
  assert.equal(run(context, 'window.StarRiseStudioBridge.projectInfo().id').length > 0, true);
});
