/* where this visitor came from (Marketing app leads): kept from their first arrival, replaced when a new ad or campaign link brings them back */
(function(){try{var K='ss_attr',P=new URLSearchParams(location.search),keys=['utm_source','utm_medium','utm_campaign','utm_term','gclid','gbraid','wbraid','fbclid','msclkid'],has=keys.some(function(k){return P.get(k)}),cur=null;try{cur=JSON.parse(localStorage.getItem(K)||'null')}catch(e){}var ref=document.referrer&&document.referrer.indexOf(location.host)<0?document.referrer:'';if(!cur||has||(ref&&!cur.ref&&!cur.utm_source&&!cur.gclid)||Date.now()-(cur.ts||0)>90*864e5){var a={landing:location.pathname+(has?location.search:''),ref:ref,ts:Date.now()};keys.forEach(function(k){if(P.get(k))a[k]=P.get(k).slice(0,200)});localStorage.setItem(K,JSON.stringify(a))}}catch(e){}window.ssAttr=function(){try{return localStorage.getItem('ss_attr')||''}catch(e){return ''}}})();
var mb=document.querySelector('.menu-btn'),nv=document.getElementById('nav');
if(mb)mb.addEventListener('click',function(){nv.classList.toggle('open');mb.setAttribute('aria-expanded',nv.classList.contains('open'))});
document.querySelectorAll('.yr').forEach(function(e){e.textContent=new Date().getFullYear()});
// tabs
document.querySelectorAll('.tab').forEach(function(t){t.addEventListener('click',function(){
  document.querySelectorAll('.tab').forEach(function(x){x.setAttribute('aria-selected','false');document.getElementById(x.getAttribute('aria-controls')).hidden=true});
  t.setAttribute('aria-selected','true');document.getElementById(t.getAttribute('aria-controls')).hidden=false;});});
// pump estimator (rough guide based on commonly published pumping-frequency tables)
var table={750:[9.1,4.2,2.6,1.8,1.3,1.0],1000:[12.4,5.9,3.7,2.6,2.0,1.5],1250:[15.6,7.5,4.8,3.4,2.6,2.0],1500:[18.9,9.1,5.9,4.2,3.3,2.6]};
var state={people:3,tank:1000,disp:0};
document.querySelectorAll('.chips').forEach(function(g){g.addEventListener('click',function(e){
  var b=e.target.closest('.chip');if(!b)return;
  g.querySelectorAll('.chip').forEach(function(c){c.setAttribute('aria-pressed','false')});
  b.setAttribute('aria-pressed','true');state[g.dataset.group]=+b.dataset.v;calc();});});
function calc(){
  var y=table[state.tank][Math.min(state.people,6)-1];if(state.disp)y*=0.7;
  var rec=Math.max(1,Math.min(5,y));
  var txt=rec>=5?'Every 3–5 years':(rec<1.5?'About every year':'About every '+(Math.round(rec*2)/2)+' years');
  var pr=document.getElementById('pump-result');if(pr)pr.innerHTML='<b>'+txt+'</b>Recommended pump-out interval for your home.<small>Rough estimate only. Actual timing depends on water use and the condition of your system. We recommend an inspection at least every 3 years.</small>';
}
if(document.getElementById('pump-result'))calc();
// warning signs
var checks=document.querySelectorAll('#p-signs input');
function signs(){var s=0;checks.forEach(function(c){if(c.checked)s+=+c.dataset.w});
  var el=document.getElementById('signs-result');if(!el)return;
  if(s===0){el.innerHTML='<b>Check anything you\'ve noticed</b>We\'ll tell you how urgent it sounds.';}
  else if(s<4){el.innerHTML='<b>Worth a look soon</b>Early signs like these are usually cheaper to fix now than later. <a href="tel:+19049990087"><strong>Call (904) 999-0087</strong></a>';}
  else if(s<7){el.innerHTML='<b>Schedule service this week</b>Several signs point to a tank or drain field problem. <a href="tel:+19049990087"><strong>Call (904) 999-0087</strong></a>';}
  else{el.innerHTML='<b>Call today</b>This sounds urgent. Limit water use and call us now. <a href="tel:+19049990087"><strong>(904) 999-0087</strong></a>';}}
checks.forEach(function(c){c.addEventListener('change',signs)});signs();

/* ---------- tracking (only runs when IDs are set in config.js) ---------- */
var C=window.SS_CONFIG||{};
window.dataLayer=window.dataLayer||[];
function gtag(){dataLayer.push(arguments);}
var tagId=C.ga4Id||C.adsId;
if(tagId){
  var s=document.createElement('script');s.async=true;s.src='https://www.googletagmanager.com/gtag/js?id='+tagId;document.head.appendChild(s);
  gtag('js',new Date());
  if(C.ga4Id)gtag('config',C.ga4Id);
  if(C.adsId)gtag('config',C.adsId);
  if(C.adsId&&C.adsWebsiteCallLabel)gtag('config',C.adsId+'/'+C.adsWebsiteCallLabel,{phone_conversion_number:'(904) 999-0087'});
}
document.addEventListener('click',function(e){
  var a=e.target.closest('a[href^="tel:"],a[href^="sms:"]');if(!a||!tagId)return;
  var kind=a.getAttribute('href').indexOf('tel:')===0?'click_to_call':'click_to_text';
  gtag('event',kind,{link_url:a.getAttribute('href'),page_path:location.pathname});
  if(kind==='click_to_call'&&C.adsId&&C.adsCallClickLabel)gtag('event','conversion',{send_to:C.adsId+'/'+C.adsCallClickLabel});
});
if(document.body.dataset.page==='thank-you'&&tagId){
  gtag('event','generate_lead',{form:'contact'});
  if(C.adsId&&C.adsLeadLabel)gtag('event','conversion',{send_to:C.adsId+'/'+C.adsLeadLabel});
}

/* ---------- contact form ---------- */
var cf=document.getElementById('contact-form');
if(cf)cf.addEventListener('submit',function(e){
  e.preventDefault();
  var d=new FormData(cf), btn=cf.querySelector('button[type=submit]');if(window.ssAttr)d.append('attr',ssAttr());
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(d.get('email')||'').trim())){var er=document.getElementById('cf-err');er.textContent='Please add a valid email address so we can send your confirmation and invoice.';er.hidden=false;return;}
  if(C.formEndpoint){
    btn.disabled=true;btn.textContent='Sending…';
    fetch(C.formEndpoint,{method:'POST',body:d,headers:{'Accept':'application/json'}})
      .then(function(r){return r.json().catch(function(){return {};}).then(function(j){
        if(r.ok){location.href='thank-you.html';return;}
        btn.disabled=false;btn.textContent='Request service';
        if(j&&j.fallback){smsFallback(d);return;}
        document.getElementById('cf-err').hidden=false;
      });})
      .catch(function(){btn.disabled=false;btn.textContent='Request service';document.getElementById('cf-err').hidden=false;});
    return;
  }
  smsFallback(d);
});
function smsFallback(d){
  // lead delivery not set up yet: open a pre-filled text message instead
  var msg='Service request from '+d.get('name')+' ('+d.get('phone')+(d.get('email')?', '+d.get('email'):'')+')\nService: '+d.get('service')+'\nAddress/town: '+d.get('town')+'\n'+d.get('message');
  var note=document.getElementById('cf-note');
  note.innerHTML='Online requests are not connected yet. Please <a href="tel:+19049990087"><b>call</b></a> or <a href="sms:+19049990087"><b>text</b></a> us at (904) 999-0087.';
  note.hidden=false;
  // only phones can open a text message
  if(/Android|iPhone|iPad|iPod/i.test(navigator.userAgent))window.location.href='sms:+19049990087?&body='+encodeURIComponent(msg);
}
