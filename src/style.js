export default `
:root{color-scheme:dark;--ink:#f2f2f0;--base:#0a0a09;--surface:#141413;--line:#262523;--quiet:#a8a49d;--type:"Brown Austin Sans",Montserrat,"Futura PT Light",sans-serif;--body:Muse,Outfit,"Avenir Next",sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--base);color:var(--ink);font:300 15px/1.65 var(--body)}header,main{width:min(100% - 36px,820px);margin:auto}header{display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid var(--line);min-height:58px}
.mark,h1,h2,label,.btn{font-family:var(--type);text-transform:uppercase;letter-spacing:.14em;font-weight:300}
.mark{font-size:12px;letter-spacing:.22em}header a,.btn,a{color:inherit}header a{text-decoration:none}main{padding:32px 0 60px}h1{font-size:clamp(20px,4vw,28px);margin:0 0 10px}h2{font-size:13px;margin:0 0 12px}p{margin:0 0 16px;color:var(--quiet)}.quiet{color:var(--quiet)}
section,details{border-top:1px solid var(--line);padding:18px 0;margin-top:18px}summary{cursor:pointer;padding:6px 0}
label{display:block;font-size:11px;margin:0 0 12px}input,textarea{display:block;border-radius:0;border:1px solid var(--line);width:100%;background:var(--surface);color:var(--ink);font:400 16px/1.45 var(--body);padding:10px;margin-top:5px;min-height:44px}
textarea{min-height:90px}.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;text-decoration:none;background:var(--ink);color:var(--base);border:1px solid var(--ink);font-size:11px;padding:9px 13px;cursor:pointer}.btn.outline{background:transparent;color:var(--ink);border-color:var(--quiet)}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.entry{padding:12px 0;border-bottom:1px solid var(--line)}.entry p:last-child{margin-bottom:0}.instructions{white-space:pre-wrap;overflow-wrap:anywhere}.navlink{font-size:13px}.status{font-size:13px;color:var(--quiet)}
@media(min-width:660px){.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:22px}}

.account-nav{display:flex;gap:14px;align-items:center}.account-nav form{margin:0}.account-nav button{font:inherit;color:var(--quiet);background:none;border:0;cursor:pointer;min-height:44px}
.details-label{padding:0 0 7px}.chip{display:inline-block;padding:4px 8px;border:1px solid var(--line);font-size:12px;color:var(--quiet)}.section-intro{max-width:48ch}
input:focus-visible,textarea:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
`;