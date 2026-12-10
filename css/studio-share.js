(function(root,factory){"use strict";const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.StarRiseStudioShare=api;})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  // STARRISE_SHARE (Phase 3): pure helpers for app connections —
  // distribution release packages, social share presets, and
  // collaboration sharing. No DOM, no audio graph, no network:
  // everything here is testable in Node. Honest limits by design:
  // distributors do not offer public upload APIs for browser apps,
  // so Phase 3 builds the handoff package + guided checklists
  // instead of pretending to submit releases directly.

  const SITE="starrisebyfament.com";
  const SITE_URL="https://starrisebyfament.com";

  // ---------- release metadata ----------
  const GENRES=["Hip-Hop/Rap","R&B/Soul","Trap","Gospel","Pop","Afrobeats","Jazz","Country","Rock","Electronic","Latin","Spoken Word","Comedy","Kids & Family","Other"];
  const ISRC_RE=/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/; // CC-XXX-YY-NNNNN, hyphens stripped

  function cleanText(value,max){
    return String(value==null?"":value).replace(/\s+/g," ").trim().slice(0,max||120);
  }
  function normalizeISRC(value){
    const raw=String(value||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
    return raw;
  }
  function isValidISRC(value){
    return ISRC_RE.test(normalizeISRC(value));
  }
  function formatISRC(value){
    const raw=normalizeISRC(value);
    if(!ISRC_RE.test(raw))return raw;
    return raw.slice(0,2)+"-"+raw.slice(2,5)+"-"+raw.slice(5,7)+"-"+raw.slice(7);
  }

  // Returns {meta, errors:[...]}. Errors are plain-language blockers;
  // warnings ride along without blocking the package build.
  function normalizeReleaseMeta(input){
    const src=input&&typeof input==="object"?input:{};
    const errors=[],warnings=[];
    const meta={
      title:cleanText(src.title,120),
      artist:cleanText(src.artist,80),
      featuring:cleanText(src.featuring,80),
      genre:GENRES.includes(src.genre)?src.genre:"Hip-Hop/Rap",
      explicit:src.explicit===true,
      isrc:normalizeISRC(src.isrc),
      releaseDate:/^\d{4}-\d{2}-\d{2}$/.test(String(src.releaseDate||""))?String(src.releaseDate):"",
      label:cleanText(src.label,80)||"Fam Entertainment LLC",
      copyright:cleanText(src.copyright,120),
      lyrics:String(src.lyrics||"").slice(0,20000),
      language:cleanText(src.language,30)||"English"
    };
    if(!meta.title)errors.push("Add a song title.");
    if(!meta.artist)errors.push("Add the artist name exactly as it should appear on streaming services.");
    if(meta.isrc&&!isValidISRC(meta.isrc))errors.push("That ISRC does not look complete. An ISRC is 12 characters (example US-XXX-26-00001), or leave it blank and your distributor can assign one.");
    if(!meta.releaseDate)warnings.push("No release date set — most distributors need at least 2-4 weeks of lead time for playlist pitching.");
    if(!meta.lyrics.trim())warnings.push("No lyrics included. Lyrics help discovery and accessibility on streaming services.");
    return{meta,errors,warnings};
  }

  // Cover art check. Distributors want square art, 3000x3000 JPG/PNG,
  // no social logos, no explicit imagery for kids' releases.
  function validateCover(info){
    const errors=[],warnings=[];
    if(!info||typeof info!=="object")return{ok:false,errors:["Add cover art (square image, ideally 3000 x 3000)."],warnings};
    const w=Number(info.width)||0,h=Number(info.height)||0;
    const type=String(info.type||"").toLowerCase();
    const size=Number(info.size)||0;
    if(!/image\/(jpeg|jpg|png)/.test(type))errors.push("Cover art must be a JPG or PNG image.");
    if(w<1400||h<1400)errors.push("Cover art is too small ("+w+" x "+h+"). Distributors require at least 1400 x 1400; 3000 x 3000 is the standard.");
    else if(w<3000||h<3000)warnings.push("Cover art is "+w+" x "+h+". It will pass most checks, but 3000 x 3000 is the distributor standard.");
    if(w&&h&&Math.abs(w-h)>Math.max(2,w*0.01))errors.push("Cover art must be square (same width and height).");
    if(size>25*1024*1024)errors.push("Cover art file is over 25 MB. Export a JPG under 25 MB.");
    return{ok:errors.length===0,errors,warnings};
  }

  // ---------- distributors (guided handoff, no fake APIs) ----------
  // apiAvailable:false is the honest state for every major
  // distributor: none offers a public browser upload API for
  // third-party web apps. The package + checklist is the bridge.
  const DISTRIBUTORS=[
    {id:"distrokid",name:"DistroKid",url:"https://distrokid.com/",signupUrl:"https://distrokid.com/signup/",apiAvailable:false,
     note:"Fast, flat yearly fee for unlimited uploads. Popular with independent artists.",
     checklist:["Create or sign in to your DistroKid account.","Choose Upload, then Single.","Upload the WAV master from this package.","Upload the cover art from this package.","Paste the title, artist, genre and ISRC from metadata.json.","Pick your release date at least 2-4 weeks out for playlist pitching.","Review the explicit flag and submit."]},
    {id:"tunecore",name:"TuneCore",url:"https://www.tunecore.com/",signupUrl:"https://www.tunecore.com/sign-up",apiAvailable:false,
     note:"Per-release or unlimited plans, strong publishing administration add-ons.",
     checklist:["Create or sign in to your TuneCore account.","Start a new single release.","Upload the WAV master and cover art from this package.","Copy title, artist, genre, language and ISRC from metadata.json.","Add lyrics if you included them.","Set the release date and submit for review."]},
    {id:"cdbaby",name:"CD Baby",url:"https://cdbaby.com/",signupUrl:"https://cdbaby.com/",apiAvailable:false,
     note:"One-time fee per release; also offers sync licensing and YouTube monetization.",
     checklist:["Create or sign in to your CD Baby account.","Add a new single.","Upload the WAV master and cover art from this package.","Enter the metadata from metadata.json, including the ISRC if you have one.","Choose your stores and release date.","Pay the one-time fee and submit."]},
    {id:"symphonic",name:"Symphonic",url:"https://symphonic.com/",signupUrl:"https://symphonic.com/join",apiAvailable:false,
     note:"Application-based distribution with marketing services. Fam Ent has an open thread with Symphonic — apply through their join page.",
     checklist:["Apply at symphonic.com/join (application-based, not instant signup).","Once approved, start a new release in the Symphonic dashboard.","Upload the WAV master and cover art from this package.","Copy the metadata from metadata.json.","Use their marketing lead times — submit 4+ weeks before release day."]}
  ];

  function buildReleaseManifest(meta,fileNames){
    const files=Array.isArray(fileNames)?fileNames:[];
    return{
      format:"starrise-release-package",version:1,
      generatedBy:"StarRise Studio Pro ("+SITE+")",
      title:meta.title,artist:meta.artist,featuring:meta.featuring||null,
      genre:meta.genre,explicit:meta.explicit,
      isrc:meta.isrc?formatISRC(meta.isrc):null,
      releaseDate:meta.releaseDate||null,
      label:meta.label,copyright:meta.copyright||null,
      language:meta.language,
      lyrics:meta.lyrics||null,
      files,
      notes:"Master is an uncompressed 16-bit WAV rendered in StarRise Studio Pro. Upload this package's WAV + cover art to the distributor of your choice; StarRise does not submit to distributors directly because none offers a public upload API for web apps."
    };
  }

  function releaseReadme(meta,distributor){
    const d=distributor&&distributor.name?distributor:null;
    const lines=[
      "StarRise Release Package — "+(meta.title||"Untitled"),
      "Artist: "+(meta.artist||""),
      meta.featuring?"Featuring: "+meta.featuring:null,
      "Genre: "+meta.genre+" | Explicit: "+(meta.explicit?"Yes":"No"),
      "ISRC: "+(meta.isrc?formatISRC(meta.isrc):"Not set — your distributor can assign one"),
      "Release date: "+(meta.releaseDate||"Not set"),
      "",
      "In this package: the WAV master, your cover art, metadata.json (copy/paste source), and this guide.",
      "",
      d?("Upload steps for "+d.name+":"):"Upload steps (pick any distributor in StarRise Studio's Release panel):"
    ].filter(Boolean);
    const steps=d?d.checklist:DISTRIBUTORS[0].checklist;
    steps.forEach((s,i)=>lines.push((i+1)+". "+s));
    lines.push("","Made with StarRise Studio Pro — "+SITE_URL);
    return lines.join("\n");
  }

  // ---------- ZIP (store method, no compression) ----------
  // Written by hand so packages build fully offline in the browser
  // and in Node tests. Store-only keeps the code small and honest:
  // WAV masters barely compress anyway.
  const CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
  function crc32(bytes){
    let c=0xFFFFFFFF;
    for(let i=0;i<bytes.length;i++)c=CRC_TABLE[(c^bytes[i])&0xFF]^(c>>>8);
    return (c^0xFFFFFFFF)>>>0;
  }
  function safeZipName(name){
    const cleaned=String(name||"file").replace(/\\/g,"/").split("/").filter(p=>p&&p!=="."&&p!=="..").join("/");
    return cleaned||"file";
  }
  function createZip(files){
    const enc=new TextEncoder();
    const chunks=[];const central=[];let offset=0;
    const dosTime=0,dosDate=0x21; // 1980-01-01, deterministic
    for(const file of files||[]){
      const name=safeZipName(file.name);
      const nameBytes=enc.encode(name);
      const data=file.data instanceof Uint8Array?file.data:new Uint8Array(file.data||[]);
      const crc=crc32(data);
      const local=new DataView(new ArrayBuffer(30));
      local.setUint32(0,0x04034b50,true);local.setUint16(4,20,true);
      local.setUint16(6,0x0800,true); // UTF-8 filename flag
      local.setUint16(8,0,true); // store
      local.setUint16(10,dosTime,true);local.setUint16(12,dosDate,true);
      local.setUint32(14,crc,true);
      local.setUint32(18,data.length,true);local.setUint32(22,data.length,true);
      local.setUint16(26,nameBytes.length,true);local.setUint16(28,0,true);
      chunks.push(new Uint8Array(local.buffer),nameBytes,data);
      const cen=new DataView(new ArrayBuffer(46));
      cen.setUint32(0,0x02014b50,true);cen.setUint16(4,20,true);cen.setUint16(6,20,true);
      cen.setUint16(8,0x0800,true);cen.setUint16(10,0,true);
      cen.setUint16(12,dosTime,true);cen.setUint16(14,dosDate,true);
      cen.setUint32(16,crc,true);
      cen.setUint32(20,data.length,true);cen.setUint32(24,data.length,true);
      cen.setUint16(28,nameBytes.length,true);
      cen.setUint32(42,offset,true);
      central.push(new Uint8Array(cen.buffer),nameBytes);
      offset+=30+nameBytes.length+data.length;
    }
    const centralSize=central.reduce((a,c)=>a+c.length,0);
    const end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);
    end.setUint16(8,(files||[]).length,true);end.setUint16(10,(files||[]).length,true);
    end.setUint32(12,centralSize,true);end.setUint32(16,offset,true);
    const all=[...chunks,...central,new Uint8Array(end.buffer)];
    const total=all.reduce((a,c)=>a+c.length,0);
    const out=new Uint8Array(total);let pos=0;
    for(const c of all){out.set(c,pos);pos+=c.length;}
    return out;
  }

  // Read store-method ZIPs (the kind StarRise writes, plus most
  // simple zips). Deflate entries are reported with method 8 so the
  // UI can inflate them with DecompressionStream where available.
  function readZip(bytes){
    const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes||[]);
    const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
    const dec=new TextDecoder();
    const entries=[];
    let pos=0;
    while(pos+30<=data.length){
      const sig=view.getUint32(pos,true);
      if(sig!==0x04034b50)break;
      const method=view.getUint16(pos+8,true);
      const crc=view.getUint32(pos+14,true);
      const compSize=view.getUint32(pos+18,true);
      const nameLen=view.getUint16(pos+26,true);
      const extraLen=view.getUint16(pos+28,true);
      const name=dec.decode(data.subarray(pos+30,pos+30+nameLen));
      const start=pos+30+nameLen+extraLen;
      const body=data.subarray(start,start+compSize);
      entries.push({name:safeZipName(name),method,crc,data:method===0?new Uint8Array(body):new Uint8Array(body)});
      pos=start+compSize;
    }
    if(!entries.length)throw Error("That file does not look like a ZIP package.");
    return entries;
  }
  function verifyZipEntry(entry){
    if(!entry||entry.method!==0)return false;
    return crc32(entry.data)===entry.crc;
  }

  // ---------- social presets ----------
  const SOCIAL_PLATFORMS={
    instagram:{id:"instagram",name:"Instagram",width:1080,height:1920,aspect:"9:16",maxClipSec:90,captionLimit:2200,note:"Reels: vertical 9:16. StarRise builds an 88-second-safe clip by default."},
    threads:{id:"threads",name:"Threads",width:1080,height:1920,aspect:"9:16",maxClipSec:300,captionLimit:500,note:"Threads posts cap at 500 characters — the caption builder trims to fit."},
    facebook:{id:"facebook",name:"Facebook",width:1080,height:1920,aspect:"9:16",maxClipSec:180,captionLimit:2000,note:"Reels and Page posts: vertical 9:16 works for both."},
    tiktok:{id:"tiktok",name:"TikTok",width:1080,height:1920,aspect:"9:16",maxClipSec:600,captionLimit:2200,note:"Vertical 9:16. Add trending sounds in-app after upload if you like."},
    youtube:{id:"youtube",name:"YouTube Shorts",width:1080,height:1920,aspect:"9:16",maxClipSec:180,captionLimit:1000,note:"Shorts: vertical 9:16, up to 3 minutes. Full songs can also go up as regular videos."}
  };
  function clipPlan(platformId,requestedSec,songSec){
    const p=SOCIAL_PLATFORMS[platformId]||SOCIAL_PLATFORMS.instagram;
    const song=Math.max(0,Number(songSec)||0);
    let want=Number(requestedSec)||0;
    if(!want||want<0)want=song;
    const cap=Math.min(p.maxClipSec,song||p.maxClipSec);
    const seconds=Math.max(1,Math.min(want,cap));
    return{platform:p.id,width:p.width,height:p.height,seconds:Math.round(seconds*10)/10,trimmed:want>cap,startAt:0};
  }
  function buildCaption(meta,platformId,extra){
    const p=SOCIAL_PLATFORMS[platformId]||SOCIAL_PLATFORMS.instagram;
    const title=cleanText(meta&&meta.title,80)||"New music";
    const artist=cleanText(meta&&meta.artist,60);
    const tags=["#StarRise","#FamEntertainment","#CharlotteMusic","#IndependentArtist","#NewMusic"];
    const lines=[];
    lines.push("🎵 "+title+(artist?" — "+artist:""));
    if(meta&&meta.featuring)lines.push("feat. "+cleanText(meta.featuring,60));
    if(extra&&extra.hook)lines.push(cleanText(extra.hook,160));
    lines.push("Made in StarRise Studio Pro. Listen + create at "+SITE);
    lines.push(tags.join(" "));
    let caption=lines.join("\n");
    if(caption.length>p.captionLimit){
      // Trim hashtags first, then the hook line, keeping the site line.
      caption=lines.slice(0,-1).join("\n");
      if(caption.length>p.captionLimit)caption=caption.slice(0,p.captionLimit-1).trimEnd()+"…";
    }
    return caption;
  }

  // ---------- collaboration sharing ----------
  // Share links carry the song blueprint (beat, melody, mix, racks)
  // — never audio. Links stay practical under ~8,000 characters;
  // audio travels in the collab package instead. Both limits are
  // stated in the UI.
  const SHARE_PREFIX="share=";
  const SHARE_SOFT_LIMIT=2000;  // comfortable in every app
  const SHARE_HARD_LIMIT=8000;  // beyond this, use the package

  function slimProjectForShare(settings){
    if(!settings||typeof settings!=="object")throw Error("Nothing to share yet — make a beat or add a track first.");
    const slim=JSON.parse(JSON.stringify(settings));
    slim.sharedFrom="StarRise Studio Pro";
    slim.audioIncluded=false;
    if(Array.isArray(slim.tracks))slim.tracks=slim.tracks.map(t=>({...t,empty:true,audio:null}));
    if(Array.isArray(slim.pads))slim.pads=slim.pads.map(p=>({...p,audio:null}));
    return slim;
  }
  function encodeShareState(settings){
    const slim=slimProjectForShare(settings);
    const json=JSON.stringify(slim);
    const bytes=new TextEncoder().encode(json);
    let bin="";bytes.forEach(b=>bin+=String.fromCharCode(b));
    const b64=(typeof btoa==="function"?btoa(bin):Buffer.from(bytes).toString("base64"));
    const encoded=b64.replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
    return{encoded,length:encoded.length,overSoft:encoded.length>SHARE_SOFT_LIMIT,overHard:encoded.length>SHARE_HARD_LIMIT};
  }
  function decodeShareState(encoded){
    const clean=String(encoded||"").trim().replace(/^#?share=/,"");
    if(!clean)throw Error("That share link is empty.");
    if(clean.length>SHARE_HARD_LIMIT*2)throw Error("That share link is too long to open safely. Ask your collaborator for the collab package file instead.");
    const b64=clean.replace(/-/g,"+").replace(/_/g,"/");
    let bytes;
    if(typeof atob==="function"){
      const bin=atob(b64);bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));
    }else{
      bytes=new Uint8Array(Buffer.from(b64,"base64"));
    }
    const parsed=JSON.parse(new TextDecoder().decode(bytes));
    if(!parsed||parsed.format!=="starrise-studio-pro")throw Error("That link is not a StarRise Studio share link.");
    return parsed;
  }
  function shareLinkFor(baseUrl,settings){
    const enc=encodeShareState(settings);
    const base=String(baseUrl||SITE_URL+"/studio.html").split("#")[0];
    return{url:base+"#"+SHARE_PREFIX+enc.encoded,...enc};
  }

  function buildCollabManifest(info){
    const src=info&&typeof info==="object"?info:{};
    return{
      format:"starrise-collab-package",version:1,
      generatedBy:"StarRise Studio Pro ("+SITE+")",
      projectName:cleanText(src.projectName,120)||"StarRise Song",
      from:cleanText(src.from,80)||null,
      notes:String(src.notes||"").slice(0,4000),
      bpm:Number(src.bpm)||null,
      stems:Array.isArray(src.stems)?src.stems.map(s=>safeZipName(s)):[],
      includesProject:true,
      howToOpen:"Open StarRise Studio Pro, go to Share & Connect > Collaborate, and choose Import Collab Package. The full project opens with audio; stems are also included as WAV files for any DAW."
    };
  }
  function collabReadme(manifest){
    const lines=[
      "StarRise Collab Package — "+manifest.projectName,
      manifest.from?"From: "+manifest.from:null,
      manifest.bpm?"Tempo: "+manifest.bpm+" BPM":null,
      "",
      manifest.notes?"Notes from your collaborator:\n"+manifest.notes:"",
      "",
      manifest.howToOpen,
      "",
      "Stems in this package:",
      ...(manifest.stems.length?manifest.stems.map(s=>"- "+s):["- (no stems — project file only)"]),
      "",
      "Made with StarRise Studio Pro — "+SITE_URL
    ].filter(l=>l!==null);
    return lines.join("\n");
  }

  return{
    SITE,SITE_URL,GENRES,
    cleanText,normalizeISRC,isValidISRC,formatISRC,
    normalizeReleaseMeta,validateCover,
    DISTRIBUTORS,buildReleaseManifest,releaseReadme,
    crc32,safeZipName,createZip,readZip,verifyZipEntry,
    SOCIAL_PLATFORMS,clipPlan,buildCaption,
    SHARE_PREFIX,SHARE_SOFT_LIMIT,SHARE_HARD_LIMIT,
    slimProjectForShare,encodeShareState,decodeShareState,shareLinkFor,
    buildCollabManifest,collabReadme
  };
});
