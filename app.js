// One Flesh PWA — fast native pager
// Loads content.json, builds page metadata, renders ONE page at a time with
// CSS slide transitions. No external library. Works fully offline.

(function () {
  'use strict';

  // ---------- Service worker ----------
  // Aggressive auto-update: register, check on visibility change, and reload
  // exactly once when a new worker takes control so users always get the fix.
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    let reloadingForUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js').then((reg) => {
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        reg.addEventListener('updatefound', () => {
          const sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', () => {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              sw.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
        // Re-check for updates whenever the app comes back to the foreground.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      }).catch((err) => console.warn('SW registration failed:', err));
    });
  }

  const $ = (sel) => document.querySelector(sel);

  // ---------- ESV API ----------
  // Public ESV API key. Free tier allows 5000 requests/day per key.
  // Cache hits make the app feel instant and let it work offline once warm.
  const ESV_TOKEN = 'e0d3873d86801a2e04ec3eb4b16d601a4edca0e1';
  const ESV_CACHE_KEY = 'oneFlesh.esvCache.v1';
  const ESV_OPTS = [
    'include-headings=false',
    'include-footnotes=false',
    'include-passage-references=false',
    'include-verse-numbers=true',
    'include-first-verse-numbers=false',
    'include-passage-horizontal-lines=false',
    'include-heading-horizontal-lines=false',
    'include-short-copyright=true',
  ].join('&');

  function loadEsvCache() {
    try { return JSON.parse(localStorage.getItem(ESV_CACHE_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function saveEsvCache(cache) {
    try { localStorage.setItem(ESV_CACHE_KEY, JSON.stringify(cache)); }
    catch (e) { /* quota etc — non-fatal */ }
  }

  async function fetchEsv(ref) {
    const cache = loadEsvCache();
    if (cache[ref]) return cache[ref];
    const url = `https://api.esv.org/v3/passage/text/?q=${encodeURIComponent(ref)}&${ESV_OPTS}`;
    const res = await fetch(url, { headers: { 'Authorization': `Token ${ESV_TOKEN}` } });
    if (!res.ok) throw new Error(`ESV API ${res.status}`);
    const data = await res.json();
    // Join ALL passage segments. The ESV API returns one element per
    // contiguous passage. For a comma-separated reference like
    // "1 John 4:8, 16" the array can have two elements; we want both.
    const passage = (Array.isArray(data.passages) ? data.passages : [])
      .map((p) => (p || '').trim())
      .filter(Boolean)
      .join('\n\n');
    const canonical = data.canonical || ref;
    const out = { canonical, passage };
    cache[ref] = out;
    saveEsvCache(cache);
    return out;
  }

  // Bible book name patterns. Ordered longest-first so "1 John" wins over "John".
  const BOOK_VARIANTS = [
    'Genesis','Gen','Exodus','Exod','Leviticus','Lev','Numbers','Num',
    'Deuteronomy','Deut','Joshua','Josh','Judges','Judg','Ruth',
    '1 Samuel','2 Samuel','1 Sam','2 Sam',
    '1 Kings','2 Kings','1 Kgs','2 Kgs',
    '1 Chronicles','2 Chronicles','1 Chr','2 Chr',
    'Ezra','Nehemiah','Neh','Esther','Esth','Job',
    'Psalms','Psalm','Ps','Pss','Psa',
    'Proverbs','Prov','Ecclesiastes','Eccl',
    'Song of Solomon','Song',
    'Isaiah','Isa','Jeremiah','Jer','Lamentations','Lam','Ezekiel','Ezek','Daniel','Dan',
    'Hosea','Hos','Joel','Amos','Obadiah','Obad','Jonah','Micah','Mic',
    'Nahum','Nah','Habakkuk','Hab','Zephaniah','Zeph','Haggai','Hag','Zechariah','Zech','Malachi','Mal',
    'Matthew','Matt','Mark','Luke','John','Acts','Romans','Rom',
    '1 Corinthians','2 Corinthians','1 Cor','2 Cor',
    'Galatians','Gal','Ephesians','Eph','Philippians','Phil','Colossians','Col',
    '1 Thessalonians','2 Thessalonians','1 Thess','2 Thess',
    '1 Timothy','2 Timothy','1 Tim','2 Tim',
    'Titus','Philemon','Phlm','Hebrews','Heb','James',
    '1 Peter','2 Peter','1 Pet','2 Pet',
    '1 John','2 John','3 John',
    'Jude','Revelation','Rev',
  ].slice().sort((a, b) => b.length - a.length);

  const BOOK_PATTERN = BOOK_VARIANTS.map((s) => s.replace(/ /g, '\\s+')).join('|');
  // Match: optional book, period, space(s), chapter, optional ":verse(s)" with ranges/lists
  const VERSE_RE = new RegExp(
    '\\b(' + BOOK_PATTERN + ')\\.?\\s+(\\d+)(?::(\\d+(?:[\\u2013\\u2014-]\\d+)?(?:,\\s*\\d+(?:[\\u2013\\u2014-]\\d+)?)*))?\\b',
    'g'
  );

  function linkifyVerses(html) {
    if (!html) return '';
    // Walk the string and wrap matches in clickable spans.
    // We avoid wrapping references that are already inside an element with class
    // "verse-ref" or inside <a> by doing a quick pass on plain text only.
    // Since md() output is paragraph-level, we can run a global replace safely.
    return html.replace(VERSE_RE, (match, book, ch, vs) => {
      const refDisplay = match;
      // Build a normalized reference for the API: drop trailing period in book abbrev.
      const ref = match.replace(/\s+/g, ' ').trim();
      const safe = ref.replace(/"/g, '&quot;');
      return `<span class="verse-ref" data-ref="${safe}" role="button" tabindex="0">${refDisplay}</span>`;
    });
  }

  // ---------- Speech ----------
  // Use the browser's built-in speechSynthesis to read a passage aloud.
  // Free, offline, no extra dependency.
  let currentUtterance = null;
  let currentSpeakBtn = null;

  function speechAvailable() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  function pickEnglishVoice() {
    try {
      const voices = window.speechSynthesis.getVoices() || [];
      // Prefer a high-quality English voice when available
      const prefs = [
        (v) => v.lang === 'en-US' && /(Samantha|Google US English|Microsoft Aria)/i.test(v.name),
        (v) => v.lang === 'en-US',
        (v) => /^en/i.test(v.lang),
      ];
      for (const p of prefs) {
        const v = voices.find(p);
        if (v) return v;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function plainSpeechText(passage) {
    if (!passage) return '';
    return String(passage)
      .replace(/<[^>]+>/g, '')              // strip any HTML
      .replace(/\[\d+\]/g, '')                // strip verse number markers
      .replace(/\(ESV\)/gi, '')                // skip the (ESV) tag if present
      .replace(/[–—]/g, ', ')        // dashes to commas
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stopSpeech() {
    if (!speechAvailable()) return;
    try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    currentUtterance = null;
    if (currentSpeakBtn) {
      currentSpeakBtn.setAttribute('aria-pressed', 'false');
      currentSpeakBtn.classList.remove('is-playing');
      currentSpeakBtn.textContent = '🔊 Listen';
    }
  }

  function speakPassage(refTitle, passage, btn) {
    if (!speechAvailable()) {
      alert('This browser does not support spoken playback.');
      return;
    }
    // Toggle off if already playing
    if (currentSpeakBtn === btn && window.speechSynthesis.speaking) {
      stopSpeech();
      return;
    }
    stopSpeech();
    const text = `${refTitle}. ${plainSpeechText(passage)}`;
    if (!text.trim()) return;
    const utter = new SpeechSynthesisUtterance(text);
    const voice = pickEnglishVoice();
    if (voice) utter.voice = voice;
    utter.lang = (voice && voice.lang) || 'en-US';
    utter.rate = 0.92;
    utter.pitch = 1.0;
    utter.onend = () => stopSpeech();
    utter.onerror = () => stopSpeech();
    currentUtterance = utter;
    currentSpeakBtn = btn;
    if (btn) {
      btn.setAttribute('aria-pressed', 'true');
      btn.classList.add('is-playing');
      btn.textContent = '⏸ Stop';
    }
    window.speechSynthesis.speak(utter);
  }

  // ---------- Verse modal ----------
  // Options for a full-chapter fetch: every verse numbered (including the first).
  const CHAPTER_OPTS = [
    'include-headings=false',
    'include-footnotes=false',
    'include-passage-references=false',
    'include-verse-numbers=true',
    'include-first-verse-numbers=true',
    'include-passage-horizontal-lines=false',
    'include-heading-horizontal-lines=false',
    'include-short-copyright=false',
  ].join('&');

  async function fetchEsvChapter(chapterRef) {
    const cache = loadEsvCache();
    const key = 'ch|' + chapterRef;
    if (cache[key]) return cache[key];
    const url = `https://api.esv.org/v3/passage/text/?q=${encodeURIComponent(chapterRef)}&${CHAPTER_OPTS}`;
    const res = await fetch(url, { headers: { 'Authorization': `Token ${ESV_TOKEN}` } });
    if (!res.ok) throw new Error(`ESV API ${res.status}`);
    const data = await res.json();
    const passage = (Array.isArray(data.passages) ? data.passages : [])
      .map((p) => (p || '').trim()).filter(Boolean).join('\n\n');
    const out = { canonical: data.canonical || chapterRef, passage };
    cache[key] = out; saveEsvCache(cache);
    return out;
  }

  // Parse a reference like "Genesis 2:18, 22–23" into the chapter ("Genesis 2")
  // and the set of verse numbers to highlight ({18, 22, 23}).
  function parseChapterRef(ref) {
    if (!ref) return null;
    const m = ref.match(new RegExp('^\\s*(' + BOOK_PATTERN + ')\\.?\\s+(\\d+)(?::([\\d,\\s\\u2013\\u2014-]*))?'));
    if (!m) return null;
    const book = m[1].replace(/\s+/g, ' ').trim();
    const chap = m[2];
    const verses = new Set();
    if (m[3]) {
      const re = /(\d+)(?:[–—-](\d+))?/g; let mm;
      while ((mm = re.exec(m[3]))) {
        const a = parseInt(mm[1], 10);
        const b = mm[2] ? parseInt(mm[2], 10) : a;
        for (let v = a; v <= b && (v - a) < 200; v++) verses.add(v);
      }
    }
    return { chapterRef: `${book} ${chap}`, verses };
  }

  // Build chapter HTML from ESV plain text, highlighting the given verse numbers.
  function chapterHtml(passage, highlight) {
    const clean = String(passage || '').replace(/\(ESV\)\s*$/i, '').trim();
    const parts = clean.split(/\[(\d+)\]/);
    let html = '';
    if (parts[0] && parts[0].trim()) html += `<span class="ch-lead">${esc(parts[0].trim())}</span> `;
    for (let i = 1; i < parts.length; i += 2) {
      const num = parseInt(parts[i], 10);
      const txt = (parts[i + 1] || '').replace(/\s+/g, ' ').trim();
      const hl = highlight && highlight.has(num) ? ' is-highlight' : '';
      html += `<span class="ch-v${hl}" data-v="${num}"><sup class="vnum">${num}</sup>${esc(txt)} </span>`;
    }
    return html || '<p>(No passage returned.)</p>';
  }

  function ensureVerseModal() {
    let modal = document.getElementById('verseModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'verseModal';
    modal.className = 'verse-modal-overlay';
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = `
      <div class="verse-modal" role="dialog" aria-modal="true" aria-labelledby="verseModalTitle">
        <button class="verse-modal-close" aria-label="Close">&times;</button>
        <h3 id="verseModalTitle" class="verse-modal-title">—</h3>
        <div class="verse-modal-body">Loading…</div>
        <div class="verse-modal-actions">
          <button class="verse-modal-chapter" type="button">Read full chapter ›</button>
          <button class="verse-modal-listen" type="button" aria-pressed="false">🔊 Listen</button>
        </div>
        <div class="verse-modal-attribution">English Standard Version (ESV)</div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeVerseModal();
    });
    modal.querySelector('.verse-modal-close').addEventListener('click', closeVerseModal);
    modal.querySelector('.verse-modal-chapter').addEventListener('click', () => {
      if (modal.dataset.mode === 'chapter') renderVerseView(modal.dataset.ref);
      else renderChapterView(modal.dataset.ref);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal.classList.contains('show')) closeVerseModal();
    });
    return modal;
  }

  // Point the Listen button at whatever passage is currently shown.
  function wireListen(label, passage) {
    const modal = ensureVerseModal();
    const listenBtn = modal.querySelector('.verse-modal-listen');
    stopSpeech();
    listenBtn.textContent = '🔊 Listen';
    listenBtn.onclick = null;
    if (!speechAvailable()) { listenBtn.style.display = 'none'; return; }
    listenBtn.style.display = '';
    if (passage) {
      listenBtn.disabled = false;
      listenBtn.onclick = () => speakPassage(label, passage, listenBtn);
    } else {
      listenBtn.disabled = true;
    }
  }

  // Single verse / passage view (the default when a reference is tapped).
  function renderVerseView(ref) {
    const modal = ensureVerseModal();
    modal.dataset.ref = ref;
    modal.dataset.mode = 'verse';
    const titleEl = modal.querySelector('.verse-modal-title');
    const bodyEl = modal.querySelector('.verse-modal-body');
    const chapBtn = modal.querySelector('.verse-modal-chapter');
    chapBtn.style.display = parseChapterRef(ref) ? '' : 'none';
    chapBtn.textContent = 'Read full chapter ›';
    titleEl.textContent = ref;
    bodyEl.innerHTML = 'Loading…';
    stopSpeech();
    modal.querySelector('.verse-modal-listen').disabled = true;
    fetchEsv(ref).then((data) => {
      if (!modal.classList.contains('show') || modal.dataset.mode !== 'verse') return;
      titleEl.textContent = data.canonical || ref;
      const safe = esc(data.passage)
        .replace(/\[(\d+)\]/g, '<sup class="vnum">$1</sup>')
        .split(/\n\n+/).map((p) => `<p>${p.trim().replace(/\n/g, '<br/>')}</p>`).join('');
      bodyEl.innerHTML = safe || '<p>(No passage returned.)</p>';
      bodyEl.scrollTop = 0;
      wireListen(data.canonical || ref, data.passage);
    }).catch((err) => {
      bodyEl.innerHTML = `<p class="verse-modal-error">Could not fetch verse: ${esc(err.message || String(err))}</p>`;
    });
  }

  // Full-chapter view, with the originally tapped verse(s) highlighted.
  function renderChapterView(ref) {
    const modal = ensureVerseModal();
    const parsed = parseChapterRef(ref);
    if (!parsed) { renderVerseView(ref); return; }
    modal.dataset.mode = 'chapter';
    const titleEl = modal.querySelector('.verse-modal-title');
    const bodyEl = modal.querySelector('.verse-modal-body');
    const chapBtn = modal.querySelector('.verse-modal-chapter');
    chapBtn.textContent = '‹ Back to the verse';
    titleEl.textContent = parsed.chapterRef;
    bodyEl.innerHTML = 'Loading…';
    stopSpeech();
    modal.querySelector('.verse-modal-listen').disabled = true;
    fetchEsvChapter(parsed.chapterRef).then((data) => {
      if (!modal.classList.contains('show') || modal.dataset.mode !== 'chapter') return;
      titleEl.textContent = data.canonical || parsed.chapterRef;
      bodyEl.innerHTML = `<div class="chapter-body">${chapterHtml(data.passage, parsed.verses)}</div>`;
      // Scroll the first highlighted verse into view.
      const hl = bodyEl.querySelector('.ch-v.is-highlight');
      if (hl) {
        const bRect = bodyEl.getBoundingClientRect();
        const hRect = hl.getBoundingClientRect();
        bodyEl.scrollTop += (hRect.top - bRect.top) - 60;
      } else {
        bodyEl.scrollTop = 0;
      }
      wireListen(data.canonical || parsed.chapterRef, data.passage);
    }).catch((err) => {
      bodyEl.innerHTML = `<p class="verse-modal-error">Could not fetch chapter: ${esc(err.message || String(err))}</p>`;
    });
  }

  function openVerseModal(ref) {
    const modal = ensureVerseModal();
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    renderVerseView(ref);
  }

  function closeVerseModal() {
    const modal = document.getElementById('verseModal');
    if (!modal) return;
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden', 'true');
    stopSpeech();
  }

  // Delegated click handler for any .verse-ref span.
  function wireVerseClicks() {
    document.addEventListener('click', (e) => {
      const el = e.target.closest && e.target.closest('.verse-ref');
      if (!el) return;
      const ref = el.dataset.ref;
      if (ref) openVerseModal(ref);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('verse-ref')) {
        e.preventDefault();
        openVerseModal(e.target.dataset.ref);
      }
    });
  }

  // ---------- App state ----------
  let pageMeta = [];               // [{type, day?, week?, quarter?, ...}]
  let allDaysData = {};            // day# -> day object
  let allAppendices = [];          // list of appendix sections
  let dayToPageIndex = {};
  let weekToPageIndex = {};
  let quarterToPageIndex = {};
  let appendixToPageIndex = {};
  let currentPageIndex = 0;

  const POSITION_KEY = 'oneFlesh.lastPage';
  const DONE_KEY = 'oneFlesh.doneDays';
  let doneDays = new Set();

  // ---------- Helpers ----------
  function esc(s) {
    if (!s) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function md(s, opts) {
    if (!s) return '';
    opts = opts || {};
    let t = esc(s);
    t = t.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
    if (opts.linkify !== false) t = linkifyVerses(t);
    const paras = t.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
    return paras.map((p) => `<p>${p.replace(/\n/g, '<br/>')}</p>`).join('');
  }

  // Inline markdown: emphasis + verse linkify, no paragraph wrapping.
  // Used for short fragments that should sit inline (question text, source line).
  function inlineMd(s) {
    if (!s) return '';
    let t = esc(s);
    t = t.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
    t = linkifyVerses(t);
    return t;
  }

  function scriptureHtml(scripture) {
    if (!scripture) return '';
    const idx = scripture.lastIndexOf('*');
    if (idx > 0 && idx < scripture.length - 1) {
      const quote = scripture.substring(0, idx + 1);
      const ref = scripture.substring(idx + 1).trim();
      // Linkify the reference so the user can tap it to expand the ESV passage.
      const linkedRef = ref ? linkifyVerses(esc(ref)) : '';
      return `
        <div class="section-label">Scripture (ESV)</div>
        <div class="scripture-block">
          ${md(quote, { linkify: false })}
          ${linkedRef ? `<span class="scripture-ref">${linkedRef}</span>` : ''}
        </div>
      `;
    }
    return `
      <div class="section-label">Scripture (ESV)</div>
      <div class="scripture-block">${md(scripture)}</div>
    `;
  }

  // Render the word-focus block. Accepts an object describing one key word from
  // the day's scripture: { term, original, language, gloss, meaning, takeaway }.
  // Everything except `term`/`meaning` is optional, so older days without a
  // `word` field simply render nothing.
  function wordHtml(word) {
    if (!word || !word.term) return '';
    const original = word.original
      ? `<span class="word-original">${esc(word.original)}</span>` : '';
    const langGloss = [word.language, word.gloss].filter(Boolean).map(esc).join(' · ');
    const meta = langGloss ? `<div class="word-meta">${langGloss}</div>` : '';
    const meaning = word.meaning
      ? `<div class="word-meaning">${md(word.meaning)}</div>` : '';
    const related = word.related
      ? `<div class="word-related"><span class="word-related-label">Related Scripture:</span> ${md(word.related).replace(/^<p>|<\/p>$/g, '')}</div>`
      : '';
    const takeaway = word.takeaway
      ? `<div class="word-takeaway"><span class="word-takeaway-label">Take this with you:</span> ${md(word.takeaway, { linkify: false }).replace(/^<p>|<\/p>$/g, '')}</div>`
      : '';
    return `
      <div class="section-label">Word in the Text</div>
      <div class="word-block">
        <div class="word-head">
          <span class="word-term">${esc(word.term)}</span>
          ${original}
        </div>
        ${meta}
        ${meaning}
        ${related}
        ${takeaway}
      </div>
    `;
  }

  function romanize(n) {
    const map = { 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four' };
    return map[n] || n;
  }

  // ---------- Done tracking ----------
  // Each day can be marked done. We persist the set of completed day numbers
  // in localStorage so progress survives reloads and works offline.
  function loadDoneDays() {
    try {
      const raw = JSON.parse(localStorage.getItem(DONE_KEY) || '[]');
      return new Set(Array.isArray(raw) ? raw.map(Number) : []);
    } catch (e) { return new Set(); }
  }

  function saveDoneDays() {
    try { localStorage.setItem(DONE_KEY, JSON.stringify(Array.from(doneDays))); }
    catch (e) { /* quota etc — non-fatal */ }
  }

  function isDayDone(dayN) { return doneDays.has(Number(dayN)); }

  function setDayDone(dayN, done) {
    dayN = Number(dayN);
    if (done) doneDays.add(dayN); else doneDays.delete(dayN);
    saveDoneDays();
  }

  function doneCount() { return doneDays.size; }

  function firstUnfinishedDay() {
    for (let i = 1; i <= 365; i++) { if (!doneDays.has(i)) return i; }
    return null;
  }

  // ---------- Position persistence ----------
  function savePosition(idx) {
    try { localStorage.setItem(POSITION_KEY, String(idx)); } catch (e) {}
  }
  function loadPosition() {
    try {
      const v = parseInt(localStorage.getItem(POSITION_KEY), 10);
      return (isFinite(v) && v >= 0) ? v : 0;
    } catch (e) { return 0; }
  }

  // ---------- Page element builders ----------
  function buildDayElement(day) {
    const el = document.createElement('div');
    el.className = 'page day-page';
    el.dataset.dayN = String(day.day);

    const bridge = day.bridge ? `<div class="bridge-note"><strong>Bridge note.</strong> ${md(day.bridge)}</div>` : '';
    const seeAlso = day.see_also ? `<div class="see-also"><strong>See also:</strong> ${md(day.see_also)}</div>` : '';
    const done = isDayDone(day.day);
    if (done) el.classList.add('is-done');
    const doneBtn = `<button class="done-btn${done ? ' is-done' : ''}" type="button" data-day="${day.day}" aria-pressed="${done ? 'true' : 'false'}">${done ? '✓ Done' : 'Mark as done'}</button>`;

    const hasStory = day.story && day.story.trim().length > 0;
    const storySource = day.story_source
      ? `<div class="story-source">${inlineMd(day.story_source)}</div>` : '';
    const storyBlock = hasStory
      ? `<div class="section-label">A True Story</div><div class="story-block">${md(day.story)}${storySource}</div>`
      : '';
    const reflectionBlock = (day.reflection && day.reflection.trim().length > 0)
      ? `<div class="section-label">Reflection</div><div class="reading-block reflection-block">${md(day.reflection)}</div>`
      : '';
    // Questions can be plain strings (older days) or {label, text} objects so we
    // can tag a question Theological / Devotional / Missional.
    const questionsHtml = (day.questions || []).map((q) => {
      if (q && typeof q === 'object') {
        return `<li>${inlineMd(q.text || '')}</li>`;
      }
      return `<li>${md(q)}</li>`;
    }).join('');
    el.innerHTML = `
      <div class="page-inner">
        <div class="day-meta">Quarter ${romanize(day.quarter)} · Week ${day.week} · ${esc(day.week_title)}</div>
        <h1 class="day-title">Day ${day.day}. ${esc(day.title)}</h1>
        ${bridge}
        ${scriptureHtml(day.scripture)}
        ${wordHtml(day.word)}
        <div class="section-label">In the Word</div>
        <div class="reading-block">${md(day.reading)}</div>
        ${storyBlock}
        ${reflectionBlock}
        <div class="section-label">Reflect Together</div>
        <div class="questions-block">
          <ol>${questionsHtml}</ol>
        </div>
        <div class="section-label">Pray Together</div>
        <div class="prayer-block">${md(day.pray)}</div>
        ${seeAlso}
        <div class="done-row">${doneBtn}</div>
      </div>
      <div class="page-num">Day ${day.day} / 365</div>
    `;
    return el;
  }

  function buildCoverElement() {
    const el = document.createElement('div');
    el.className = 'page cover';
    el.innerHTML = `
      <h1 class="cover-title">One Flesh</h1>
      <p class="cover-sub">A 365-Day Devotional for Married Couples</p>
      <div class="cover-pillars">
        Design · Roles · Intimacy<br/>
        Communication · Forgiveness · Mission
      </div>
      <p class="cover-verse">
        Therefore a man shall leave his father and his mother and hold fast to his wife, and they shall become one flesh.
        <span class="cover-verse-ref">Genesis 2:24</span>
      </p>
    `;
    return el;
  }

  function buildAboutElement() {
    const el = document.createElement('div');
    el.className = 'page about-page';
    el.innerHTML = `
      <div class="page-inner">
        <div class="day-meta">A Word Before We Begin</div>
        <h1 class="day-title" style="border:none;">Welcome</h1>
        <div class="reading-block">
          <p>This book wasn't really our idea. We kept finding ourselves in the same conversation with other married couples, sometimes after a retreat, sometimes over a long dinner that turned serious. Someone would ask something hard about marriage, and we'd end up handing them a sentence from a book that had helped us, then another, then a third.</p>
          <p>After a while we had enough sentences for a year. So we put them in order and built this for couples we love. Most of what's here came from teachers who shaped us. They're named where they appear, marked with an asterisk, and listed in the Bibliography at the back.</p>
          <p>You are not reading this because your marriage is broken. You are reading it because every marriage, even a good one, is being slowly forged. The fire is not your enemy. It is the friend of the gold.</p>
          <p style="text-align:right; font-style:italic; margin-top:1.5rem;">&mdash; Ian and Heidi</p>
        </div>
      </div>
      <div class="page-num">ii</div>
    `;
    return el;
  }

  function buildQuarterDivider(qNum, qTitle) {
    const el = document.createElement('div');
    el.className = 'page divider';
    const blurbs = {
      1: 'Foundations. Marriage is God\'s idea. Covenant rather than contract. The husband\'s sacrificial love. The wife\'s trusting strength. The picture of Christ and his church.',
      2: 'Sex, affection, the five love languages. Communion of body, soul, and spirit. The Song of Solomon. The bedroom begins in the kitchen.',
      3: 'The tongue. The listening loop. Fair fighting. Repentance as the heartbeat of a healthy marriage. The anchor cut.',
      4: 'The testimony. The marriage as a sermon. Raising children, hospitality, blessing the church and the world. The wedding supper of the Lamb.'
    };
    el.innerHTML = `
      <div class="divider-eyebrow">Quarter ${romanize(qNum)}</div>
      <h2 class="divider-title">${esc(qTitle)}</h2>
      <div class="divider-rule"></div>
      <p class="divider-blurb">${esc(blurbs[qNum] || '')}</p>
    `;
    return el;
  }

  // ---------- Appendix markdown renderer ----------
  // Handles paragraphs, simple unordered lists, simple ordered lists, and
  // pipe-style tables. Italics are converted, verse references are linkified.
  function renderAppendixBody(src) {
    if (!src) return '';
    const lines = src.split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      // Blank line
      if (!line.trim()) { i++; continue; }
      // Heading (### or ####)
      if (/^####\s+/.test(line)) {
        out.push(`<h4>${escMd(line.replace(/^####\s+/, ''))}</h4>`);
        i++; continue;
      }
      if (/^###\s+/.test(line)) {
        out.push(`<h3>${escMd(line.replace(/^###\s+/, ''))}</h3>`);
        i++; continue;
      }
      // Table
      if (line.includes('|') && i + 1 < lines.length && /^\|\s*[-:]+/.test(lines[i + 1].replace(/\s/g, ''))) {
        const headerCells = parseRow(line);
        // Skip separator
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim().startsWith('|')) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        let html = '<table class="appendix-table"><thead><tr>';
        headerCells.forEach((c) => { html += `<th>${escMd(c)}</th>`; });
        html += '</tr></thead><tbody>';
        rows.forEach((r) => {
          html += '<tr>';
          r.forEach((c) => { html += `<td>${escMd(c)}</td>`; });
          html += '</tr>';
        });
        html += '</tbody></table>';
        out.push(html);
        continue;
      }
      // Unordered list (one or more lines starting with - )
      if (/^-\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^-\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^-\s+/, ''));
          i++;
        }
        out.push('<ul>' + items.map((it) => `<li>${escMd(it)}</li>`).join('') + '</ul>');
        continue;
      }
      // Ordered list
      if (/^\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\d+\.\s+/, ''));
          i++;
        }
        out.push('<ol>' + items.map((it) => `<li>${escMd(it)}</li>`).join('') + '</ol>');
        continue;
      }
      // Paragraph: consume until a blank line
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^#/.test(lines[i]) && !/^[-*]\s/.test(lines[i]) && !/^\d+\.\s/.test(lines[i]) && !lines[i].includes('|')) {
        para.push(lines[i]);
        i++;
      }
      if (para.length) {
        out.push(`<p>${escMd(para.join(' '))}</p>`);
      }
    }
    return out.join('\n');
  }

  function parseRow(line) {
    // Strip leading/trailing | and split
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((c) => c.trim());
  }

  // Markdown-ish inline escape + emphasis + verse linkify (used inside appendix body)
  function escMd(s) {
    let t = esc(s);
    t = t.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
    t = linkifyVerses(t);
    return t;
  }

  function buildAppendixElement(meta) {
    const ap = allAppendices[meta.appendixIndex];
    if (!ap) {
      const el = document.createElement('div');
      el.className = 'page';
      el.innerHTML = '<div class="page-inner"><p>Appendix not found.</p></div>';
      return el;
    }
    const el = document.createElement('div');
    el.className = 'page appendix-page';
    el.innerHTML = `
      <div class="page-inner">
        <div class="day-meta">Appendix</div>
        <h1 class="day-title">${esc(ap.title)}</h1>
        <div class="reading-block appendix-body">${renderAppendixBody(ap.body)}</div>
      </div>
      <div class="page-num">${esc(ap.title.split('.')[0])}</div>
    `;
    return el;
  }

  function buildBackCoverElement() {
    const el = document.createElement('div');
    el.className = 'page cover';
    el.innerHTML = `
      <h1 class="cover-title" style="font-size: clamp(1.6rem, 5vw, 2.4rem);">The End is a Beginning</h1>
      <p class="cover-sub" style="margin-bottom: 1rem;">What God has joined together, let not man separate.</p>
      <div class="cover-pillars" style="margin-bottom: 1.5rem;">Mark 10:9</div>
      <p class="cover-verse">Until Christ comes or calls you home, you are his, and you are each other's. The covenant holds.</p>
    `;
    return el;
  }

  function buildPageForIndex(idx) {
    const meta = pageMeta[idx];
    if (!meta) return null;
    switch (meta.type) {
      case 'cover':   return buildCoverElement();
      case 'about':   return buildAboutElement();
      case 'quarter': return buildQuarterDivider(meta.quarter, meta.quarter_title);
      case 'day':     return buildDayElement(allDaysData[meta.day]);
      case 'appendix': return buildAppendixElement(meta);
      case 'back':    return buildBackCoverElement();
      default: {
        const el = document.createElement('div');
        el.className = 'page';
        return el;
      }
    }
  }

  // ---------- Meta build (cheap; no DOM yet) ----------
  function buildMeta(content) {
    pageMeta = [];
    allDaysData = {};
    allAppendices = [];
    dayToPageIndex = {};
    weekToPageIndex = {};
    quarterToPageIndex = {};
    appendixToPageIndex = {};

    pageMeta.push({ type: 'cover' });
    pageMeta.push({ type: 'about' });

    let lastQuarter = -1;
    content.days.forEach((day) => {
      allDaysData[day.day] = day;
      if (day.quarter !== lastQuarter) {
        lastQuarter = day.quarter;
        quarterToPageIndex[day.quarter] = pageMeta.length;
        pageMeta.push({ type: 'quarter', quarter: day.quarter, quarter_title: day.quarter_title });
      }
      if (!(day.week in weekToPageIndex)) {
        weekToPageIndex[day.week] = pageMeta.length;
      }
      dayToPageIndex[day.day] = pageMeta.length;
      pageMeta.push({ type: 'day', day: day.day, week: day.week, quarter: day.quarter });
    });

    // Appendix pages, one page per appendix section
    if (Array.isArray(content.appendices)) {
      allAppendices = content.appendices;
      content.appendices.forEach((ap, idx) => {
        appendixToPageIndex[idx] = pageMeta.length;
        pageMeta.push({ type: 'appendix', appendixIndex: idx, title: ap.title });
      });
    }

    pageMeta.push({ type: 'back' });
  }

  // ---------- Drawer (table of contents) ----------
  function buildDrawer(content) {
    const quarterList = $('#quarterList');
    const weekList = $('#weekList');
    if (!quarterList || !weekList) return;
    quarterList.innerHTML = '';
    weekList.innerHTML = '';

    const quartersSeen = {};
    content.days.forEach((d) => { if (!(d.quarter in quartersSeen)) quartersSeen[d.quarter] = d.quarter_title; });
    Object.entries(quartersSeen).forEach(([qNum, qTitle]) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.innerHTML = `<span class="num">Q${qNum}</span><span>${esc(qTitle)}</span>`;
      btn.addEventListener('click', () => {
        const pageIdx = quarterToPageIndex[parseInt(qNum)];
        if (pageIdx != null) goToPage(pageIdx);
        closeDrawer();
      });
      li.appendChild(btn);
      quarterList.appendChild(li);
    });

    const weeksSeen = {};
    content.days.forEach((d) => { if (!(d.week in weeksSeen)) weeksSeen[d.week] = d.week_title; });
    Object.entries(weeksSeen).forEach(([wNum, wTitle]) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.innerHTML = `<span class="num">W${wNum}</span><span>${esc(wTitle)}</span>`;
      btn.addEventListener('click', () => {
        const pageIdx = weekToPageIndex[parseInt(wNum)];
        if (pageIdx != null) goToPage(pageIdx);
        closeDrawer();
      });
      li.appendChild(btn);
      weekList.appendChild(li);
    });

    // Build appendix list (rendered inside #appendixList if present, else appended to drawer)
    const appendixList = document.getElementById('appendixList');
    if (appendixList && Array.isArray(content.appendices)) {
      appendixList.innerHTML = '';
      content.appendices.forEach((ap, idx) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        // Short label: "A. A Note on Sources"
        const shortTitle = ap.title.replace(/^APPENDIX\s+/, '').replace(/^\s*/, '');
        const num = ap.title.startsWith('BIBLIOGRAPHY') ? 'Bib' : (ap.title.match(/APPENDIX\s+([A-Z])/) || [])[1] || '*';
        btn.innerHTML = `<span class="num">${num}</span><span>${esc(shortTitle)}</span>`;
        btn.addEventListener('click', () => {
          const pageIdx = appendixToPageIndex[idx];
          if (pageIdx != null) goToPage(pageIdx);
          closeDrawer();
        });
        li.appendChild(btn);
        appendixList.appendChild(li);
      });
    }
  }

  function openDrawer() {
    $('#drawer').classList.add('open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    $('#drawerScrim').classList.add('show');
  }
  function closeDrawer() {
    $('#drawer').classList.remove('open');
    $('#drawer').setAttribute('aria-hidden', 'true');
    $('#drawerScrim').classList.remove('show');
  }

  // ---------- Page indicator ----------
  function updatePageIndicator(currentIndex) {
    const indicator = $('#pageIndicator');
    if (!indicator) return;
    const meta = pageMeta[currentIndex];
    if (!meta) { indicator.textContent = `${currentIndex + 1} / ${pageMeta.length}`; return; }
    if (meta.type === 'day') {
      indicator.textContent = `Day ${meta.day} / 365${isDayDone(meta.day) ? ' · ✓' : ''}`;
    } else if (meta.type === 'quarter') indicator.textContent = `Quarter ${romanize(meta.quarter)}`;
    else if (meta.type === 'cover') indicator.textContent = 'Cover';
    else if (meta.type === 'about') indicator.textContent = 'Welcome';
    else if (meta.type === 'appendix') indicator.textContent = (meta.title || 'Appendix').replace(/^APPENDIX\s+/, '');
    else if (meta.type === 'back')  indicator.textContent = 'End';
    else indicator.textContent = `${currentIndex + 1} / ${pageMeta.length}`;
  }

  // ---------- The pager itself ----------
  function goToPage(idx, opts) {
    opts = opts || {};
    if (idx < 0) idx = 0;
    if (idx >= pageMeta.length) idx = pageMeta.length - 1;
    if (idx === currentPageIndex && !opts.force) return;
    currentPageIndex = idx;
    renderPage(idx);
    updatePageIndicator(idx);
    savePosition(idx);
  }

  function flipNext() { goToPage(currentPageIndex + 1); }
  function flipPrev() { goToPage(currentPageIndex - 1); }

  function renderPage(idx /*, direction, instant */) {
    const bookEl = $('#book');
    if (!bookEl) return;
    const newEl = buildPageForIndex(idx);
    if (!newEl) return;
    // Instant swap. The CSS pageIn animation gives a tiny fade so it doesn't
    // feel jarring, but the layout/scroll is ready the same frame.
    bookEl.replaceChildren(newEl);
    // Reset scroll so the new page starts at the top.
    newEl.scrollTop = 0;
  }

  // ---------- Progress display ----------
  function refreshProgress() {
    const status = $('#progressStatus');
    if (status) {
      const c = doneCount();
      const next = firstUnfinishedDay();
      status.textContent = next
        ? `${c} of 365 marked done. Next up: Day ${next}.`
        : `All 365 days marked done. Well done.`;
    }
  }

  // ---------- Swipe support ----------
  function wireSwipe() {
    const area = $('#bookContainer');
    if (!area) return;
    let startX = 0, startY = 0, startT = 0, tracking = false, axis = null;
    const THRESH = 50;       // px to qualify as a swipe
    const RATIO  = 1.4;      // horizontal must dominate vertical by this much
    const TIME_MAX = 800;

    area.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) { tracking = false; return; }
      tracking = true;
      axis = null;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startT = Date.now();
    }, { passive: true });

    area.addEventListener('touchmove', (e) => {
      if (!tracking) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (axis === null && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
        axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      }
    }, { passive: true });

    area.addEventListener('touchend', (e) => {
      if (!tracking) return;
      tracking = false;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      const dt = Date.now() - startT;
      if (dt > TIME_MAX) return;
      if (axis !== 'x') return;
      if (Math.abs(dx) < THRESH) return;
      if (Math.abs(dx) < Math.abs(dy) * RATIO) return;
      if (dx < 0) flipNext();
      else flipPrev();
    });
  }

  // ---------- Error UI ----------
  function showError(message, detail) {
    console.error('Boot failed:', message, detail);
    const splash = $('#splash');
    if (!splash) return;
    splash.innerHTML = `
      <div class="splash-inner">
        <h1 class="splash-title">One Flesh</h1>
        <p class="splash-sub" style="color:#f5ecd9; opacity:0.85;">Could not open the book.</p>
        <p class="splash-loading" style="font-size:0.8rem; color:#e8b39d; max-width:340px; margin:1.2rem auto;">${esc(message)}</p>
        ${detail ? `<p class="splash-loading" style="font-size:0.7rem; color:#c9a76a; max-width:380px; margin:0.5rem auto;">${esc(detail)}</p>` : ''}
        <button onclick="location.reload()" style="margin-top:1.5rem; padding:0.6rem 1.5rem; background:#c9a76a; color:#1a120a; border:none; border-radius:6px; font-family:'Inter', sans-serif; font-size:0.9rem; cursor:pointer; font-weight:600;">Reload</button>
      </div>`;
    splash.classList.remove('hidden');
  }

  // ---------- Content load ----------
  async function loadContent() {
    if (location.protocol === 'file:') {
      throw new Error("Cannot load content.json over file:// protocol. Please run a local server. Open Terminal and run: cd ~/Documents/Projects/Camp/web && ./start.sh");
    }
    const response = await fetch('./content.json');
    if (!response.ok) throw new Error(`Could not fetch content.json (HTTP ${response.status}).`);
    const data = await response.json();
    if (!data || !Array.isArray(data.days) || data.days.length === 0) {
      throw new Error('content.json is missing the days array or it is empty.');
    }
    return data;
  }

  // ---------- Boot ----------
  async function boot() {
    try {
      // Load completion state before first paint so done marks show immediately.
      doneDays = loadDoneDays();

      const content = await loadContent();
      buildMeta(content);
      buildDrawer(content);

      // First render — go straight to wherever the user left off.
      const startIdx = loadPosition();
      currentPageIndex = Math.min(Math.max(startIdx, 0), pageMeta.length - 1);
      renderPage(currentPageIndex);
      updatePageIndicator(currentPageIndex);

      // Wire navigation.
      $('#prevBtn').addEventListener('click', flipPrev);
      $('#nextBtn').addEventListener('click', flipNext);
      $('#menuBtn').addEventListener('click', openDrawer);
      $('#closeDrawer').addEventListener('click', closeDrawer);
      $('#drawerScrim').addEventListener('click', closeDrawer);

      // Day jump.
      const dayInput = $('#dayInput');
      const goBtn = $('#goBtn');
      const doJump = () => {
        const v = parseInt(dayInput.value, 10);
        if (v >= 1 && v <= 365 && dayToPageIndex[v] != null) {
          goToPage(dayToPageIndex[v]);
          dayInput.value = '';
          closeDrawer();
        }
      };
      goBtn.addEventListener('click', doJump);
      dayInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJump(); });

      // Progress controls.
      const jumpUnfinishedBtn = $('#jumpUnfinishedBtn');
      if (jumpUnfinishedBtn) jumpUnfinishedBtn.addEventListener('click', () => {
        const d = firstUnfinishedDay();
        if (d && dayToPageIndex[d] != null) { goToPage(dayToPageIndex[d]); closeDrawer(); }
      });
      const resetProgressBtn = $('#resetProgressBtn');
      if (resetProgressBtn) resetProgressBtn.addEventListener('click', () => {
        if (!confirm('Clear all "done" marks? This cannot be undone.')) return;
        doneDays = new Set();
        saveDoneDays();
        refreshProgress();
        renderPage(currentPageIndex);
        updatePageIndicator(currentPageIndex);
      });

      // Mark-as-done toggle. Delegated because day pages are rebuilt on each render.
      document.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('.done-btn');
        if (!btn) return;
        const dayN = Number(btn.dataset.day);
        const nowDone = !isDayDone(dayN);
        setDayDone(dayN, nowDone);
        btn.classList.toggle('is-done', nowDone);
        btn.setAttribute('aria-pressed', nowDone ? 'true' : 'false');
        btn.textContent = nowDone ? '✓ Done' : 'Mark as done';
        const page = btn.closest('.day-page');
        if (page) page.classList.toggle('is-done', nowDone);
        updatePageIndicator(currentPageIndex);
        refreshProgress();
      });

      refreshProgress();

      // Swipe.
      wireSwipe();

      // Verse modal click handlers.
      wireVerseClicks();
      ensureVerseModal();

      // Keyboard.
      document.addEventListener('keydown', (e) => {
        if (e.target && e.target.tagName === 'INPUT') return;
        if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { flipNext(); e.preventDefault(); }
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { flipPrev(); e.preventDefault(); }
        else if (e.key === 'Home') { goToPage(0); }
        else if (e.key === 'End')  { goToPage(pageMeta.length - 1); }
        else if (e.key === 'Escape') { closeDrawer(); }
      });

      // Hide splash immediately — no library to wait on.
      requestAnimationFrame(() => { $('#splash').classList.add('hidden'); });
    } catch (err) {
      showError(err && err.message ? err.message : String(err),
                err && err.stack ? err.stack.split('\n')[0] : '');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
