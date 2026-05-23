// One Flesh PWA — fast native pager
// Loads content.json, builds page metadata, renders ONE page at a time with
// CSS slide transitions. No external library. Works fully offline.

(function () {
  'use strict';

  // ---------- Service worker ----------
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js').then((reg) => {
        // If a new version is waiting, activate it on the next load.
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
      }).catch((err) => console.warn('SW registration failed:', err));
    });
  }

  const $ = (sel) => document.querySelector(sel);

  // ---------- App state ----------
  let pageMeta = [];               // [{type, day?, week?, quarter?, ...}]
  let allDaysData = {};            // day# -> day object
  let dayToPageIndex = {};
  let weekToPageIndex = {};
  let quarterToPageIndex = {};
  let currentPageIndex = 0;
  let isAnimating = false;

  const POSITION_KEY = 'oneFlesh.lastPage';
  const START_DATE_KEY = 'oneFlesh.startDate';
  let startDate = null;

  // ---------- Helpers ----------
  function esc(s) {
    if (!s) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function md(s) {
    if (!s) return '';
    let t = esc(s);
    t = t.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
    const paras = t.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
    return paras.map((p) => `<p>${p.replace(/\n/g, '<br/>')}</p>`).join('');
  }

  function scriptureHtml(scripture) {
    if (!scripture) return '';
    const idx = scripture.lastIndexOf('*');
    if (idx > 0 && idx < scripture.length - 1) {
      const quote = scripture.substring(0, idx + 1);
      const ref = scripture.substring(idx + 1).trim();
      return `
        <div class="section-label">Scripture (ESV)</div>
        <div class="scripture-block">
          ${md(quote)}
          ${ref ? `<span class="scripture-ref">${esc(ref)}</span>` : ''}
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

    el.innerHTML = `
      <div class="page-inner">
        ${dateLine}
        <div class="day-meta">Quarter ${romanize(day.quarter)} · Week ${day.week} · ${esc(day.week_title)}</div>
        <h1 class="day-title">Day ${day.day}. ${esc(day.title)}</h1>
        ${bridge}
        ${scriptureHtml(day.scripture)}
        <div class="section-label">Reading</div>
        <div class="reading-block">${md(day.reading)}</div>
        <div class="section-label">Story</div>
        <div class="story-block">${md(day.story)}</div>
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
        <div class="day-meta">A Word Before Beginning</div>
        <h1 class="day-title" style="border:none;">Welcome</h1>
        <div class="reading-block">
          <p>This is a year of short daily readings for husbands and wives. Five movements a day. Read it together when you can. When you cannot, read it apart and bring what struck you back to the table later. The goal is not to finish the reading. The goal is to keep talking, and to keep building.</p>
          <p>Each day has the same five movements. Scripture, Reading, Story, Reflect Together, Pray Together. Some weeks include a sixth movement, the One Flesh Practice, a weekly exercise from the framework.</p>
          <p>You are not reading this because your marriage is broken. You are reading it because every marriage, even a good one, is being slowly forged. The fire is not your enemy. The fire is the friend of the gold.</p>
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
    dayToPageIndex = {};
    weekToPageIndex = {};
    quarterToPageIndex = {};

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
    else if (meta.type === 'back')  indicator.textContent = 'End';
    else indicator.textContent = `${currentIndex + 1} / ${pageMeta.length}`;
  }

  // ---------- The pager itself ----------
  function goToPage(idx, opts) {
    opts = opts || {};
    if (idx < 0) idx = 0;
    if (idx >= pageMeta.length) idx = pageMeta.length - 1;
    if (idx === currentPageIndex && !opts.force) return;
    const direction = idx > currentPageIndex ? 1 : (idx < currentPageIndex ? -1 : 0);
    currentPageIndex = idx;
    renderPage(idx, direction, opts.instant);
    updatePageIndicator(idx);
    savePosition(idx);
  }

  function flipNext() { goToPage(currentPageIndex + 1); }
  function flipPrev() { goToPage(currentPageIndex - 1); }

  function renderPage(idx, direction, instant) {
    const bookEl = $('#book');
    if (!bookEl) return;
    const newEl = buildPageForIndex(idx);
    if (!newEl) return;

    if (instant || direction === 0) {
      bookEl.innerHTML = '';
      bookEl.appendChild(newEl);
      isAnimating = false;
      return;
    }

    // Slide animation: outgoing page slides off, new page slides in.
    isAnimating = true;
    const oldEl = bookEl.firstElementChild;
    newEl.classList.add(direction > 0 ? 'slide-enter-right' : 'slide-enter-left');
    bookEl.appendChild(newEl);

    // Force reflow so the start transform applies before transition.
    void newEl.offsetWidth;

    if (oldEl) {
      oldEl.classList.add(direction > 0 ? 'slide-exit-left' : 'slide-exit-right');
    }
    requestAnimationFrame(() => {
      newEl.classList.add('slide-active');
    });

    const cleanup = () => {
      if (oldEl && oldEl.parentNode) oldEl.parentNode.removeChild(oldEl);
      newEl.classList.remove('slide-enter-right', 'slide-enter-left', 'slide-active');
      isAnimating = false;
    };

    // Fallback in case transitionend doesn't fire.
    let done = false;
    const onDone = () => { if (!done) { done = true; cleanup(); } };
    newEl.addEventListener('transitionend', onDone, { once: true });
    setTimeout(onDone, 360);
  }

  // ---------- Refresh date displays after start date changes ----------
  function refreshDateDisplay() {
    // Re-render the current page so today's date line appears/disappears.
    if (pageMeta.length) renderPage(currentPageIndex, 0, true);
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
      renderPage(currentPageIndex, 0, true);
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
