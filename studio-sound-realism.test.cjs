const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { IDBFactory } = require('fake-indexeddb');
const C = require('./css/creator-studio-core-v3.js');
const S = require('./css/studio-sounds.js');
const A = require('./css/studio-audio.js');

// ---------- recording mock AudioContext ----------
// Captures every node created, every automation call, and every connection,
// so the tests can pin what the sound engine schedules without hearing it.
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

function recordingContext(withWaveShaper = true, withConvolver = true) {
  const events = [];
  const param = () => {
    const calls = [];
    return {
      value: 0,
      setValueAtTime(value, time) { calls.push({ kind: 'set', value, time }); },
      exponentialRampToValueAtTime(value, time) { calls.push({ kind: 'ramp', value, time }); },
      linearRampToValueAtTime(value, time) { calls.push({ kind: 'linear', value, time }); },
      cancelScheduledValues() {},
      setTargetAtTime(value) { this.value = value; },
      calls,
    };
  };
  const node = kind => {
    const n = {
      kind, type: '', buffer: null, loop: false, oversample: undefined, fftSize: 0,
      frequency: param(), gain: param(), Q: param(), detune: param(),
      threshold: param(), ratio: param(), attack: param(), release: param(), knee: param(),
      delayTime: param(), pan: param(), curve: null,
      connections: [],
      connect(target) { this.connections.push(target); },
      disconnect() {},
      start() {}, stop() {},
    };
    events.push(n);
    return n;
  };
  const context = {
    events,
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    createBuffer: (channels, length, rate) => new AudioBufferStub(channels, length, rate),
    createOscillator: () => node('oscillator'),
    createGain: () => node('gain'),
    createBufferSource: () => node('buffer'),
    createBiquadFilter: () => node('filter'),
    createStereoPanner: () => node('pan'),
    createDynamicsCompressor: () => node('compressor'),
    createDelay: () => node('delay'),
    createAnalyser: () => node('analyser'),
    createChannelSplitter: () => node('splitter'),
    createChannelMerger: () => node('merger'),
  };
  if (withWaveShaper) context.createWaveShaper = () => node('shaper');
  if (withConvolver) context.createConvolver = () => node('convolver');
  return context;
}

// ---------- Studio Pro page engine (first script block, vm) ----------
const html = fs.readFileSync('studio.html', 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];

function page() {
  const { window, document } = parseHTML(html);
  const storage = new Map();
  window.HTMLCanvasElement.prototype.getContext = () => ({
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  });
  window.indexedDB = new IDBFactory();
  window.confirm = () => true;
  Object.defineProperty(document.getElementById('countIn'), 'value', {
    value: '4', writable: true, configurable: true,
  });
  window.AudioContext = class {
    constructor() { this.state = 'running'; this.currentTime = 0; }
    createBuffer(channels, length, rate) { return new AudioBufferStub(channels, length, rate); }
    async resume() {}
  };
  const context = vm.createContext({
    window, document, indexedDB: window.indexedDB, console, Blob, URL, Float32Array,
    Uint8Array, ArrayBuffer, DataView, btoa, atob, setTimeout, clearTimeout,
    queueMicrotask,
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  });
  vm.runInContext(script, context);
  return context;
}
const run = (context, code) => vm.runInContext(code, context);

// Run `code` against the page's __testAc recording context and return only
// the nodes that call created.
function synthEvents(context, code) {
  run(context, `var __mark = __testAc.events.length;\n${code}\n__slice = __testAc.events.slice(__mark);`);
  return run(context, '__slice');
}

function rms(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

// ---------- room impulse ----------

test('page room impulse is stereo, decays like a real room, and is deterministic', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const a = run(context, 'makeImpulse(__testAc, 1.5)');
  assert.equal(a.numberOfChannels, 2);
  assert.equal(a.length, 72000);
  const left = a.getChannelData(0), right = a.getChannelData(1);
  assert.notDeepEqual([...left], [...right]);
  assert.ok(rms(left.slice(0, 7200)) > rms(left.slice(64800)) * 20, 'late tail is far quieter than the early room');
  assert.ok(Math.abs(left[71999]) < 1e-6, 'impulse ends at silence');
  const b = run(context, 'makeImpulse(__testAc, 1.5)');
  assert.deepEqual([...left], [...b.getChannelData(0)]);
});

// ---------- instrument voices ----------

test('Electric Piano sounds like a Rhodes: tremolo, hammer thunk, fast-dying tine partials', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const events = synthEvents(context, 'synthNote(__testAc, "Electric Piano", 60, 0, .6, 1, {});');
  const lfo = events.find(n => n.kind === 'oscillator' && Math.abs(n.frequency.value - 4.5) < 1e-9);
  assert.ok(lfo, 'Rhodes tremolo LFO at 4.5 Hz exists');
  const thunk = events.find(n => n.kind === 'buffer');
  assert.ok(thunk, 'hammer thunk noise burst exists');
  const oscs = events.filter(n => n.kind === 'oscillator' && n.frequency.value > 100);
  assert.ok(oscs.length >= 3, 'fundamental plus tine partials');
  const gains = events.filter(n => n.kind === 'gain' && n.gain.calls.some(c => c.kind === 'ramp' && c.value === 0.0001));
  const endTimes = gains.map(g => g.gain.calls.find(c => c.kind === 'ramp' && c.value === 0.0001).time);
  assert.ok(Math.max(...endTimes) > Math.min(...endTimes), 'high partials die before the fundamental');
});

test('velocity makes keys brighter: soft hits are darker, hard hits open the filter', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const soft = synthEvents(context, 'synthNote(__testAc, "Electric Piano", 60, 0, .6, .3, {});');
  const hard = synthEvents(context, 'synthNote(__testAc, "Electric Piano", 60, 0, .6, 1, {});');
  const cutoff = evts => evts.find(n => n.kind === 'filter').frequency.calls[0].value;
  assert.ok(cutoff(soft) < cutoff(hard), `soft ${cutoff(soft)} < hard ${cutoff(hard)}`);
});

test('808 Bass glides and barks harder the harder you hit it', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const soft = synthEvents(context, 'synthNote(__testAc, "808 Bass", 36, 0, .6, .2, {});');
  const hard = synthEvents(context, 'synthNote(__testAc, "808 Bass", 36, 0, .6, 1, {});');
  const glide = evts => evts.find(n => n.kind === 'oscillator' && n.frequency.calls.length >= 2);
  assert.ok(glide(hard).frequency.calls[0].value > glide(hard).frequency.calls[1].value, 'glide drops in pitch');
  const barkAmount = evts => {
    const third = evts.find(n => n.kind === 'oscillator' && n.frequency.calls[1] && Math.abs(n.frequency.calls[1].value - 65.41 * 3) < 2);
    if (!third) return 0;
    const idx = evts.indexOf(third);
    const g = evts.slice(idx).find(n => n.kind === 'gain');
    return g.gain.calls.find(c => c.kind === 'set').value;
  };
  assert.ok(barkAmount(hard) > barkAmount(soft) * 5, '3rd harmonic bark grows with velocity');
});

test('Brass Lead breathes and warms into vibrato', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const events = synthEvents(context, 'synthNote(__testAc, "Brass Lead", 72, 0, .6, 1, {});');
  const breath = events.filter(n => n.kind === 'filter' && n.frequency.value === 2800);
  assert.ok(breath.length, 'breath noise band at 2.8 kHz');
  const lfo = events.find(n => n.kind === 'oscillator' && Math.abs(n.frequency.value - 5.2) < 1e-9);
  assert.ok(lfo, 'vibrato LFO at 5.2 Hz exists');
  const lfoGain = events[events.indexOf(lfo) + 1];
  assert.ok(lfoGain.gain.calls.some(c => c.kind === 'linear' && c.value === 7), 'vibrato fades in to 7 cents');
});

// ---------- layered drums ----------

test('kick is layered: body first, sub tail, click only when the pad has one', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const classic = synthEvents(context, 'synthDrum(__testAc, 0, 0, {}, 1, "Classic");');
  const body = classic.find(n => n.kind === 'oscillator' && n.type !== 'square');
  assert.equal(body.type, 'sine');
  assert.equal(body.frequency.calls[0].value, 145);
  const sub = classic.filter(n => n.kind === 'oscillator' && n.type === 'sine');
  assert.ok(sub.length >= 2, 'sub tail oscillator under the body');
  assert.equal(sub[1].frequency.value, 45);
  const tail = classic.filter(n => n.kind === 'gain').flatMap(n => n.gain.calls).filter(c => c.kind === 'ramp' && c.value === 0.0001);
  assert.equal(Math.max(...tail.map(c => c.time)), 0.3, 'no layer rings past the pad decay');
  assert.ok(classic.some(n => n.kind === 'oscillator' && n.type === 'square'), 'Classic kick has its click');
  const lofi = synthEvents(context, 'synthDrum(__testAc, 0, 0, {}, 1, "Lo-Fi Dust");');
  assert.ok(!lofi.some(n => n.kind === 'oscillator' && n.type === 'square'), 'Lo-Fi kick has no click');
});

test('snare cracks, hats ring metallic, claps strike three times', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const snare = synthEvents(context, 'synthDrum(__testAc, 1, 0, {}, 1, "Classic");');
  assert.ok(snare.filter(n => n.kind === 'buffer').length >= 3, 'snare crack bursts plus noise tail');
  assert.ok(snare.some(n => n.kind === 'filter' && n.frequency.value === 2200), 'crack band at 2.2 kHz');
  const hat = synthEvents(context, 'synthDrum(__testAc, 2, 0, {}, 1, "Classic");');
  assert.ok(hat.some(n => n.kind === 'filter' && n.frequency.value === 7800), 'hat metallic band 7.8 kHz');
  assert.ok(hat.some(n => n.kind === 'filter' && n.frequency.value === 12300), 'hat metallic band 12.3 kHz');
  const clap = synthEvents(context, 'synthDrum(__testAc, 4, 0, {}, 1, "Classic");');
  assert.ok(clap.filter(n => n.kind === 'buffer').length >= 4, 'clap triple burst plus tail');
});

test('humanization is tiny, deterministic, and varies by step', () => {
  const context = page();
  const a = run(context, 'humanize(3, 0)');
  const b = run(context, 'humanize(3, 0)');
  const c = run(context, 'humanize(3, 1)');
  const d = run(context, 'humanize(7, 0)');
  assert.deepEqual(a, b);
  assert.ok(Math.abs(a.time) <= 0.003 && Math.abs(a.velocity - 1) <= 0.05, 'jitter stays subtle');
  assert.ok(a.time !== c.time || a.velocity !== c.velocity, 'bar changes the feel');
  assert.ok(a.time !== d.time || a.velocity !== d.velocity, 'step changes the feel');
});

// ---------- master bus warmth and beat room ----------

test('master bus warms the mix when a WaveShaper exists and stays clean without one', () => {
  const context = page();
  const full = recordingContext(true, true);
  context.__ac = full;
  const created = run(context, 'getMasterBus(__ac)');
  assert.ok(created, 'bus builds with a full context');
  const shaper = full.events.find(n => n.kind === 'shaper');
  assert.ok(shaper, 'tape warmth shaper sits on the bus');
  assert.ok(shaper.curve && shaper.curve.length === 1024, 'warmth curve is a 1024-point tanh');
  const input = full.events.find(n => n.kind === 'gain');
  // Phase 2: the master rack insert sits between input and warmth, so the
  // path is input -> rackIn -> rackOut -> shaper (empty rack = straight through).
  const rackIn = input.connections[0];
  assert.ok(rackIn && rackIn.kind === 'gain', 'input feeds the master rack insert');
  const rackOut = rackIn.connections[0];
  assert.ok(rackOut && rackOut.connections.includes(shaper), 'rack output feeds the warmth stage');
  const bare = recordingContext(false, true);
  context.__ac = bare;
  const bus2 = run(context, 'getMasterBus(__ac)');
  assert.ok(bus2, 'bus still builds when the WaveShaper is missing');
  assert.ok(!bare.events.some(n => n.kind === 'shaper'), 'no shaper without the factory');
});

test('beat bus gives drums and keys a shared convolution room', () => {
  const context = page();
  const ac = recordingContext(true, true);
  context.__ac = ac;
  run(context, 'beatDestination(__ac)');
  const convolver = ac.events.find(n => n.kind === 'convolver');
  assert.ok(convolver, 'room convolver exists on the beat bus');
  assert.ok(convolver.buffer && convolver.buffer.numberOfChannels === 2, 'room impulse is stereo');
  const tap = run(context, 'beatRoomTap(__ac, .5)');
  assert.ok(tap, 'per-hit room tap is created');
  assert.ok(tap.connections.includes(convolver), 'tap feeds the room');
  const dry = recordingContext(true, false);
  context.__ac = dry;
  const fallback = run(context, 'beatDestination(__ac)');
  assert.ok(fallback, 'beat bus falls back to the master destination without a convolver');
  assert.ok(!dry.events.some(n => n.kind === 'convolver'), 'no room without the factory');
});

// ---------- Creator Studio modules ----------

test('module synth mirrors the page: Rhodes tremolo and thunk, 808 glide and bark', () => {
  const context = recordingContext();
  const dest = {};
  S.synth(context, dest, 'Electric Piano', 60, 0, .6, 1, new Set());
  assert.ok(context.events.some(n => n.kind === 'oscillator' && Math.abs(n.frequency.value - 4.5) < 1e-9), 'module Rhodes tremolo');
  assert.ok(context.events.some(n => n.kind === 'buffer'), 'module hammer thunk');
  const context2 = recordingContext();
  S.synth(context2, dest, '808 Bass', 36, 0, .6, 1, new Set());
  const glide = context2.events.find(n => n.kind === 'oscillator' && n.frequency.calls.length >= 2);
  assert.ok(glide && glide.frequency.calls[0].value > glide.frequency.calls[1].value, 'module 808 glide drops in pitch');
  assert.ok(context2.events.some(n => n.kind === 'shaper'), 'module 808 drive shaper exists');
});

test('module synthDrum layers kicks the same way and keeps every kit distinct', () => {
  for (const kit of C.KITS) {
    const context = recordingContext();
    const voices = new Set();
    const end = S.synthDrum(context, kit, 0, 0, {}, 1, voices);
    assert.ok(end > 0 && voices.size > 0, `${kit} kick schedules voices`);
    const body = context.events.find(n => n.kind === 'oscillator' && n.type !== 'square');
    const pad = S.DRUM_KITS[kit][0];
    assert.equal(body.type, pad.osc);
    assert.equal(body.frequency.calls[0].value, pad.freq);
    const tail = context.events.filter(n => n.kind === 'gain').flatMap(n => n.gain.calls).filter(c => c.kind === 'ramp' && c.value === 0.0001);
    assert.equal(Math.max(...tail.map(c => c.time)), pad.decay, `${kit} kick decay is exact`);
    const click = context.events.filter(n => n.kind === 'oscillator' && n.type === 'square');
    assert.equal(click.length > 0, !!pad.click, `${kit} kick click matches its pad`);
  }
});

test('module room impulse decays like a real room and stays deterministic', () => {
  const a = A.impulseChannels(8000, 0.2), b = A.impulseChannels(8000, 0.2);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a[0], a[1]);
  assert.equal(a[0].length, 1600);
  assert.ok(Math.abs(a[0].at(-1)) < 1e-8);
  assert.ok(rms(a[0].slice(0, 533)) > rms(a[0].slice(1067)) * 50, 'tail is far quieter than the early room');
});

test('kit room character: Trap stays dry, Lo-Fi lives in a room', () => {
  const context = page();
  const styles = run(context, 'DRUM_KIT_STYLE');
  assert.ok(styles['Trap 808'].room < styles['Lo-Fi Dust'].room, 'Trap is drier than Lo-Fi');
  assert.ok(styles['Trap 808'].sub > styles['Lo-Fi Dust'].sub, 'Trap sub hits harder than Lo-Fi');
  const v4 = fs.readFileSync('css/creator-studio-v4.js', 'utf8');
  assert.match(v4, /outputBus\(context,level,fx=\{\.\.\.C\.fxDefaults\(\),enabled:true,reverb:14,decay:1\.8\}\)/, 'beat bus defaults to a gentle room');
});

test('every instrument preset voices without throwing in both engines', () => {
  const context = page();
  const ac = recordingContext();
  context.__testAc = ac;
  const presets = Array.from(run(context, 'Object.keys(INSTRUMENT_PRESETS)'));
  assert.deepEqual(presets, ['Piano keys', 'Electric keys', 'Organ', 'Pluck', 'Sub bass', 'Strings', 'Warm pad', 'Lead', 'Electric Piano', '808 Bass', 'Brass Lead']);
  for (const preset of presets) {
    run(context, `synthNote(__testAc, ${JSON.stringify(preset)}, 60, 0, .5, .8, {});`);
    const ctx = recordingContext();
    S.synth(ctx, {}, preset, 60, 0, .5, .8, new Set());
  }
});
