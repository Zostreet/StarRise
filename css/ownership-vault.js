/* StarRise Artist Ownership Vault
 *
 * Copyright belongs to the creator from the moment a work is created.
 * The Vault does not register copyright with any government. It creates
 * automatic, timestamped proof of possession/creation: a SHA-256 file
 * fingerprint, the artist's ownership + splits declaration, and a
 * downloadable certificate the artist keeps.
 *
 * The file itself is hashed in the browser and never needs to leave the
 * artist's device for a vault record to be created.
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'starrise-ownership-vault-v1';

  function bufferToHex(buffer) {
    var bytes = new Uint8Array(buffer);
    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  async function sha256Hex(arrayBuffer) {
    var subtle = (global.crypto && global.crypto.subtle) ||
      (typeof require === 'function' ? require('node:crypto').webcrypto.subtle : null);
    if (!subtle) throw new Error('SHA-256 is not available in this browser.');
    var digest = await subtle.digest('SHA-256', arrayBuffer);
    return bufferToHex(digest);
  }

  async function hashFile(file) {
    var buffer = await file.arrayBuffer();
    return sha256Hex(buffer);
  }

  // "Name 50, Other Name 50" or one "Name - 50%" per line -> [{name, percent}]
  function parseSplits(text) {
    if (!text || !String(text).trim()) return [];
    return String(text)
      .split(/[\n;]+/)
      .flatMap(function (line) { return line.split(/,(?![^()]*\))/); })
      .map(function (part) { return part.trim(); })
      .filter(Boolean)
      .map(function (part) {
        var match = part.match(/^(.*?)[\s:–-]*(\d+(?:\.\d+)?)\s*%?$/);
        if (!match || !match[1].trim()) return { name: part, percent: null };
        return { name: match[1].trim(), percent: Number(match[2]) };
      });
  }

  function splitsTotal(splits) {
    return (splits || []).reduce(function (sum, s) {
      return sum + (typeof s.percent === 'number' ? s.percent : 0);
    }, 0);
  }

  function makeCertificateId(date, fingerprint) {
    var stamp = (date || new Date()).toISOString().slice(0, 10).replace(/-/g, '');
    var tail = String(fingerprint || '').replace(/[^a-f0-9]/gi, '').slice(0, 8).toUpperCase();
    var rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    return 'SR-VAULT-' + stamp + '-' + (tail || 'NEWWORK') + '-' + rand;
  }

  function buildRecord(input) {
    var now = input.now || new Date();
    var splits = Array.isArray(input.splits) ? input.splits : parseSplits(input.splitsText);
    return {
      certificate_id: input.certificateId || makeCertificateId(now, input.fingerprint),
      title: String(input.title || '').trim(),
      work_type: String(input.workType || 'song').trim(),
      source: input.source === 'created_in_starrise' ? 'created_in_starrise' : 'uploaded_file',
      creator_name: String(input.creatorName || '').trim(),
      collaborators: splits,
      creation_date: input.creationDate || null,
      file_name: input.fileName || null,
      file_size: typeof input.fileSize === 'number' ? input.fileSize : null,
      file_type: input.fileType || null,
      fingerprint_sha256: String(input.fingerprint || '').toLowerCase(),
      ownership_declared: input.ownershipDeclared === true,
      vaulted_at: now.toISOString(),
      storage: input.storage || 'local'
    };
  }

  function validateRecord(record) {
    var errors = [];
    if (!record.title) errors.push('Give the work a title.');
    if (!record.creator_name) errors.push('Add the creator / artist name.');
    if (!/^[a-f0-9]{64}$/.test(record.fingerprint_sha256 || '')) {
      errors.push('Choose the file (or paste the fingerprint of your StarRise export) so we can fingerprint it.');
    }
    if (!record.ownership_declared) {
      errors.push('Confirm the ownership declaration — this record stands on your word that the work is yours.');
    }
    if (record.collaborators.length) {
      var total = splitsTotal(record.collaborators);
      var missing = record.collaborators.some(function (s) { return s.percent === null; });
      if (missing) errors.push('Give every collaborator a split percentage, like "Name 50".');
      else if (Math.abs(total - 100) > 0.01) {
        errors.push('Splits must add up to 100% (they add up to ' + total + '% right now).');
      }
    }
    return errors;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function splitsText(record) {
    if (!record.collaborators || !record.collaborators.length) {
      return record.creator_name + ' — 100%';
    }
    return record.collaborators.map(function (s) {
      return s.name + ' — ' + s.percent + '%';
    }).join('; ');
  }

  var HONEST_WORDING =
    'Copyright in this work belongs to its creator(s) from the moment of creation. ' +
    'This StarRise Ownership Vault certificate is a timestamped record of possession and ' +
    'the creator\u2019s ownership declaration, kept as proof. It is not a registration with ' +
    'the U.S. Copyright Office or any government. For the extra legal remedies that formal ' +
    'registration provides, creators may register at copyright.gov — StarRise can guide ' +
    'artists through that step when they are ready.';

  function certificateText(record) {
    return [
      'StarRise ARTIST OWNERSHIP VAULT — CERTIFICATE OF RECORD',
      'Fam Entertainment LLC | StarRise · starrisebyfament.com',
      '',
      'Certificate ID: ' + record.certificate_id,
      'Work: ' + record.title + ' (' + record.work_type + ')',
      'Creator: ' + record.creator_name,
      'Ownership / splits: ' + splitsText(record),
      'Source: ' + (record.source === 'created_in_starrise'
        ? 'Created in StarRise' : 'Uploaded by the artist'),
      record.file_name ? 'File: ' + record.file_name +
        (record.file_size ? ' (' + record.file_size + ' bytes)' : '') : null,
      record.creation_date ? 'Creation date declared: ' + record.creation_date : null,
      'Vaulted (timestamp): ' + record.vaulted_at,
      'SHA-256 fingerprint: ' + record.fingerprint_sha256,
      'Record stored: ' + (record.storage === 'supabase'
        ? 'StarRise account (Supabase)' : 'This device (local record)'),
      '',
      HONEST_WORDING,
      '',
      'Everybody Eats. Every Talent Deserves a Chance.'
    ].filter(function (line) { return line !== null; }).join('\n');
  }

  function certificateHtml(record) {
    var rows = [
      ['Certificate ID', record.certificate_id],
      ['Work', record.title + ' (' + record.work_type + ')'],
      ['Creator', record.creator_name],
      ['Ownership / splits', splitsText(record)],
      ['Source', record.source === 'created_in_starrise'
        ? 'Created in StarRise' : 'Uploaded by the artist'],
      record.file_name ? ['File', record.file_name +
        (record.file_size ? ' (' + record.file_size + ' bytes)' : '')] : null,
      record.creation_date ? ['Creation date declared', record.creation_date] : null,
      ['Vaulted (timestamp)', record.vaulted_at],
      ['SHA-256 fingerprint', record.fingerprint_sha256],
      ['Record stored', record.storage === 'supabase'
        ? 'StarRise account (Supabase)' : 'This device (local record)']
    ].filter(Boolean);
    return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<title>Ownership Vault Certificate — ' + escapeHtml(record.title) + '</title>' +
      '<style>body{font-family:Arial,sans-serif;background:#080812;color:#fff;margin:0;padding:32px}' +
      '.cert{max-width:760px;margin:0 auto;border:2px solid #f5c542;border-radius:16px;padding:32px;background:#12122a}' +
      'h1{color:#f5c542;font-size:24px}table{width:100%;border-collapse:collapse;margin:18px 0}' +
      'td{padding:8px;border-bottom:1px solid #ffffff22;vertical-align:top;word-break:break-all}' +
      'td:first-child{color:#f5c542;font-weight:bold;width:210px}p{color:#ddd;line-height:1.6}' +
      '@media print{body{background:#fff;color:#000}.cert{background:#fff}}</style></head><body>' +
      '<div class="cert"><h1>⭐ StarRise Artist Ownership Vault</h1>' +
      '<p><strong>Certificate of Record</strong> · Fam Entertainment LLC | StarRise · starrisebyfament.com</p>' +
      '<table>' + rows.map(function (r) {
        return '<tr><td>' + escapeHtml(r[0]) + '</td><td>' + escapeHtml(r[1]) + '</td></tr>';
      }).join('') + '</table><p>' + escapeHtml(HONEST_WORDING) + '</p>' +
      '<p><strong>Everybody Eats. Every Talent Deserves a Chance.</strong></p></div></body></html>';
  }

  function loadLocal(storage) {
    try {
      var raw = (storage || global.localStorage).getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function saveLocal(record, storage) {
    var store = storage || global.localStorage;
    var records = loadLocal(store).filter(function (r) {
      return r.certificate_id !== record.certificate_id;
    });
    records.unshift(record);
    try { store.setItem(STORAGE_KEY, JSON.stringify(records)); } catch (e) { /* quota/private mode */ }
    return records;
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    HONEST_WORDING: HONEST_WORDING,
    sha256Hex: sha256Hex,
    hashFile: hashFile,
    parseSplits: parseSplits,
    splitsTotal: splitsTotal,
    makeCertificateId: makeCertificateId,
    buildRecord: buildRecord,
    validateRecord: validateRecord,
    certificateText: certificateText,
    certificateHtml: certificateHtml,
    loadLocal: loadLocal,
    saveLocal: saveLocal
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.StarRiseOwnershipVault = api;
})(typeof window !== 'undefined' ? window : globalThis);
