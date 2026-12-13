/* Friends-only leaderboard: groups/{code}/members/{uid} */
(function () {
  'use strict';
  var user = null, code = '', unsub = null, last = '';
  var card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = '<div class="section-header"><div class="section-title">Leaderboard</div></div>' +
    '<p id="lbMsg" role="status" style="font-size:.84rem;color:var(--text-secondary);margin-bottom:10px"></p>' +
    '<div id="lbForm" style="display:none;flex-direction:column;gap:10px">' +
    '<input class="input-field" id="lbName" maxlength="24" placeholder="Display name" aria-label="Display name">' +
    '<input class="input-field" id="lbCode" placeholder="Group code (join ke liye)" aria-label="Group code">' +
    '<div style="display:flex;gap:10px"><button type="button" class="btn btn-primary" id="lbCreate">Create group</button>' +
    '<button type="button" class="btn btn-secondary" id="lbJoin">Join group</button></div></div>' +
    '<div id="lbBoard" style="display:none;flex-direction:column;gap:8px">' +
    '<div>Group code: <b id="lbShow" style="user-select:all"></b></div>' +
    '<select class="input-field" id="lbRange" aria-label="Time range"><option value="today">Today</option><option value="week">This week</option></select>' +
    '<ol id="lbList" style="padding-left:22px;line-height:2"></ol>' +
    '<button type="button" class="btn btn-secondary" id="lbLeave">Leave group</button></div>';
  var anchor = document.getElementById('cloudStatus').closest('.card');
  anchor.parentNode.insertBefore(card, anchor.nextSibling);
  var $ = function (id) { return document.getElementById(id); };
  var rows = [];
  function msg(t) { $('lbMsg').textContent = t; }
  function fail(e) { msg('Leaderboard error: ' + (e.code || e.message)); }
  function dayKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function keys() {
    var n = new Date();
    return { today: dayKey(n), week: dayKey(new Date(n.getFullYear(), n.getMonth(), n.getDate() - (n.getDay() + 6) % 7)) };
  }
  function members(c) { return firebase.firestore().collection('groups').doc(c).collection('members'); }
  function entry(name) {
    var k = keys(), t = 0, w = 0;
    window.STC.get().sessions.forEach(function (s) {
      if (s.dateKey === k.today) t += s.durationMs;
      if (s.dateKey >= k.week && s.dateKey <= k.today) w += s.durationMs;
    });
    return { name: name, todayKey: k.today, todayMs: t, weekKey: k.week, weekMs: w };
  }
  function update() {
    if (!user || !code) return;
    var e = entry(localStorage.getItem('stc_lbname') || 'Friend'), v = code + JSON.stringify(e);
    if (v === last) return;
    last = v;
    members(code).doc(user.uid).set(e).catch(function (err) { last = ''; fail(err); });
  }
  function draw() {
    var r = $('lbRange').value, k = keys()[r];
    var list = rows.map(function (m) { return { name: m.name, ms: m[r + 'Key'] === k ? m[r + 'Ms'] : 0 }; })
      .sort(function (a, b) { return b.ms - a.ms; });
    $('lbList').textContent = '';
    list.forEach(function (m) {
      var li = document.createElement('li'), min = Math.floor(m.ms / 60000);
      li.textContent = m.name + ': ' + Math.floor(min / 60) + 'h ' + (min % 60) + 'm';
      $('lbList').appendChild(li);
    });
  }
  function show() {
    if (unsub) unsub();
    unsub = null; rows = []; last = '';
    code = user ? localStorage.getItem('stc_group_' + user.uid) || '' : '';
    $('lbForm').style.display = user && !code ? 'flex' : 'none';
    $('lbBoard').style.display = code ? 'flex' : 'none';
    $('lbShow').textContent = code;
    msg(!user ? 'Pehle login karo.' : code ? 'Sirf saved sessions count hote hain.' : 'Naya group banao ya friend ka code daalo.');
    if (!code) return;
    update();
    unsub = members(code).onSnapshot(function (snap) {
      rows = snap.docs.map(function (d) { return d.data(); });
      draw();
    }, fail);
  }
  function join(c) {
    var name = $('lbName').value.trim();
    if (!name) return msg('Display name likho.');
    if (!/^[a-f0-9]{16}$/.test(c)) return msg('Group code sahi nahi hai.');
    localStorage.setItem('stc_lbname', name);
    members(c).doc(user.uid).set(entry(name)).then(function () {
      localStorage.setItem('stc_group_' + user.uid, c);
      show();
    }).catch(fail);
  }
  $('lbCreate').onclick = function () {
    join(Array.from(crypto.getRandomValues(new Uint8Array(8)), function (b) { return b.toString(16).padStart(2, '0'); }).join(''));
  };
  $('lbJoin').onclick = function () { join($('lbCode').value.trim().toLowerCase()); };
  $('lbRange').onchange = draw;
  $('lbLeave').onclick = function () {
    if (unsub) unsub();
    members(code).doc(user.uid).delete().then(function () {
      localStorage.removeItem('stc_group_' + user.uid);
      show();
    }).catch(fail);
  };
  show();
  var wait = setInterval(function () {
    if (!window.firebase || !firebase.apps.length || !firebase.auth || !firebase.firestore) return;
    clearInterval(wait);
    // cloud.js account check ke baad chale
    firebase.auth().onAuthStateChanged(function (u) {
      setTimeout(function () { user = firebase.auth().currentUser; show(); }, 0);
    });
  }, 500);
  setInterval(function () { update(); if (code) draw(); }, 15000);
})();
