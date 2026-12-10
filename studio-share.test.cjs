const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');
const S=require('./css/studio-share.js');

// ---------- release metadata ----------
test('normalizeReleaseMeta requires title and artist, defaults label/genre',()=>{
  const bad=S.normalizeReleaseMeta({});
  assert.ok(bad.errors.some(e=>/title/i.test(e)));
  assert.ok(bad.errors.some(e=>/artist/i.test(e)));
  const good=S.normalizeReleaseMeta({title:'  My   Song ',artist:'Streetsoul 704',explicit:true});
  assert.equal(good.meta.title,'My Song');
  assert.equal(good.meta.genre,'Hip-Hop/Rap');
  assert.equal(good.meta.label,'Fam Entertainment LLC');
  assert.equal(good.meta.explicit,true);
  assert.deepEqual(good.errors,[]);
  assert.ok(good.warnings.some(w=>/release date/i.test(w)));
});

test('ISRC validation and formatting',()=>{
  assert.equal(S.isValidISRC('US-XXX-26-00001'),true);
  assert.equal(S.isValidISRC('usxxx2600001'),true);
  assert.equal(S.isValidISRC('US-XXX-26-001'),false);
  assert.equal(S.isValidISRC(''),false);
  assert.equal(S.formatISRC('usxxx2600001'),'US-XXX-26-00001');
  const bad=S.normalizeReleaseMeta({title:'T',artist:'A',isrc:'nope'});
  assert.ok(bad.errors.some(e=>/ISRC/.test(e)));
  const ok=S.normalizeReleaseMeta({title:'T',artist:'A',isrc:'US-XXX-26-00001'});
  assert.deepEqual(ok.errors,[]);
});

test('validateCover enforces square distributor-ready art',()=>{
  assert.equal(S.validateCover(null).ok,false);
  assert.equal(S.validateCover({width:3000,height:3000,type:'image/jpeg',size:2e6}).ok,true);
  const small=S.validateCover({width:800,height:800,type:'image/png',size:1e5});
  assert.equal(small.ok,false);
  assert.ok(small.errors.some(e=>/too small/i.test(e)));
  const rect=S.validateCover({width:3000,height:2000,type:'image/jpeg',size:1e6});
  assert.equal(rect.ok,false);
  assert.ok(rect.errors.some(e=>/square/i.test(e)));
  const gif=S.validateCover({width:3000,height:3000,type:'image/gif',size:1e6});
  assert.equal(gif.ok,false);
  const mid=S.validateCover({width:2000,height:2000,type:'image/png',size:1e6});
  assert.equal(mid.ok,true);
  assert.ok(mid.warnings.length>0);
});

test('distributors are honest: https links, no fake APIs, real checklists',()=>{
  assert.ok(S.DISTRIBUTORS.length>=4);
  const ids=S.DISTRIBUTORS.map(d=>d.id);
  for(const id of ['distrokid','tunecore','cdbaby','symphonic'])assert.ok(ids.includes(id),id);
  for(const d of S.DISTRIBUTORS){
    assert.match(d.url,/^https:\/\//);
    assert.match(d.signupUrl,/^https:\/\//);
    assert.equal(d.apiAvailable,false);
    assert.ok(d.checklist.length>=4);
  }
  const sym=S.DISTRIBUTORS.find(d=>d.id==='symphonic');
  assert.equal(sym.signupUrl,'https://symphonic.com/join');
});

test('release manifest and readme carry metadata and honest notes',()=>{
  const{meta}=S.normalizeReleaseMeta({title:'Home',artist:'Streetsoul 704',isrc:'US-XXX-26-00001',releaseDate:'2027-01-15',lyrics:'la la'});
  const m=S.buildReleaseManifest(meta,['home.wav','cover.jpg','metadata.json','README.txt']);
  assert.equal(m.format,'starrise-release-package');
  assert.equal(m.isrc,'US-XXX-26-00001');
  assert.match(m.notes,/no public upload API|does not submit/i);
  const readme=S.releaseReadme(meta,S.DISTRIBUTORS[0]);
  assert.match(readme,/DistroKid/);
  assert.match(readme,/starrisebyfament\.com/);
  assert.match(readme,/1\. /);
});

// ---------- ZIP ----------
test('crc32 matches known vector',()=>{
  assert.equal(S.crc32(new TextEncoder().encode('123456789')),0xCBF43926);
});

test('createZip/readZip roundtrip preserves files incl. binary and folders',()=>{
  const bin=new Uint8Array([0,1,2,250,251,252,0,99]);
  const zip=S.createZip([
    {name:'song.wav',data:bin},
    {name:'stems/track-1.wav',data:new TextEncoder().encode('stem-bytes')},
    {name:'metadata.json',data:new TextEncoder().encode('{"a":1}')},
    {name:'../evil.txt',data:new TextEncoder().encode('x')}
  ]);
  assert.equal(zip[0],0x50);assert.equal(zip[1],0x4b);
  const entries=S.readZip(zip);
  assert.equal(entries.length,4);
  assert.deepEqual([...entries[0].data],[...bin]);
  assert.equal(entries[1].name,'stems/track-1.wav');
  assert.equal(new TextDecoder().decode(entries[2].data),'{"a":1}');
  assert.equal(entries[3].name,'evil.txt'); // traversal stripped
  for(const e of entries)assert.equal(S.verifyZipEntry(e),true);
  const tampered={...entries[0],data:new Uint8Array([9,9,9])};
  assert.equal(S.verifyZipEntry(tampered),false);
});

test('readZip rejects non-zip input',()=>{
  assert.throws(()=>S.readZip(new TextEncoder().encode('not a zip at all')),/ZIP/);
});

// ---------- social ----------
test('clipPlan caps to platform limits and song length',()=>{
  const ig=S.clipPlan('instagram',0,300);
  assert.equal(ig.seconds,90);assert.equal(ig.trimmed,true);
  assert.equal(ig.width,1080);assert.equal(ig.height,1920);
  const short=S.clipPlan('tiktok',30,12);
  assert.equal(short.seconds,12);
  const full=S.clipPlan('youtube',0,45);
  assert.equal(full.seconds,45);assert.equal(full.trimmed,false);
  const unknown=S.clipPlan('nope',15,60);
  assert.equal(unknown.platform,'instagram');
});

test('buildCaption includes site, trims to platform limits',()=>{
  const meta={title:'Home for the Holidays',artist:'Streetsoul 704',featuring:'El Burna'};
  const ig=S.buildCaption(meta,'instagram',{hook:'Charlotte, this one is for us.'});
  assert.match(ig,/starrisebyfament\.com/);
  assert.match(ig,/Streetsoul 704/);
  assert.match(ig,/feat\. El Burna/);
  const th=S.buildCaption({title:'X'.repeat(200),artist:'Y'.repeat(200)},'threads',{hook:'Z'.repeat(300)});
  assert.ok(th.length<=500);
  assert.match(th,/starrisebyfament\.com/);
});

// ---------- collaboration ----------
function fakeSettings(){
  return{format:'starrise-studio-pro',version:2,name:'Test Song',bpm:96,
    instrument:{preset:'Piano keys',octave:4,steps:[{note:60},null]},
    pads:[{name:'Kick',pattern:[1,0],audio:{encoding:'float32le-base64',channels:['AAAA']}}],
    tracks:[{name:'Vocal',type:'vocal',empty:false,volume:.8,audio:{encoding:'float32le-base64',channels:['AAAA']}}]};
}
test('slimProjectForShare strips audio and marks tracks empty',()=>{
  const slim=S.slimProjectForShare(fakeSettings());
  assert.equal(slim.audioIncluded,false);
  assert.equal(slim.tracks[0].audio,null);
  assert.equal(slim.tracks[0].empty,true);
  assert.equal(slim.pads[0].audio,null);
  assert.equal(slim.bpm,96);
  assert.throws(()=>S.slimProjectForShare(null),/Nothing to share/);
});

test('share link codec roundtrips and guards size',()=>{
  const link=S.shareLinkFor('https://starrisebyfament.com/studio.html#old',fakeSettings());
  assert.match(link.url,/^https:\/\/starrisebyfament\.com\/studio\.html#share=/);
  assert.equal(link.overHard,false);
  const decoded=S.decodeShareState(link.url.split('#')[1]);
  assert.equal(decoded.name,'Test Song');
  assert.equal(decoded.tracks[0].audio,null);
  assert.throws(()=>S.decodeShareState(''),/empty/);
  assert.throws(()=>S.decodeShareState(Buffer.from('{"format":"other"}').toString('base64url')),/not a StarRise/);
  const huge=fakeSettings();huge.instrument.steps=Array.from({length:4000},()=>({note:60,velocity:100,extra:'x'.repeat(40)}));
  const big=S.encodeShareState(huge);
  assert.equal(big.overHard,true);
});

test('collab manifest and readme describe the package',()=>{
  const m=S.buildCollabManifest({projectName:'Home',from:'Zo',notes:'Hook at bar 9',bpm:92,stems:['stems/a.wav','../b.wav']});
  assert.equal(m.format,'starrise-collab-package');
  assert.deepEqual(m.stems,['stems/a.wav','b.wav']);
  const readme=S.collabReadme(m);
  assert.match(readme,/Hook at bar 9/);
  assert.match(readme,/92 BPM/);
  assert.match(readme,/Import Collab Package/);
});

// ---------- studio.html wiring ----------
test('studio.html exposes the Share & Connect tab wired to the lib',()=>{
  const html=fs.readFileSync('./studio.html','utf8');
  assert.match(html,/data-tab="share"/);
  assert.match(html,/id="share" class="view"/);
  assert.match(html,/css\/studio-share\.js/);
  for(const id of ['relTitle','relCover','buildRelease','distributorGuides','socPlatform','buildClip','shareClip','socCaption','copyShareLink','downloadCollab','importCollab'])
    assert.ok(html.includes('id="'+id+'"'),id);
  // Phase 1/2 surfaces still present
  assert.match(html,/data-tab="connect"/);
  assert.match(html,/data-tab="plugins"/);
  assert.match(html,/css\/studio-connect\.js/);
  assert.match(html,/css\/studio-rack\.js/);
  // honest copy, no fake direct-submission claims
  assert.match(html,/does not submit releases for you/);
  assert.doesNotMatch(html,/submit(s)? (directly )?to (DistroKid|TuneCore|CD Baby|Symphonic)/i);
});
