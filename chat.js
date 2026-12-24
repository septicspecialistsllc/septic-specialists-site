/* Septic Specialists – chat assistant widget (talks to /api/chat) */
(function () {
  var KEY = "ss_chat_v1";
  var PHONE = "(904) 999-0087";
  var es = /^es\b/i.test(navigator.language || "");
  var GREETING = es
    ? "¡Hola! Soy el asistente de Septic Specialists. ¿En qué le puedo ayudar? Puedo programar un estimado gratis o responder preguntas sobre su sistema séptico."
    : "Hi! I'm the Septic Specialists assistant. I can set up a free estimate or answer questions about your septic system. What's going on?";
  var CHIPS = es
    ? ["Quiero un estimado gratis", "Mis drenajes están lentos", "¿Cada cuánto debo bombear?"]
    : ["Get a free estimate", "My drains are slow", "How often should I pump?", "¿Hablan español?"];

  var state;
  try { state = JSON.parse(sessionStorage.getItem(KEY)) || null; } catch (e) { state = null; }
  if (!state) state = { open: false, messages: [] };
  function save() { try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }

  var root = document.createElement("div");
  root.className = "ssc";
  root.innerHTML =
    '<button class="ssc-fab" type="button" aria-expanded="false" aria-controls="ssc-panel" aria-label="Chat with us">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z"/></svg>' +
      '<span>' + (es ? "Chatee con nosotros" : "Chat with us") + "</span></button>" +
    '<section class="ssc-panel" id="ssc-panel" role="dialog" aria-label="Chat with Septic Specialists" hidden>' +
      '<header><div><b>Septic Specialists</b><small>' + (es ? "Respondemos en inglés y español" : "Ask us anything · Hablamos Español") + "</small></div>" +
      '<a class="ssc-call" href="tel:+19049990087" aria-label="Call ' + PHONE + '">📞</a>' +
      '<button class="ssc-x" type="button" aria-label="Close chat">×</button></header>' +
      '<div class="ssc-log" aria-live="polite"></div>' +
      '<div class="ssc-chips"></div>' +
      '<form class="ssc-form"><input type="text" maxlength="1000" autocomplete="off" placeholder="' + (es ? "Escriba su mensaje…" : "Type your message…") + '" aria-label="Message">' +
      '<button type="submit" aria-label="Send">➤</button></form>' +
      '<p class="ssc-foot">' + (es ? "Asistente con IA. Para emergencias llame al " : "AI assistant. For emergencies call ") + '<a href="tel:+19049990087">' + PHONE + "</a>.</p>" +
    "</section>";
  document.body.appendChild(root);

  var fab = root.querySelector(".ssc-fab"), panel = root.querySelector(".ssc-panel"),
      log = root.querySelector(".ssc-log"), chips = root.querySelector(".ssc-chips"),
      form = root.querySelector(".ssc-form"), input = form.querySelector("input"),
      sendBtn = form.querySelector("button"), busy = false;

  function bubble(role, text) {
    var div = document.createElement("div");
    div.className = "ssc-msg " + (role === "user" ? "me" : "bot");
    // plain text only; make the phone number tappable
    String(text).split(/(\(904\) 999-0087)/).forEach(function (part) {
      if (/^\(904\)/.test(part)) {
        var a = document.createElement("a");
        a.href = "tel:+1" + part.replace(/\D/g, "");
        a.textContent = part;
        div.appendChild(a);
      } else div.appendChild(document.createTextNode(part));
    });
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }
  function render() {
    log.innerHTML = "";
    bubble("assistant", GREETING);
    state.messages.forEach(function (m) { bubble(m.role, m.content); });
    chips.innerHTML = "";
    if (!state.messages.length) CHIPS.forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = c;
      b.onclick = function () { send(c); };
      chips.appendChild(b);
    });
  }
  function setOpen(o, noFocus) {
    state.open = o;
    if (o) state.autoShown = true; else state.dismissed = true;
    save();
    panel.hidden = !o;
    fab.setAttribute("aria-expanded", String(o));
    root.classList.toggle("is-open", o);
    hideTeaser();
    if (o) { render(); if (!noFocus) setTimeout(function () { input.focus(); }, 50); }
  }

  /* ---- auto pop-open (once per visit) ---- */
  var AUTO_MS = 25000;
  var teaser = document.createElement("div");
  teaser.className = "ssc-teaser"; teaser.hidden = true;
  teaser.innerHTML = '<button type="button" class="ssc-teaser-go"></button><button type="button" class="ssc-teaser-x" aria-label="Dismiss">×</button>';
  teaser.querySelector(".ssc-teaser-go").textContent = es ? "¿Necesita un estimado gratis? Chatee con nosotros 👋" : "Need a free estimate? Chat with us 👋";
  root.insertBefore(teaser, root.firstChild);
  teaser.querySelector(".ssc-teaser-go").onclick = function () { setOpen(true); };
  teaser.querySelector(".ssc-teaser-x").onclick = function () { state.dismissed = true; save(); hideTeaser(); };
  function hideTeaser() { teaser.hidden = true; }
  function autoPop() {
    if (state.open || state.autoShown || state.dismissed) return;
    if (document.body.dataset.page === "thank-you") return;
    var a = document.activeElement;
    if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { setTimeout(autoPop, 10000); return; } // don't interrupt someone typing in a form
    if (document.hidden) { document.addEventListener("visibilitychange", function v() { if (!document.hidden) { document.removeEventListener("visibilitychange", v); setTimeout(autoPop, 3000); } }); return; }
    state.autoShown = true; save();
    track("chat_auto_open");
    if (window.matchMedia("(max-width: 640px)").matches) teaser.hidden = false; // phones: small bubble
    else setOpen(true, true);                                                  // computers: open the chat
  }
  setTimeout(autoPop, AUTO_MS);
  function track(name) {
    try { if (window.gtag && (window.SS_CONFIG || {}).ga4Id) window.gtag("event", name); } catch (e) {}
  }

  function send(text) {
    text = String(text || "").trim();
    if (!text || busy) return;
    busy = true; sendBtn.disabled = true; chips.innerHTML = "";
    state.messages.push({ role: "user", content: text }); save();
    bubble("user", text);
    if (state.messages.length === 1) track("chat_started");
    var typing = bubble("assistant", "…"); typing.classList.add("typing");
    fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ messages: state.messages.slice(-24), attr: window.ssAttr ? window.ssAttr() : "" }),
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var reply = (j && j.reply) || "Sorry, something went wrong. Please call " + PHONE + ".";
        typing.remove();
        state.messages.push({ role: "assistant", content: reply }); save();
        bubble("assistant", reply);
        if (j && j.submitted) {
          track("chat_lead");
          var C = window.SS_CONFIG || {};
          try { if (window.gtag && C.adsId && C.adsLeadLabel) window.gtag("event", "conversion", { send_to: C.adsId + "/" + C.adsLeadLabel }); } catch (e) {}
          try { if (window.gtag && (C.ga4Id || C.adsId)) window.gtag("event", "generate_lead", { form: "chat" }); } catch (e) {}
        }
      })
      .catch(function () {
        typing.remove();
        bubble("assistant", "Sorry, I can't connect right now. Please call " + PHONE + " or use the free estimate form.");
      })
      .then(function () { busy = false; sendBtn.disabled = false; input.focus(); });
  }

  fab.addEventListener("click", function () { setOpen(!state.open); });
  root.querySelector(".ssc-x").addEventListener("click", function () { setOpen(false); });
  form.addEventListener("submit", function (e) { e.preventDefault(); var t = input.value; input.value = ""; send(t); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && state.open) setOpen(false); });
  // any link/button with data-open-chat opens the assistant
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-open-chat]");
    if (t) { e.preventDefault(); setOpen(true); }
  });
  if (state.open) setOpen(true, true);
})();
