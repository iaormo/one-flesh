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
          <button class="verse-modal-listen" type="button" aria-pressed="false">🔊 Listen</button>
        </div>
        <div class="verse-modal-attribution">English Standard Version (ESV)</div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeVerseModal();
    });
    modal.querySelector('.verse-modal-close').addEventListener('click', closeVerseModal);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal.classList.contains('show')) closeVerseModal();
    });
    return modal;
  }

  function openVerseModal(ref) {
    const modal = ensureVerseModal();
    const titleEl = modal.querySelector('.verse-modal-title');
    const bodyEl = modal.querySelector('.verse-modal-body');
    const listenBtn = modal.querySelector('.verse-modal-listen');
    // Reset Listen button (any prior speech is canceled when we open)
    stopSpeech();
    listenBtn.disabled = true;
    listenBtn.textContent = '🔊 Listen';
    listenBtn.onclick = null;
    titleEl.textContent = ref;
    bodyEl.textContent = 'Loading…';
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    fetchEsv(ref).then((data) => {
      if (!modal.classList.contains('show')) return;
      titleEl.textContent = data.canonical || ref;
      // Convert plain-text passage to simple HTML: paragraphs + verse-number markers.
      const safe = esc(data.passage)
        .replace(/\[(\d+)\]/g, '<sup class="vnum">$1</sup>')
        .split(/\n\n+/).map((p) => `<p>${p.trim().replace(/\n/g, '<br/>')}</p>`).join('');
      bodyEl.innerHTML = safe || '<p>(No passage returned.)</p>';
      // Wire the Listen button now that we have a passage
      if (data.passage && speechAvailable()) {
        listenBtn.disabled = false;
        listenBtn.onclick = () => speakPassage(data.canonical || ref, data.passage, listenBtn);
      } else if (!speechAvailable()) {
        listenBtn.style.display = 'none';
      }
    }).catch((err) => {
      bodyEl.innerHTML = `<p class="verse-modal-error">Could not fetch verse: ${esc(err.message || String(err))}</p>`;
    });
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
  const START_DATE_KEY = 'oneFlesh.startDate';
  let startDate = null;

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

  function romanize(n) {
    const map = { 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four' };
    return map[n] || n;
  }

  // ---------- Date logic ----------
  function loadStartDate() {
    try {
      const stored = localStorage.getItem(START_DATE_KEY);
      if (!stored) return null;
      const d = new Date(stored + 'T00:00:00');
      return isNaN(d.getTime()) ? null : d;
    } catch (e) { return null; }
  }

  function saveStartDate(dateStr) {
    try {
      if (dateStr) localStorage.setItem(START_DATE_KEY, dateStr);
      else localStorage.removeItem(START_DATE_KEY);
    } catch (e) { /* ignore */ }
  }

  function dateForDay(dayN) {
    if (!startDate) return null;
    const d = new Date(startDate.getTime());
    d.setDate(d.getDate() + (dayN - 1));
    return d;
  }

  function formatDate(d, opts) {
    if (!d) return '';
    const options = opts || { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' };
    try { return d.toLocaleDateString(undefined, options); }
    catch (e) { return d.toDateString(); }
  }

  function formatDateShort(d) {
    if (!d) return '';
    return formatDate(d, { month: 'short', day: 'numeric' });
  }

  function isSameDay(a, b) {
    return a && b && a.getFullYear() === b.getFullYear() &&
           a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function todayDayNumber() {
    if (!startDate) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(startDate.getTime());
    start.setHours(0, 0, 0, 0);
    const diff = Math.floor((today - start) / (1000 * 60 * 60 * 24));
    const dayN = diff + 1;
    if (dayN < 1 || dayN > 365) return null;
    return dayN;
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
    const calD = dateForDay(day.day);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const isToday = calD && isSameDay(calD, today);
    const dateLine = calD
      ? `<div class="day-date${isToday ? ' is-today' : ''}">${formatDate(calD)}</div>`
      : '';

    const hasStory = day.story && day.story.trim().length > 0;
    const storyBlock = hasStory
      ? `<div class="section-label">Story</div><div class="story-block">${md(day.story)}</div>`
      : '';
    el.innerHTML = `
      <div class="page-inner">
        ${dateLine}
        <div class="day-meta">Quarter ${romanize(day.quarter)} · Week ${day.week} · ${esc(day.week_title)}</div>
        <h1 class="day-title">Day ${day.day}. ${esc(day.title)}</h1>
        ${bridge}
        ${scriptureHtml(day.scripture)}
        <div class="section-label">Reading</div>
        <div class="reading-block">${md(day.reading)}</div>
        ${storyBlock}
        <div class="section-label">Reflect Together</div>
        <div class="questions-block">
          <ol>${(day.questions || []).map((q) => `<li>${md(q)}</li>`).join('')}</ol>
        </div>
        <div class="section-label">Pray Together</div>
        <div class="prayer-block">${md(day.pray)}</div>
        ${seeAlso}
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
      const d = dateForDay(meta.day);
      indicator.textContent = d ? `${formatDateShort(d)} · Day ${meta.day}` : `Day ${meta.day} / 365`;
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

  // ---------- Refresh date displays after start date changes ----------
  function refreshDateDisplay() {
    // Re-render the current page so today's date line appears/disappears.
    if (pageMeta.length) renderPage(currentPageIndex);
    updatePageIndicator(currentPageIndex);

    const status = $('#startDateStatus');
    const todayLink = $('#todayReading');
    if (startDate) {
      if (status) status.textContent = `Started ${formatDate(startDate)}. Day numbers map to calendar dates.`;
      const todayN = todayDayNumber();
      if (todayLink) {
        if (todayN) {
          todayLink.textContent = `is Day ${todayN}. Tap to jump.`;
          todayLink.style.cursor = 'pointer';
          todayLink.style.textDecoration = 'underline';
          todayLink.style.color = 'var(--accent)';
          todayLink.onclick = () => {
            if (dayToPageIndex[todayN] != null) {
              goToPage(dayToPageIndex[todayN]);
              closeDrawer();
            }
          };
        } else {
          todayLink.textContent = 'is outside the year window.';
          todayLink.style.cursor = 'default';
          todayLink.style.textDecoration = 'none';
          todayLink.onclick = null;
        }
      }
    } else {
      if (status) status.textContent = 'No start date set. Days display as Day numbers.';
      if (todayLink) {
        todayLink.textContent = '—';
        todayLink.style.cursor = 'default';
        todayLink.style.textDecoration = 'none';
        todayLink.onclick = null;
      }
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
      // Load start date BEFORE first paint so day pages show the calendar line.
      startDate = loadStartDate();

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

      // Start-date controls.
      const startDateInput = $('#startDateInput');
      const setStartBtn = $('#setStartBtn');
      const clearStartBtn = $('#clearStartBtn');
      if (startDate && startDateInput) {
        const y = startDate.getFullYear();
        const m = String(startDate.getMonth() + 1).padStart(2, '0');
        const d = String(startDate.getDate()).padStart(2, '0');
        startDateInput.value = `${y}-${m}-${d}`;
      }
      if (setStartBtn) setStartBtn.addEventListener('click', () => {
        const val = startDateInput.value;
        if (!val) return;
        startDate = new Date(val + 'T00:00:00');
        saveStartDate(val);
        refreshDateDisplay();
      });
      if (clearStartBtn) clearStartBtn.addEventListener('click', () => {
        startDate = null;
        saveStartDate(null);
        if (startDateInput) startDateInput.value = '';
        refreshDateDisplay();
      });
      refreshDateDisplay();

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
