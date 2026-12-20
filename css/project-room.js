/* StarRise Project Room
 *
 * Flowthru-style pre-release collaboration workspace, built for StarRise:
 * versions of a song in one room, timestamped feedback, collaborator
 * invites, credits + splits collected while the music is being made,
 * and a release-prep checklist.
 *
 * Honest limits, stated everywhere: StarRise prepares your credits,
 * splits and release information so you can register and release
 * cleanly. StarRise does not register your copyright or your songs
 * with ASCAP/BMI/SESAC/The MLC/SoundExchange for you — the artist
 * (or their publisher) registers, and StarRise guides the step.
 * Copyright belongs to the creator from the moment of creation.
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'starrise-project-room-v1';

  var HONEST_WORDING =
    'StarRise prepares your credits, splits and release information so you can ' +
    'register and release cleanly. StarRise does not register your copyright, ' +
    'and does not register your songs with ASCAP, BMI, SESAC, The MLC or ' +
    'SoundExchange for you — you (or your publisher) register, and StarRise ' +
    'guides you through each step. Copyright belongs to you from the moment ' +
    'you create.';

  function uid(prefix) {
    return (prefix || 'pr') + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8);
  }

  // 83.4 -> "1:23" ; 3725 -> "1:02:05" ; invalid -> "0:00"
  function formatTimestamp(seconds) {
    var s = Math.max(0, Math.floor(Number(seconds) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    var mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    var ss = String(sec).padStart(2, '0');
    return (h > 0 ? h + ':' : '') + mm + ':' + ss;
  }

  // "1:23" / "1:02:05" / "83" -> seconds, or null
  function parseTimestamp(text) {
    if (text == null) return null;
    var t = String(text).trim();
    if (!t) return null;
    if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
    var parts = t.split(':');
    if (parts.length < 2 || parts.length > 3) return null;
    var nums = parts.map(Number);
    if (nums.some(function (n) { return !isFinite(n) || n < 0; })) return null;
    if (nums[nums.length - 1] >= 60) return null;
    if (nums.length === 3 && nums[1] >= 60) return null;
    if (nums.length === 2) return nums[0] * 60 + nums[1];
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }

  function splitsTotal(credits) {
    return (credits || []).reduce(function (sum, c) {
      return sum + (typeof c.percent === 'number' ? c.percent : 0);
    }, 0);
  }

  function validateCredits(credits) {
    var errors = [];
    if (!credits || !credits.length) {
      errors.push('Add at least one credit with a split percentage.');
      return errors;
    }
    credits.forEach(function (c) {
      if (!String(c.name || '').trim()) errors.push('Every credit needs a name.');
      if (typeof c.percent !== 'number' || !(c.percent > 0) || c.percent > 100) {
        errors.push('Every credit needs a split between 0 and 100%.');
      }
    });
    var seen = {};
    credits.forEach(function (c) {
      var key = String(c.name || '').trim().toLowerCase();
      if (key && seen[key]) errors.push('Duplicate credit name: ' + c.name + ' — combine their splits.');
      seen[key] = true;
    });
    var total = splitsTotal(credits);
    if (Math.abs(total - 100) > 0.01) {
      errors.push('Splits must add up to 100% (they add up to ' +
        Math.round(total * 100) / 100 + '% right now).');
    }
    return errors;
  }

  function sortVersions(versions) {
    return (versions || []).slice().sort(function (a, b) {
      return new Date(a.created_at) - new Date(b.created_at);
    });
  }

  function sortComments(comments) {
    return (comments || []).slice().sort(function (a, b) {
      if (a.timestamp_seconds !== b.timestamp_seconds) {
        return a.timestamp_seconds - b.timestamp_seconds;
      }
      return new Date(a.created_at) - new Date(b.created_at);
    });
  }

  function createProject(input) {
    var now = (input.now || new Date()).toISOString();
    return {
      id: input.id || uid('project'),
      title: String(input.title || '').trim(),
      project_type: String(input.projectType || 'song').trim(),
      artist_name: String(input.artistName || '').trim(),
      created_at: now,
      updated_at: now,
      storage: input.storage || 'local',
      versions: [],
      comments: [],
      collaborators: [],
      credits: [],
      checklist: {
        splits_agreed: false,
        cover_art: false,
        distributor_package: false,
        vault_certificate: false
      }
    };
  }

  function addVersion(project, input) {
    var version = {
      id: input.id || uid('version'),
      label: String(input.label || '').trim() ||
        ('Version ' + (project.versions.length + 1)),
      file_name: input.fileName || null,
      file_size: typeof input.fileSize === 'number' ? input.fileSize : null,
      file_type: input.fileType || null,
      created_at: (input.now || new Date()).toISOString(),
      is_final: false,
      downloads_enabled: input.downloadsEnabled !== false
    };
    project.versions.push(version);
    project.updated_at = version.created_at;
    return version;
  }

  function markFinalVersion(project, versionId) {
    var exists = project.versions.some(function (v) { return v.id === versionId; });
    if (!exists) return false;
    project.versions.forEach(function (v) {
      v.is_final = v.id === versionId;
    });
    project.updated_at = new Date().toISOString();
    return true;
  }

  function addComment(project, input) {
    var seconds = typeof input.timestampSeconds === 'number'
      ? input.timestampSeconds : parseTimestamp(input.timestamp);
    if (seconds == null || !isFinite(seconds) || seconds < 0) return null;
    if (!String(input.body || '').trim()) return null;
    var comment = {
      id: input.id || uid('comment'),
      version_id: input.versionId || null,
      timestamp_seconds: Math.round(seconds * 10) / 10,
      author: String(input.author || 'Artist').trim() || 'Artist',
      body: String(input.body).trim(),
      created_at: (input.now || new Date()).toISOString()
    };
    project.comments.push(comment);
    project.updated_at = comment.created_at;
    return comment;
  }

  function releaseChecklist(project) {
    var creditsOk = validateCredits(project.credits).length === 0;
    var items = [
      { key: 'credits_complete', label: 'Credits & splits complete (total 100%)', done: creditsOk },
      { key: 'splits_agreed', label: 'Splits agreed by everyone credited', done: !!project.checklist.splits_agreed },
      { key: 'final_version', label: 'Final version marked', done: project.versions.some(function (v) { return v.is_final; }) },
      { key: 'cover_art', label: 'Cover art ready', done: !!project.checklist.cover_art },
      { key: 'distributor_package', label: 'Distributor release package built', done: !!project.checklist.distributor_package },
      { key: 'vault_certificate', label: 'Ownership Vault certificate created', done: !!project.checklist.vault_certificate }
    ];
    var done = items.filter(function (i) { return i.done; }).length;
    return { items: items, done: done, total: items.length, ready: done === items.length };
  }

  // Export for the Ownership Vault: credits/splits in the Vault's shape.
  function vaultExport(project) {
    return {
      source: 'starrise-project-room',
      exported_at: new Date().toISOString(),
      title: project.title,
      work_type: project.project_type === 'beat' ? 'beat' : 'song',
      creator_name: project.artist_name,
      collaborators: (project.credits || []).map(function (c) {
        return { name: c.name, role: c.role || '', percent: c.percent };
      }),
      splits_total: splitsTotal(project.credits),
      final_version: (project.versions.filter(function (v) { return v.is_final; })[0] || null),
      note: HONEST_WORDING
    };
  }

  function loadLocal(storage) {
    try {
      var raw = (storage || global.localStorage).getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function saveLocal(projects, storage) {
    try {
      (storage || global.localStorage).setItem(STORAGE_KEY, JSON.stringify(projects));
    } catch (e) { /* quota/private mode: keep working in-memory this session */ }
    return projects;
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    HONEST_WORDING: HONEST_WORDING,
    uid: uid,
    formatTimestamp: formatTimestamp,
    parseTimestamp: parseTimestamp,
    splitsTotal: splitsTotal,
    validateCredits: validateCredits,
    sortVersions: sortVersions,
    sortComments: sortComments,
    createProject: createProject,
    addVersion: addVersion,
    markFinalVersion: markFinalVersion,
    addComment: addComment,
    releaseChecklist: releaseChecklist,
    vaultExport: vaultExport,
    loadLocal: loadLocal,
    saveLocal: saveLocal
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.StarRiseProjectRoom = api;
})(typeof window !== 'undefined' ? window : globalThis);
