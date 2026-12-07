import {emailPattern, hash, services, stripeWebhook} from '../src/services.js';
import styles from '../src/style.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const accessCookie='__Host-savage-session', refreshCookie='__Host-savage-refresh';
const paths=new Map([['/','home'],['/owner','owner'],['/client','client'],['/signin','signin'],['/confirm','confirm'],['/logout','logout'],['/webhooks/stripe','stripe']]);
const nextPath=value=>value==='/client'?'/client':'/owner';
const field=(form,name,max)=>typeof form.get(name)==='string'&&form.get(name).trim().length<=max?form.get(name).trim():'';
const button=(label,outline=false)=>`<button type="submit" class="btn${outline?' outline':''}">${esc(label)}</button>`;
const state=(code,message)=>page('Savage Coaching',`<h1>${esc(message)}</h1><a href="/">Back to Savage Coaching</a>`,{status:code});

function page(title,body,{status=200,viewer=false}={}) {
  const nav=viewer?'<nav class="account-nav"><a href="/owner">Trainer</a><a href="/client">Client</a><form method="post" action="/logout"><button>Sign out</button></form></nav>':'';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · Savage Coaching</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@300;400&family=Outfit:wght@300;400&display=swap"><style>${styles}</style></head><body><header><a class="mark" aria-label="Savage Coaching" href="/">SΛVΛGE COΛCHING</a>${nav}</header><main>${body}</main></body></html>`,{status,headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
  }});
}

function cookie(req,name) {
  return (req.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
}
function setCookie(response,name,value,age) {
  response.headers.append('Set-Cookie',`${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`);
}
function sessionCookies(response,session) {
  setCookie(response,accessCookie,session.access_token,Math.min(Number(session.expires_in)||3600,3600));
  setCookie(response,refreshCookie,session.refresh_token,14*86400);
  return response;
}
const redirect=(svc,path)=>new Response(null,{status:303,headers:{Location:new URL(path,svc.origin).toString(),'Cache-Control':'no-store'}});
const signInURL=next=>'/signin?next='+encodeURIComponent(next);

async function readSession(req,svc) {
  let token=cookie(req,accessCookie), refresh=cookie(req,refreshCookie), rotated=null;
  if(token) {
    try {return {token,user:await svc.call('/auth/v1/user',{token})};}
    catch(error) {if(![401,403].includes(error.status)) throw error;}
  }
  if(refresh) {
    try {
      rotated=await svc.call('/auth/v1/token?grant_type=refresh_token',{data:{refresh_token:refresh}});
      if(rotated.access_token&&rotated.user?.id) return {token:rotated.access_token,user:rotated.user,rotated};
    } catch(error) {if(![400,401,403].includes(error.status)) throw error;}
  }
  return null;
}

async function signIn(req,svc,env,url) {
  const next=nextPath(url.searchParams.get('next'));
  if(req.method==='GET') return page('Sign in',`<h1>Sign in to Savage Coaching</h1><p class="section-intro">Trainers use the email from checkout. Clients use the email their trainer invited.</p><section><form method="post" action="${esc(signInURL(next))}"><label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label>${button('Email me a sign-in link')}</form></section>`);
  if(!env.RESEND_API_KEY||!env.COACHING_FROM_EMAIL) return state(503,'Email sign-in is not enabled in this preview');
  const email=field(await req.formData(),'email',254).toLowerCase();
  if(!emailPattern.test(email)) return state(400,'Enter a valid email address');
  const sent=page('Check your inbox','<h1>Check your inbox</h1><p>If this email has access, you’ll receive a sign-in link.</p><a href="/signin">Use a different email</a>');
  const ip=req.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const window=Math.floor(Date.now()/90000);
  // Each address and IP/address pair is throttled across requests.
  const allowed=await svc.rpc('may_send_coaching_login',{rate_key:hash('coaching-login:'+email)},{privileged:true});
  if(!allowed) return sent;
  const limit=await svc.rpc('may_send_coaching_login',{rate_key:hash('coaching-source:'+ip)},{privileged:true});
  if(!limit&&ip!=='unknown') return sent;
  const [owners,clients]=await Promise.all([
    svc.table('workspaces',{owner_email:'eq.'+email,status:'eq.active',select:'id',limit:'1'},{privileged:true}),
    svc.table('clients',{email:'eq.'+email,select:'id',limit:'1'},{privileged:true})
  ]);
  if(!owners.length&&!clients.length) return sent;
  const link=await svc.emailLink(email,next);
  await svc.sendEmail({to:email,subject:'Your Savage Coaching sign-in link',text:'Open this one-time link to sign in:\n'+link,key:'signin-'+hash(email+':'+window)});
  return sent;
}

async function confirm(req,svc,url) {
  if(req.method==='GET') {
    const hashValue=url.searchParams.get('token_hash')||'';
    if(!hashValue||hashValue.length>512) return state(400,'Request a new sign-in link');
    return page('Confirm sign-in',`<h1>Continue to Savage Coaching</h1><p>Confirm to use this one-time sign-in link.</p><form method="post" action="/confirm"><input type="hidden" name="token_hash" value="${esc(hashValue)}"><input type="hidden" name="next" value="${nextPath(url.searchParams.get('next'))}">${button('Sign in')}</form>`);
  }
  const form=await req.formData(), tokenHash=field(form,'token_hash',512);
  if(!tokenHash) return state(400,'Request a new sign-in link');
  let session;
  try {session=await svc.call('/auth/v1/verify',{data:{token_hash:tokenHash,type:'email'}});}
  catch(error) {if([400,401,403,422].includes(error.status)) return state(401,'This link expired or was already used');throw error;}
  if(!session?.access_token||!session?.refresh_token) return state(401,'Request a new sign-in link');
  await svc.rpc('claim_coaching_access',{}, {token:session.access_token});
  return sessionCookies(redirect(svc,nextPath(form.get('next'))),session);
}

function list(records,render,empty) {return records.length?records.map(render).join(''):`<p>${esc(empty)}</p>`;}
const workoutEntry=workout=>`<article class="entry"><strong>${esc(workout.title)}</strong><p class="instructions">${esc(workout.instructions)}</p><span class="chip">${esc(workout.sets_completed)} of ${esc(workout.sets_target)} sets complete</span></article>`;
const datedMessage=checkin=>`<article class="entry"><span class="status">${esc(checkin.created_at?.slice(0,10))}</span><p class="instructions">${esc(checkin.message)}</p></article>`;
const bookingEntry=booking=>`<article class="entry"><time datetime="${esc(booking.requested_for)}">${esc(new Date(booking.requested_for).toUTCString())}</time> <span class="chip">${esc(booking.status)}</span></article>`;
const dataSets=(svc,clientId,token)=>Promise.all(['workouts','checkins','bookings'].map(name=>svc.table(name,{client_id:'eq.'+clientId,order:'created_at.desc',limit:'100'},{token})));

async function owner(req,svc,session,id) {
  const {token}=session;
  const workspaces=await svc.table('workspaces',{select:'id,plan,status',order:'created_at.desc'},{token});
  const workspace=workspaces.find(row=>row.status==='active');
  if(!workspace) return page('Owner Dashboard',`<h1>Owner Dashboard</h1><p>${workspaces.length?'Your subscription needs attention before you can open your workspace.':'There is no active workspace for this email.'}</p>`,{viewer:true});
  const clients=await svc.table('clients',{workspace_id:'eq.'+workspace.id,select:'id,name,email,user_id',order:'name.asc',limit:'250'},{token});
  const client=clients.find(row=>row.id===id);
  if(id&&!client) return state(404,'Client unavailable');
  if(req.method==='POST') {
    const form=await req.formData(), action=form.get('action');
    if(action==='invite') {
      const email=field(form,'email',254).toLowerCase(), name=field(form,'name',80);
      if(!name||!emailPattern.test(email)) return state(400,'Enter a name and valid email address');
      const existing=clients.find(row=>row.email===email);
      let record=existing;
      if(!record) {
        try {
          [record]=await svc.table('clients',{select:'id,email'},{
            token,data:{workspace_id:workspace.id,name,email},prefer:'return=representation'
          });
        } catch(error) {
          if(error.status!==409) throw error;
          [record]=await svc.table('clients',{select:'id,email',workspace_id:'eq.'+workspace.id,email:'eq.'+email,limit:'1'},{token});
        }
      }
      if(!record) return state(503,'The client invitation is unavailable');
      const link=await svc.emailLink(email,'/client');
      try {await svc.sendEmail({to:email,subject:'Your Savage Coaching client invitation',text:'Your trainer invited you to view your workouts and check in. Open your sign-in link:\n'+link,key:'client-invite-'+record.id+'-'+Math.floor(Date.now()/90000)});}
      catch {return page('Client saved',`<h1>Client saved</h1><p>The invite email could not be sent. Try the invitation again.</p><a href="/owner">Return to dashboard</a>`,{status:503,viewer:true});}
      return redirect(svc,'/owner?client='+record.id);
    }
    if(action==='workout'&&client) {
      const title=field(form,'title',100),instructions=field(form,'instructions',3000),sets=Number(field(form,'sets',3));
      if(!title||!instructions||!Number.isInteger(sets)||sets<1||sets>100) return state(400,'Enter a workout and 1–100 sets');
      await svc.table('workouts',{}, {token,data:{client_id:client.id,title,instructions,sets_target:sets}});
      return redirect(svc,'/owner?client='+client.id);
    }
    return state(400,'Unknown trainer action');
  }
  if(!client) return page('Owner Dashboard',`<h1>Owner Dashboard</h1><p class="section-intro">Invite clients, assign workouts, and review progress.</p><div class="grid"><section><h2>Clients</h2>${list(clients,c=>`<div class="entry"><a href="/owner?client=${esc(c.id)}">${esc(c.name)}</a> <span class="status">${c.user_id?'Joined':'Invite pending'}</span></div>`,'No clients yet.')}</section><section><h2>Invite a client</h2><form action="/owner" method="post"><input type="hidden" name="action" value="invite"><label>Name<input name="name" type="text" maxlength="80" required></label><label>Email<input name="email" type="email" maxlength="254" required></label>${button('Send invitation')}</form></section></div>`,{viewer:true});
  const [workouts,checkins,bookings]=await dataSets(svc,client.id,token);
  return page(client.name,`<a href="/owner">All clients</a><h1>${esc(client.name)}</h1><div class="grid"><section><h2>Assign a workout</h2><form method="post" action="/owner?client=${esc(client.id)}"><input type="hidden" name="action" value="workout"><label>Workout title<input name="title" type="text" maxlength="100" required></label><label>Exercises and reps<textarea name="instructions" maxlength="3000" required></textarea></label><label>Total sets<input name="sets" type="number" min="1" max="100" required></label>${button('Assign workout')}</form></section><section><h2>Workout progress</h2>${list(workouts,workoutEntry,'No workouts assigned yet.')}</section></div><section><h2>Check-ins</h2>${list(checkins,datedMessage,'No check-ins yet.')}</section><section><h2>Booking requests</h2>${list(bookings,bookingEntry,'No requests yet.')}</section>`,{viewer:true});
}

async function clientView(req,svc,session,id) {
  const {token,user}=session;
  const clients=await svc.table('clients',{user_id:'eq.'+user.id,select:'id,name',order:'name.asc',limit:'50'},{token});
  const client=id?clients.find(row=>row.id===id):clients.length===1?clients[0]:null;
  if(id&&!client) return state(404,'Client unavailable');
  if(!client) return page('Client App',`<h1>Client App</h1><section>${list(clients,c=>`<div class="entry"><a href="/client?client=${esc(c.id)}">${esc(c.name)}</a></div>`,'Your coach hasn’t assigned a plan to this account yet.')}</section>`,{viewer:true});
  const path='/client?client='+client.id;
  if(req.method==='POST') {
    const form=await req.formData(), action=form.get('action');
    if(action==='sets') {
      const workout=field(form,'workout',36), completed=field(form,'completed',3);
      if(!uuid.test(workout)||!/^\d{1,3}$/.test(completed)) return state(400,'Enter a valid set count');
      const saved=await svc.rpc('log_workout_sets',{target:workout,total:Number(completed)},{token});
      if(!saved) return state(404,'Workout unavailable');
    } else if(action==='checkin') {
      const message=field(form,'message',1800);
      if(!message) return state(400,'Write a check-in');
      await svc.table('checkins',{}, {token,data:{client_id:client.id,message}});
    } else if(action==='booking') {
      const requested=field(form,'requested_for',35);
      if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(requested)||!Number.isFinite(Date.parse(requested+'Z'))||Date.parse(requested+'Z')<=Date.now()) return state(400,'Choose a future date and time');
      await svc.table('bookings',{}, {token,data:{client_id:client.id,requested_for:requested+'Z'}});
    } else return state(400,'Unknown client action');
    return redirect(svc,path);
  }
  const [workouts,checkins,bookings]=await dataSets(svc,client.id,token);
  return page('Client App',`<h1>${esc(client.name)}’s plan</h1><section><h2>Workouts</h2>${list(workouts,w=>workoutEntry(w)+`<form class="entry" method="post" action="${esc(path)}"><input type="hidden" name="action" value="sets"><input type="hidden" name="workout" value="${esc(w.id)}"><label>Sets completed<input name="completed" type="number" min="0" max="${esc(w.sets_target)}" value="${esc(w.sets_completed)}" required></label>${button('Save progress',true)}</form>`,'No workouts assigned yet.')}</section><section><h2>Check in with your coach</h2><form method="post" action="${esc(path)}"><input type="hidden" name="action" value="checkin"><label>How did training go?<textarea name="message" maxlength="1800" required></textarea></label>${button('Save check-in')}</form>${list(checkins,datedMessage,'No past check-ins.')}</section><section><h2>Request a coaching call</h2><form method="post" action="${esc(path)}"><input type="hidden" name="action" value="booking"><label>Preferred date and time (UTC)<input name="requested_for" type="datetime-local" required></label>${button('Request booking',true)}</form>${list(bookings,bookingEntry,'No bookings requested.')}</section>`,{viewer:true});
}

export function makeApp(env=process.env, transport=fetch) {
  return async request=>{
    try {
      const url=new URL(request.url);
      const route=paths.get(url.pathname)??(url.pathname==='/api/app'?url.searchParams.get('route'):null);
      if(![...paths.values()].includes(route)) return state(404,'Page unavailable');
      const svc=services(env,transport);
      if(route==='home'&&request.method==='GET') return page('Apps','<h1>Savage Coaching</h1><p>Your coaching workspace.</p><div class="actions"><a class="btn" href="/owner">Owner Dashboard</a><a class="btn outline" href="/client">Client App</a></div>');
      if(!svc) return state(503,'App setup is in progress');
      if(route==='stripe') return await stripeWebhook(request,env,svc);
      if(!['GET','POST'].includes(request.method)) return state(405,'Method not allowed');
      if(request.method==='POST'&&request.headers.get('origin')!==svc.origin) return state(403,'Request origin could not be verified');
      if(route==='signin') return await signIn(request,svc,env,url);
      if(route==='confirm') return await confirm(request,svc,url);
      const session=await readSession(request,svc);
      if(route==='logout'&&request.method==='POST') {
        if(session) await svc.call('/auth/v1/logout?scope=local',{method:'POST',token:session.token});
        const response=redirect(svc,'/');
        setCookie(response,accessCookie,'',0); setCookie(response,refreshCookie,'',0);
        return response;
      }
      if(!['owner','client'].includes(route)) return state(405,'Method not allowed');
      const id=url.searchParams.get('client');
      if(id&&!uuid.test(id)) return state(404,'Client unavailable');
      if(!session) return request.method==='GET'?redirect(svc,signInURL('/'+route)):state(401,'Sign in to continue');
      const response=await (route==='owner'?owner:clientView)(request,svc,session,id);
      return session.rotated?sessionCookies(response,session.rotated):response;
    } catch(error) {
      console.error('Savage Coaching request failed',error.name,error.status??'');
      return state(503,'This request could not be completed. Try again shortly.');
    }
  };
}
export default {fetch:makeApp()};
