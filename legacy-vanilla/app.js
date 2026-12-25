let D, cat = 'All', tag = '', favOnly = false, doneOnly = false;
const $ = s => document.querySelector(s);
const store = (k, v) => v === undefined
  ? JSON.parse(localStorage.getItem(k) || 'null')
  : localStorage.setItem(k, JSON.stringify(v));
/* ----- local profiles (per-person pantry/favs/done/ratings/photos) -----
   NOTE: profiles live in this browser's localStorage only. Real cloud logins
   need a database + auth service connected (see README: Neon via Vercel
   Marketplace is already installed on the project; a database resource +
   env vars + auth must be enabled by Sabrina). Nothing here is secure auth. */
const EMOJIS = ['🍰','🧁','🍪','🥐','🍮','🍩','🎂','🥧'];
let DB = store('bakingProfilesV1');
if (!DB || !DB.profiles?.length) {
  DB = {activeId: 'p1', profiles: [{id:'p1', name:'Sabrina', emoji:'🍰',
    pantry: store('pantry') || [], favs: store('favs') || [],
    done:{}, ratings:{}, photos:{}}]};
}
const me = () => DB.profiles.find(p => p.id === DB.activeId) || DB.profiles[0];
function saveDB() {
  try { store('bakingProfilesV1', DB); }
  catch(e) { alert('Storage full — delete some bake photos to free space.'); }
  pantry = new Set(me().pantry); favs = new Set(me().favs);
  const b = $('#profileBtn'); if (b) b.textContent = `${me().emoji} ${me().name}`;
}
let pantry = new Set(me().pantry), favs = new Set(me().favs);
const avgRating = id => {
  const rs = DB.profiles.map(p => p.ratings[id]?.stars).filter(Boolean);
  return rs.length ? {avg: rs.reduce((a,b)=>a+b,0)/rs.length, n: rs.length} : null;
};
const starsStr = n => '★'.repeat(Math.round(n)) + '☆'.repeat(5-Math.round(n));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const CAT_EMOJI = {tiramisu:'🍮', cookies:'🍪', cakes:'🍰', breads:'🍞', techniques:'🧁', savory:'🥐'};
const catLabel = c => c === 'All' ? 'All recipes' : c[0].toUpperCase() + c.slice(1);

Promise.all(['/data-a.json', '/data-b.json'].map(u => fetch(u).then(r => r.json())))
  .then(([a, b]) => {
    D = {recipes: [...a.recipes, ...b.recipes], ideas: b.ideas, pantry: b.pantry};
    if (!me().pantry.length && D.pantry?.length) { me().pantry=[...D.pantry]; saveDB(); }
    init();
  });

function missing(r) {
  return (r.ingredients || []).filter(i =>
    ![...pantry].some(p => i.toLowerCase().includes(p) || p.includes(i.toLowerCase())));
}

function init() {
  $('#sub').textContent = `${D.recipes.length} saved recipes — tiramisus, brown butter cookies, cakes & more. Tap any card for the full recipe, check your pantry, or let fate pick today's bake.`;
  const cats = ['All', ...new Set(D.recipes.map(r => r.category))];
  $('#cats').innerHTML = cats.map(c => {
    const n = c === 'All' ? D.recipes.length : D.recipes.filter(r => r.category === c).length;
    return `<button data-c="${esc(c)}" class="${c === cat ? 'on' : ''}">${CAT_EMOJI[c] ? CAT_EMOJI[c] + ' ' : ''}${esc(catLabel(c))}<span class="n">${n}</span></button>`;
  }).join('');
  const tags = [...new Set(D.recipes.flatMap(r => r.tags || []))].slice(0, 24);
  $('#tags').innerHTML = tags.map(t =>
    `<button data-t="${esc(t)}" class="${t === tag ? 'on' : ''}">${esc(t)}</button>`).join('');
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { cat = b.dataset.c; init(); });
  document.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { tag = tag === b.dataset.t ? '' : b.dataset.t; init(); });
  render(); renderIdeas();
}

function groups(list) {
  const m = new Map();
  list.forEach(r => { const k = r.groupLabel || r.title; if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
  return [...m.values()];
}

function needPill(r) {
  const m = missing(r);
  return m.length
    ? `<p class="need">Need: ${esc(m.slice(0, 4).join(', '))}${m.length > 4 ? ` +${m.length - 4} more` : ''}</p>`
    : `<p class="need ok">✓ Can make now</p>`;
}

function render() {
  const q = $('#q').value.toLowerCase();
  const list = D.recipes.filter(r =>
    (cat === 'All' || r.category === cat) &&
    (!tag || (r.tags || []).includes(tag)) &&
    (!favOnly || favs.has(r.id)) && (!doneOnly || me().done[r.id]) &&
    JSON.stringify(r).toLowerCase().includes(q));
  const gs = groups(list);
  $('#count').textContent = gs.length
    ? `${gs.length} recipe${gs.length === 1 ? '' : 's'}${cat !== 'All' ? ' · ' + catLabel(cat) : ''}${tag ? ' · ' + tag : ''}${favOnly ? ' · favorites' : ''}`
    : '';
  $('#grid').innerHTML = gs.map(g => {
    const r = g[0];
    return `<article class="card" onclick="openRecipe(${r.id})">
      <div class="media${r.embedUrl ? '' : ' noembed'}">
        <span class="badge">${r.featured ? '⭐ Featured' : esc(catLabel(r.category))}</span>
        ${g.length > 1 ? `<span class="badge versions">${g.length} versions</span>` : ''}
        ${me().done[r.id] ? `<span class="badge done-badge">✓ Done</span>` : ''}
        ${r.embedUrl
          ? `<iframe loading="lazy" src="${esc(r.embedUrl)}" title="${esc(r.title)}"></iframe>`
          : `<span>${CAT_EMOJI[r.category] || '🍰'}</span>`}
      </div>
      <div class="body">
        <h3>${esc(r.title)}</h3>
        <div class="meta">${esc(r.creator)}${r.timeText ? ' · ' + esc(r.timeText) : ''}</div>
        <p class="summary">${esc(r.summary || '')}</p>
        ${avgRating(r.id) ? `<div class="stars">${starsStr(avgRating(r.id).avg)} <span class="who">${avgRating(r.id).avg.toFixed(1)} · ${avgRating(r.id).n} review${avgRating(r.id).n===1?'':'s'}</span></div>` : ''}
        <div class="chips">${(r.tags || []).slice(0, 4).map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
        ${needPill(r)}
      </div>
    </article>`;
  }).join('') || `<div class="empty"><span class="big-emoji">🥣</span>No recipes match — try clearing a filter.</div>`;
}

function renderIdeas() {
  $('#ideas').innerHTML = D.ideas.map(i => `<article class="card idea-card">
    <div class="media noembed"><span>✨</span></div>
    <div class="body">
      <h3>${esc(i.title)}</h3>
      <div class="meta">${esc(i.creator)}</div>
      <p class="summary">${esc(i.summary)}</p>
      <p class="why">${esc(i.whyFits || '')}</p>
      <div class="chips">${(i.tags || []).slice(0, 4).map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
      <a href="${esc(i.sourceUrl)}" target="_blank" rel="noopener">View recipe ↗</a>
    </div>
  </article>`).join('');
}

$('#q').oninput = () => D && render();
$('#favBtn').onclick = e => { favOnly = !favOnly; e.currentTarget.classList.toggle('on', favOnly); render(); };
$('#doneBtn').onclick = e => { doneOnly = !doneOnly; e.currentTarget.classList.toggle('on', doneOnly); render(); };
$('#profileBtn').onclick = () => openProfiles();

$('#bakeToday').onclick = () => {
  const scored = D.recipes.map(r => [missing(r).length - Math.random() * 3, r]).sort((a, b) => a[0] - b[0]);
  const r = scored[0][1];
  $('#pick').innerHTML = `<div class="pick-card" onclick="openRecipe(${r.id})">
    <p class="eyebrow">🎲 Bake today</p>
    <h2>${esc(r.title)}</h2>
    <p>${esc(r.summary || '')}</p>
    <p class="need">Need to get: ${esc(missing(r).join(', ') || 'nothing — can make now ✓')}</p>
  </div>`;
  $('#pick').scrollIntoView({behavior: 'smooth', block: 'center'});
};

/* ---------- pantry ---------- */
let pantryAll = [];
$('#pantryBtn').onclick = () => {
  pantryAll = [...new Set(D.recipes.flatMap(r => r.ingredients || []))].sort();
  $('#pantry').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#pantry').innerHTML = `<div class="sheet">
    <div class="sheet-top"><span class="eyebrow" style="margin:0">🧺 Pantry</span>
      <button class="icon-btn" onclick="closePantry()">✕ Close</button></div>
    <h2>What do you have?</h2>
    <p class="pantry-count" id="pantryCount"></p>
    <div class="pantry-grid">${pantryAll.map((i, idx) =>
      `<button class="${pantry.has(i) ? 'on' : ''}" onclick="togglePantry(this,${idx})">${esc(i)}</button>`).join('')}</div>
  </div>`;
  updatePantryCount();
};
function updatePantryCount() {
  const el = $('#pantryCount');
  if (el) el.textContent = `${pantry.size} ingredient${pantry.size === 1 ? '' : 's'} on hand — recipes update with what you still need.`;
}
window.closePantry = () => { $('#pantry').hidden = true; document.body.style.overflow = ''; render(); };
window.togglePantry = (b, idx) => {
  const i = pantryAll[idx];
  pantry.has(i) ? pantry.delete(i) : pantry.add(i);
  me().pantry=[...pantry]; saveDB();
  b.classList.toggle('on');
  updatePantryCount();
};

/* ---------- recipe modal ---------- */
let scale = 1, step = 0, cur = null;
window.openRecipe = id => { cur = D.recipes.find(r => r.id === id); scale = 1; step = 0; drawRecipe(); };
window.closeModal = () => { $('#modal').hidden = true; document.body.style.overflow = ''; speechSynthesis.cancel(); };

function scaled(a) {
  if (!a) return '';
  return a.replace(/(\d+(?:\.\d+)?)/g, (m, n) => (parseFloat(n) * scale).toFixed(2).replace(/\.?0+$/, ''));
}

function drawRecipe() {
  const r = cur;
  const variants = D.recipes.filter(x => x.groupLabel && x.groupLabel === r.groupLabel);
  const ings = r.ingredientsDetail?.length ? r.ingredientsDetail : (r.ingredients || []).map(name => ({name}));
  $('#modal').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#modal').scrollTop = 0;
  $('#modal').innerHTML = `<div class="sheet">
    <div class="sheet-top">
      <button class="icon-btn" onclick="closeModal()">← Back</button>
      <button class="icon-btn${favs.has(r.id) ? ' faved' : ''}" onclick="toggleFav(${r.id})">${favs.has(r.id) ? '♥ Favorited' : '♡ Favorite'}</button>
    </div>
    <p class="eyebrow" style="margin-bottom:8px">${esc(catLabel(r.category))}${r.featured ? ' · ⭐ Featured' : ''}</p>
    <h2>${esc(r.title)}</h2>
    <div class="meta">${esc(r.creator)}${r.timeText ? ' · ⏱ ' + esc(r.timeText) : ''}${r.yieldText ? ' · ' + esc(r.yieldText) : ''}</div>
    ${r.summary ? `<p class="headnote">${esc(r.summary)}</p>` : ''}
    ${variants.length > 1 ? `<div class="versions"><span>${variants.length} versions</span>${variants.map(v =>
      `<button class="${v.id === r.id ? 'on' : ''}" onclick="openRecipe(${v.id})">${esc(v.variantNote || v.creator)}</button>`).join('')}</div>` : ''}
    ${r.embedUrl ? `<div class="media"><iframe src="${esc(r.embedUrl)}" title="${esc(r.title)}"></iframe></div>` : ''}
    <div class="recipe-cols">
      <div>
        <h3>Ingredients
          <span class="scale">${[0.5, 1, 2, 3].map(s =>
            `<button class="${s === scale ? 'on' : ''}" onclick="scale=${s};drawRecipe()">${s}×</button>`).join('')}</span>
        </h3>
        <ul class="ingredients">${ings.map(i =>
          `<li><label><input type="checkbox" onchange="this.closest('li').classList.toggle('done',this.checked)">
            <span>${i.amount ? `<span class="amt">${esc(scaled(i.amount))}</span> ` : ''}${esc(i.name)}</span></label></li>`).join('')}</ul>
        <p class="need${missing(r).length ? '' : ' ok'}" style="margin-top:16px">Need to get: ${esc(missing(r).join(', ') || 'nothing ✓')}</p>
      </div>
      <div>
        <h3>Method</h3>
        <ol class="method">${(r.method || []).map(m => `<li>${esc(m)}</li>`).join('')}</ol>
        ${r.notes ? `<p class="notes">${esc(r.notes)}</p>` : ''}
      </div>
    </div>

    <div class="review-box">
      <h3>Your bake</h3>
      <label class="done-check"><input type="checkbox" ${me().done[r.id]?'checked':''}
        onchange="toggleDone(${r.id},this.checked)"> ✓ I've made this${me().done[r.id] ? ' · ' + esc(me().done[r.id]) : ''}</label>
      <div class="star-input" role="radiogroup" aria-label="Your rating">
        ${[1,2,3,4,5].map(n=>`<button class="${(me().ratings[r.id]?.stars||0)>=n?'lit':''}"
          onclick="setStars(${r.id},${n})" aria-label="${n} stars">★</button>`).join('')}
      </div>
      <textarea id="reviewText" placeholder="How did it turn out? Tweaks for next time…">${esc(me().ratings[r.id]?.review||'')}</textarea>
      <div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-primary" onclick="saveReview(${r.id})">Save rating & review</button>
        <label class="btn upload-label" style="margin:0">📸 Add my bake photo
          <input type="file" accept="image/*" onchange="addPhoto(${r.id},this)"></label>
      </div>
      ${DB.profiles.flatMap(p=>(p.photos[r.id]||[]).map(src=>({src,who:p}))).length ? `
      <div class="photo-grid">${DB.profiles.flatMap(p=>(p.photos[r.id]||[]).map(src=>
        `<figure><img src="${src}" alt="Bake by ${esc(p.name)}"><figcaption>${p.emoji} ${esc(p.name)}</figcaption></figure>`)).join('')}</div>` : ''}
      ${DB.profiles.filter(p=>p.ratings[r.id]?.stars||p.ratings[r.id]?.review).map(p=>`
      <div class="review"><div class="rhead"><span>${p.emoji} ${esc(p.name)}</span>
        ${p.ratings[r.id].stars?`<span class="rstars">${starsStr(p.ratings[r.id].stars)}</span>`:''}</div>
        ${p.ratings[r.id].review?`<p>${esc(p.ratings[r.id].review)}</p>`:''}</div>`).join('')}
    </div>
    <div class="sheet-actions">
      <button class="btn btn-primary" onclick="bakeMode()">👩‍🍳 Baking mode</button>
      <button class="btn" onclick="speakAll()">🔊 Read aloud</button>
      ${r.sourceUrl ? `<a href="${esc(r.sourceUrl)}" target="_blank" rel="noopener">Original source ↗</a>` : ''}
    </div>
  </div>`;
}

window.toggleFav = id => {
  favs.has(id) ? favs.delete(id) : favs.add(id);
  me().favs=[...favs]; saveDB();
  drawRecipe(); render();
};

window.bakeMode = () => {
  const r = cur, m = r.method || [];
  step = Math.max(0, Math.min(step, m.length - 1));
  $('#modal').innerHTML = `<div class="sheet baking">
    <div class="sheet-top">
      <button class="icon-btn" onclick="drawRecipe()">✕ Exit baking mode</button>
      <button class="icon-btn" onclick="speakStep()">🔊 Read step</button>
    </div>
    <h2>${esc(r.title)}</h2>
    <div class="progress"><i style="width:${m.length ? ((step + 1) / m.length) * 100 : 0}%"></i></div>
    <p class="step-count">Step ${step + 1} of ${m.length}</p>
    <p class="big">${esc(m[step] || '')}</p>
    <div class="bake-nav">
      <button class="btn" ${step === 0 ? 'disabled' : ''} onclick="step--;bakeMode()">← Prev</button>
      <button class="btn btn-primary" ${step >= m.length - 1 ? 'disabled' : ''} onclick="step++;bakeMode()">Next step →</button>
      ${step >= m.length - 1 ? `<button class="btn btn-primary" onclick="closeModal()">🎉 Done!</button>` : ''}
    </div>
  </div>`;
  if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
};

window.speakStep = () => { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(cur.method[step])); };
window.speakAll = () => { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance((cur.method || []).join('. '))); };

/* ---------- close on outside click / Escape ---------- */
for (const id of ['#modal', '#pantry', '#profile']) {
  $(id).addEventListener('click', e => {
    if (e.target === e.currentTarget) id === '#modal' ? closeModal() : id === '#pantry' ? closePantry() : closeProfiles();
  });
}
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#modal').hidden) closeModal();
  else if (!$('#pantry').hidden) closePantry();
  else if (!$('#profile').hidden) closeProfiles();
});

/* ---------- done / ratings / reviews / photos ---------- */
window.toggleDone = (id, on) => {
  if (on) me().done[id] = new Date().toISOString().slice(0,10);
  else delete me().done[id];
  saveDB(); drawRecipe(); render();
};
window.setStars = (id, n) => {
  me().ratings[id] = {...(me().ratings[id]||{}), stars:n};
  saveDB(); drawRecipe();
};
window.saveReview = id => {
  me().ratings[id] = {...(me().ratings[id]||{}),
    review: $('#reviewText').value.trim(), date: new Date().toISOString().slice(0,10)};
  saveDB(); drawRecipe(); render();
};
window.addPhoto = (id, input) => {
  const file = input.files?.[0]; if (!file) return;
  const img = new Image();
  img.onload = () => {
    const max = 900, k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width*k); c.height = Math.round(img.height*k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    (me().photos[id] ||= []).push(c.toDataURL('image/jpeg', .8));
    if (!me().done[id]) me().done[id] = new Date().toISOString().slice(0,10);
    saveDB(); drawRecipe(); render();
    URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(file);
};

/* ---------- profiles page ---------- */
window.closeProfiles = () => { $('#profile').hidden = true; document.body.style.overflow = ''; render(); };
window.openProfiles = () => {
  const p = me();
  const doneIds = Object.keys(p.done);
  $('#profile').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#profile').scrollTop = 0;
  $('#profile').innerHTML = `<div class="sheet">
    <div class="sheet-top"><span class="eyebrow" style="margin:0">👤 Bakers</span>
      <button class="icon-btn" onclick="closeProfiles()">✕ Close</button></div>
    <h2>Who's baking?</h2>
    <p class="pantry-count">Each baker gets their own pantry, favorites, done list, ratings & photos.</p>
    <div class="profile-list">${DB.profiles.map(x => `
      <button class="profile-row${x.id===p.id?' active':''}" onclick="switchProfile('${x.id}')">
        <span class="avatar">${x.emoji}</span>
        <span><span class="pname">${esc(x.name)}</span><br>
        <span class="pstats">✓ ${Object.keys(x.done).length} baked · ♥ ${x.favs.length} favorites ·
        ★ ${Object.values(x.ratings).filter(r=>r.stars).length} rated · 🧺 ${x.pantry.length} pantry</span></span>
        <span class="spacer"></span>${x.id===p.id?'<b>Active</b>':''}
      </button>`).join('')}</div>
    <div class="new-profile">
      <input id="newName" placeholder="New baker's name…" maxlength="30"
        onkeydown="if(event.key==='Enter')addProfile()">
      <button class="btn btn-primary" onclick="addProfile()">＋ Add baker</button>
      ${DB.profiles.length>1?`<button class="btn" onclick="deleteProfile()">Delete ${esc(p.name)}</button>`:''}
    </div>
    <div class="stat-grid">
      <div class="stat"><b>${doneIds.length}</b><span>recipes done</span></div>
      <div class="stat"><b>${p.favs.length}</b><span>favorites</span></div>
      <div class="stat"><b>${Object.values(p.ratings).filter(r=>r.stars).length}</b><span>rated</span></div>
      <div class="stat"><b>${Object.values(p.photos).flat().length}</b><span>bake photos</span></div>
    </div>
    ${doneIds.length ? `<h3 style="margin-top:8px">${esc(p.name)}'s bakes</h3>
    <div class="done-list">${doneIds.map(id => {
      const r = D.recipes.find(x => x.id == id); if (!r) return '';
      const photo = p.photos[id]?.[0];
      return `<button class="done-row" onclick="closeProfiles();openRecipe(${r.id})">
        ${photo?`<img src="${photo}" alt="">`:`<span class="thumb">${CAT_EMOJI[r.category]||'🍰'}</span>`}
        <span><span class="pname">${esc(r.title)}</span><br>
        <span class="pstats">✓ ${esc(p.done[id])}${p.ratings[id]?.stars?' · '+'★'.repeat(p.ratings[id].stars):''}</span></span>
      </button>`;}).join('')}</div>`
    : `<p class="pantry-count">No bakes yet — open a recipe and check “I've made this”.</p>`}
    <p class="local-note">📍 Profiles currently live <b>on this device/browser only</b> — no password,
    not shared between phones. Real cloud logins (same account everywhere, friends seeing each
    other's reviews/photos) need the database + auth switched on: Neon is already installed on
    this Vercel project; Sabrina enables a database resource + env vars in Vercel, then accounts
    can sync for real.</p>
  </div>`;
};
window.switchProfile = id => { DB.activeId = id; saveDB(); openProfiles(); render(); };
window.addProfile = () => {
  const name = $('#newName').value.trim(); if (!name) return;
  const id = 'p' + Date.now();
  DB.profiles.push({id, name, emoji: EMOJIS[DB.profiles.length % EMOJIS.length],
    pantry: [], favs: [], done: {}, ratings: {}, photos: {}});
  DB.activeId = id; saveDB(); openProfiles(); render();
};
window.deleteProfile = () => {
  if (!confirm(`Delete ${me().name}'s profile and all their data on this device?`)) return;
  DB.profiles = DB.profiles.filter(p => p.id !== DB.activeId);
  DB.activeId = DB.profiles[0].id; saveDB(); openProfiles(); render();
};
