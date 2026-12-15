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
  else if(s<4){el.innerHTML='<b>Worth a look soon</b>Early signs like these are usually cheaper to fix now than later. <a href="tel:+19049800493"><strong>Call (904) 980-0493</strong></a>';}
  else if(s<7){el.innerHTML='<b>Schedule service this week</b>Several signs point to a tank or drain field problem. <a href="tel:+19049800493"><strong>Call (904) 980-0493</strong></a>';}
  else{el.innerHTML='<b>Call today</b>This sounds urgent. Limit water use and call us now. <a href="tel:+19049800493"><strong>(904) 980-0493</strong></a>';}}
checks.forEach(function(c){c.addEventListener('change',signs)});signs();

var cf=document.getElementById('contact-form');
if(cf)cf.addEventListener('submit',function(e){
  if(cf.getAttribute('action'))return; // a real form handler is set up
  e.preventDefault();
  var d=new FormData(cf);
  var msg='Service request from '+d.get('name')+' ('+d.get('phone')+(d.get('email')?', '+d.get('email'):'')+')\nService: '+d.get('service')+'\nAddress/town: '+d.get('town')+'\n'+d.get('message');
  window.location.href='sms:+19049800493?&body='+encodeURIComponent(msg);
  document.getElementById('cf-note').hidden=false;
});
