/* Login + sync (Firebase). App bina login / offline bhi pehle jaisa chalta hai. */
(function () {
  'use strict';
  var CONFIG = {
    apiKey: 'AIzaSyD-WiWBin8ELS-KsUm8wV9EYCRJAAi-lMc',
    authDomain: 'study-counter-4d8d9.firebaseapp.com',
    projectId: 'study-counter-4d8d9',
    appId: '1:959753688449:web:b2560237825825b185c480'
  };
  var SDK = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-';
  var auth, db, user = null, shadow = null, unsubs = [], settingsReady = false, loading = false;
  var $ = function (id) { return document.getElementById(id); };
  function status(t) { $('cloudStatus').textContent = t; }
  function sig(s) { return JSON.stringify([s.dateKey, s.startMs, s.endMs, s.note]); }
  function setSig(s) { return s.dailyGoalMinutes + '/' + s.idleThresholdMinutes; }
  function key() { return 'stc_sync_' + user.uid; }
  function saveShadow() { localStorage.setItem(key(), JSON.stringify(shadow)); }
  function root() { return db.collection('users').doc(user.uid); }
  function fail(e) { status('Sync error: ' + (e.code || e.message)); }

  // Local mein jo badla hai sirf wahi cloud par bhejo
  function push() {
    if (!user || !shadow) return;
    var data = window.STC.get(), seen = {}, jobs = [], sh = shadow, ref = root();
    // Storage gayab ho to use "sab delete" mat samjho
    if (localStorage.getItem('stc_sessions_v1') === null) sh.sessions = {};
    function send(doc, body, done) {
      jobs.push(doc.set(body).then(function () { done(); if (sh === shadow) saveShadow(); }));
    }
    data.sessions.forEach(function (s) {
      seen[s.id] = true;
      var v = sig(s);
      if (sh.sessions[s.id] !== v) send(ref.collection('sessions').doc(encodeURIComponent(s.id)), s, function () { sh.sessions[s.id] = v; });
    });
    Object.keys(sh.sessions).forEach(function (id) {
      if (!seen[id]) send(ref.collection('sessions').doc(encodeURIComponent(id)), { id: id, deleted: true }, function () { delete sh.sessions[id]; });
    });
    var st = setSig(data.settings);
    if (settingsReady && sh.settings !== st) send(ref, {
      dailyGoalMinutes: data.settings.dailyGoalMinutes,
      idleThresholdMinutes: data.settings.idleThresholdMinutes
    }, function () { sh.settings = st; });
    if (!jobs.length) return;
    status('Sync ho raha hai...');
    Promise.all(jobs).then(function () { status('Synced'); }).catch(fail);
  }

  function listen() {
    push();
    unsubs.push(root().collection('sessions').onSnapshot(function (snap) {
      var up = [], gone = [];
      snap.docChanges().forEach(function (c) {
        if (c.doc.metadata.hasPendingWrites || c.type === 'removed') return;
        var d = c.doc.data();
        if (d.deleted) { gone.push(d.id); delete shadow.sessions[d.id]; }
        else { up.push(d); shadow.sessions[d.id] = sig(d); }
      });
      saveShadow();
      if (up.length || gone.length) window.STC.apply(up, gone, null);
      if (!snap.metadata.fromCache) status('Synced');
    }, fail));
    unsubs.push(root().onSnapshot(function (doc) {
      if (doc.metadata.hasPendingWrites || doc.metadata.fromCache) return;
      settingsReady = true;
      if (doc.exists) {
        shadow.settings = setSig(doc.data());
        saveShadow();
        window.STC.apply([], [], doc.data());
      } else push();
    }, fail));
  }

  function onUser(u) {
    unsubs.forEach(function (f) { f(); });
    unsubs = []; user = null; shadow = null; settingsReady = false;
    if (u) {
      var owner = localStorage.getItem('stc_owner');
      if (owner && owner !== u.uid) {
        alert('Is device ka data kisi aur account ka hai. Usi account se login karo.');
        auth.signOut();
        return;
      }
      localStorage.setItem('stc_owner', u.uid);
      user = u;
      try { shadow = JSON.parse(localStorage.getItem(key())); } catch (e) {}
      shadow = shadow || { sessions: {} };
    }
    $('cloudForm').style.display = u ? 'none' : 'flex';
    $('cloudUser').style.display = u ? 'flex' : 'none';
    $('cloudEmailShown').textContent = u ? u.email : '';
    status(u ? 'Sync ho raha hai...' : 'Login nahi kiya hai');
    if (u) listen();
  }

  function load(name) {
    return new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = SDK + name + '-compat.js';
      s.onload = ok; s.onerror = no;
      document.head.appendChild(s);
    });
  }

  function start() {
    if (auth || loading) return;
    loading = true;
    load('app').then(function () { return load('auth'); }).then(function () { return load('firestore'); }).then(function () {
      firebase.initializeApp(CONFIG);
      auth = firebase.auth(); db = firebase.firestore();
      auth.onAuthStateChanged(onUser);
    }).catch(function () { loading = false; status('Offline: internet aate hi connect hoga'); });
  }

  function act(fn) {
    if (!auth) { start(); return status('Connect ho raha hai, dobara try karo'); }
    var email = $('cloudEmail').value.trim(), pass = $('cloudPass').value;
    fn(email, pass).catch(function (e) { status('Nahi hua: ' + (e.code || e.message)); });
  }

  window.STCCloud = { changed: push };
  $('btnLogin').onclick = function () { act(function (e, p) { return auth.signInWithEmailAndPassword(e, p); }); };
  $('btnSignup').onclick = function () { act(function (e, p) { return auth.createUserWithEmailAndPassword(e, p); }); };
  $('btnForgot').onclick = function () { act(function (e) { return auth.sendPasswordResetEmail(e).then(function () { status('Reset email bhej diya (spam bhi dekho)'); }); }); };
  $('btnLogout').onclick = function () { auth.signOut(); };
  window.addEventListener('online', function () { if (auth) push(); else start(); });
  start();
})();
