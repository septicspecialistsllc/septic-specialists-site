/* Online pump-out booking (book-pumping.html). Talks to /api/pump-slots and /api/book-pumping. */
(function () {
  var form = document.getElementById('book-form');
  if (!form) return;
  var slotsBox = document.getElementById('slots');
  var errBox = document.getElementById('bk-err');
  var btn = form.querySelector('button[type=submit]');
  var bookingId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function showErr(msg) { errBox.innerHTML = msg; errBox.hidden = false; }
  var callMsg = 'Please call <a href="tel:+19049990087"><b>(904) 999-0087</b></a> and we\'ll get you scheduled.';

  function loadSlots(keep) {
    slotsBox.innerHTML = '<p class="hint">Loading open times…</p>';
    fetch('/api/pump-slots', { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) throw new Error('unavailable');
        if (!j.slots.length) { slotsBox.innerHTML = '<p class="hint">No online openings in the next two weeks. ' + callMsg + '</p>'; return; }
        var days = [], byDay = {};
        j.slots.forEach(function (s) { if (!byDay[s.date]) { byDay[s.date] = []; days.push(s); } byDay[s.date].push(s); });
        slotsBox.innerHTML = days.map(function (d) {
          return '<div class="slot-day"><b>' + esc(d.day) + (d.confirm ? ' <span class="slot-hol">' + (d.holiday ? esc(d.holiday) + ' · ' : '') + 'we\'ll call to confirm</span>' : '') + '</b><div class="pick">' + byDay[d.date].map(function (s) {
            return '<label><input type="radio" name="slot" value="' + esc(s.id) + '"' + (keep === s.id ? ' checked' : '') + '><span>' + esc(s.label) + '</span></label>';
          }).join('') + '</div></div>';
        }).join('');
      })
      .catch(function () { slotsBox.innerHTML = '<p class="hint">We couldn\'t load our schedule right now. ' + callMsg + '</p>'; });
  }
  loadSlots();

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    errBox.hidden = true;
    var d = new FormData(form);
    var missing = [];
    if (!d.get('tank_size')) missing.push('your tank size');
    if (!d.get('dosing_tank')) missing.push('whether you have a dosing tank');
    if (!d.get('slot')) missing.push('a day and time');
    if (!String(d.get('name') || '').trim()) missing.push('your name');
    if (String(d.get('phone') || '').replace(/\D/g, '').length < 10) missing.push('a valid phone number');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(d.get('email') || '').trim())) missing.push('a valid email address');
    if (String(d.get('address') || '').trim().length < 6) missing.push('the service address');
    if (missing.length) { showErr('Please add ' + missing.join(', ') + '.'); return; }

    var payload = { booking_id: bookingId };
    d.forEach(function (v, k) { payload[k] = v; });
    if (window.ssAttr) payload.attr = window.ssAttr();
    btn.disabled = true; btn.textContent = 'Booking…';
    fetch('/api/book-pumping', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (j) {
        if (j.ok) {
          form.hidden = true;
          var box = document.getElementById('booked');
          document.getElementById('booked-title').textContent = j.scheduled ? 'You\'re booked for ' + j.when + '.' : 'We got your request for ' + j.when + '.';
          if (!j.scheduled) box.querySelector('.eyebrow').textContent = 'Request received';
          if (!j.scheduled) document.getElementById('booked-msg').innerHTML = esc(j.message || '') + ' Questions? Call <a href="tel:+19049990087">(904) 999-0087</a>.';
          box.hidden = false; box.focus(); box.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (typeof gtag === 'function') gtag('event', 'generate_lead', { form: 'pump_booking' });
          return;
        }
        btn.disabled = false; btn.textContent = 'Book pump-out';
        if (j.taken) { bookingId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()); loadSlots(); }
        showErr(esc(j.error || 'Something went wrong.') + (j.taken ? '' : ' ' + callMsg));
      })
      .catch(function () { btn.disabled = false; btn.textContent = 'Book pump-out'; showErr('Something went wrong. ' + callMsg); });
  });
})();
