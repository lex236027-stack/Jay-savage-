import {createHmac, timingSafeEqual, createHash} from 'node:crypto';
export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const stripeId = (value,prefix) => typeof value==='string' && new RegExp('^'+prefix+'_[A-Za-z0-9_]+$').test(value);
export const hash = value => createHash('sha256').update(value).digest('hex');

export function services(env, transport=fetch) {
  const url=env.SUPABASE_URL;
  const anon=env.SUPABASE_PUBLISHABLE_KEY;
  const secret=env.SUPABASE_SERVICE_ROLE_KEY;
  const origin=env.APP_ORIGIN || (env.VERCEL_URL && 'https://'+env.VERCEL_URL);
  if (!url || !anon || !secret || !origin || new URL(origin).protocol !== 'https:') return null;
  async function call(path, {data,method=data===undefined?'GET':'POST',token,privileged=false,prefer}={}) {
    const key=privileged?secret:anon;
    const headers={apikey:key,'Content-Type':'application/json'};
    if(token) headers.Authorization='Bearer '+token;
    else if(key.startsWith('eyJ')) headers.Authorization='Bearer '+key;
    if(prefer) headers.Prefer=prefer;
    const response=await transport(new URL(path,url),{method,headers,body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(8000)});
    if(!response.ok) throw Object.assign(new Error('Supabase request failed'),{status:response.status});
    const body=await response.text();
    return body ? JSON.parse(body) : null;
  }
  function table(name, criteria={}, opts={}) {
    const params=new URLSearchParams(criteria);
    return call('/rest/v1/'+name+(params.size?'?'+params.toString():''),opts);
  }
  const rpc=(name,data,options)=>call('/rest/v1/rpc/'+name,{data,...options});
  async function emailLink(email,destination) {
    const link=await call('/auth/v1/admin/generate_link',{data:{type:'magiclink',email},privileged:true});
    const token=link?.hashed_token??link?.properties?.hashed_token;
    if(typeof token!=='string' || token.length<16) throw new Error('Auth link missing');
    const next=new URL('/confirm',origin);
    next.searchParams.set('token_hash',token);
    next.searchParams.set('next',destination);
    return next.toString();
  }
  async function sendEmail({to,subject,text,key}) {
    if(!env.RESEND_API_KEY||!env.COACHING_FROM_EMAIL) throw new Error('Email sender is not configured');
    const response=await transport('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':key},
      body:JSON.stringify({from:env.COACHING_FROM_EMAIL,to:[to],subject,text}),
      signal:AbortSignal.timeout(8000)
    });
    if(!response.ok) throw new Error('Email delivery failed');
  }
  return {origin,call,table,rpc,emailLink,sendEmail,transport};
}

export function validWebhook(body,header,secret,now=Math.floor(Date.now()/1000)) {
  const parts=(header||'').split(',').map(part=>part.trim());
  const timestamp=parts.find(part=>/^t=\d+$/.test(part))?.slice(2);
  if(!timestamp||!secret||Math.abs(now-Number(timestamp))>300) return false;
  const expected=createHmac('sha256',secret).update(timestamp+'.'+body).digest();
  return parts.some(part=>/^v1=[a-fA-F0-9]{64}$/.test(part) &&
    timingSafeEqual(Buffer.from(part.slice(3),'hex'),expected));
}

const checkoutEvents=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded']);
const billingEvents=new Set(['invoice.paid','invoice.payment_failed','customer.subscription.updated','customer.subscription.deleted']);
const accessStatus={active:'active',past_due:'past_due',unpaid:'past_due',canceled:'canceled',incomplete_expired:'canceled'};

export async function stripeWebhook(request,env,svc) {
  if(request.method!=='POST') return new Response(null,{status:405,headers:{Allow:'POST'}});
  if(!env.STRIPE_WEBHOOK_SECRET||!env.STRIPE_SECRET_KEY||!env.STRIPE_PAYMENT_LINK_PLANS||!['true','false'].includes(env.STRIPE_LIVE_MODE)) {
    return new Response('Checkout disabled',{status:503});
  }
  const body=await request.text();
  if(!validWebhook(body,request.headers.get('stripe-signature'),env.STRIPE_WEBHOOK_SECRET)) return new Response('Invalid signature',{status:400});
  let event;
  try {event=JSON.parse(body);} catch {return new Response('Invalid event',{status:400});}
  if(event.livemode!==(env.STRIPE_LIVE_MODE==='true')) return new Response('Ignored',{status:200});
  const isCheckout=checkoutEvents.has(event.type);
  if(!isCheckout&&!billingEvents.has(event.type)) return new Response('Ignored',{status:200});
  const object=event.data?.object;
  if(!object) return new Response('Invalid event',{status:400});
  let buyer=null, plan=null;
  if(isCheckout) {
    const plans=JSON.parse(env.STRIPE_PAYMENT_LINK_PLANS);
    plan=Object.hasOwn(plans,object.payment_link)?plans[object.payment_link]:null;
    if(!['Starter','Pro','Pro+ Vault'].includes(plan)||object.payment_status!=='paid'||object.mode!=='subscription') {
      return new Response('Ignored',{status:200});
    }
    buyer=typeof object.customer_details?.email==='string'?object.customer_details.email.trim().toLowerCase():null;
    if(!buyer||buyer.length>254||!emailPattern.test(buyer)) return new Response('Missing buyer email',{status:422});
  }
  const subscription=event.type.startsWith('customer.subscription.')?object.id:
    object.subscription??object.parent?.subscription_details?.subscription;
  if(!stripeId(subscription,'sub')) return new Response('Ignored',{status:200});
  const snapAt=new Date().toISOString();
  const result=await svc.transport('https://api.stripe.com/v1/subscriptions/'+subscription,{
    headers:{Authorization:'Bearer '+env.STRIPE_SECRET_KEY},signal:AbortSignal.timeout(8000)
  });
  if(!result.ok) throw new Error('Stripe subscription lookup failed');
  const billing=await result.json();
  if(billing.id!==subscription||!stripeId(billing.customer,'cus')||billing.livemode!==event.livemode) throw new Error('Stripe subscription mismatch');
  if(isCheckout&&object.customer!==billing.customer) throw new Error('Stripe customer mismatch');
  const status=Object.hasOwn(accessStatus,billing.status)?accessStatus[billing.status]:'pending';
  // A delayed checkout event should still persist recurring billing state.
  const workspaceId=await svc.rpc('sync_coaching_subscription',{
    sub:subscription,customer:billing.customer,buyer,plan_name:plan,new_status:status,snapshot_at:snapAt
  },{privileged:true});
  if(isCheckout&&workspaceId&&status==='active') {
    const [workspace]=await svc.table('workspaces',{id:'eq.'+workspaceId,select:'id,owner_email,plan,welcome_sent_at,status'},{privileged:true});
    if(workspace?.status==='active'&&!workspace.welcome_sent_at) {
      const link=new URL('/signin?next=/owner',svc.origin).toString();
      await svc.sendEmail({
        to:workspace.owner_email,
        subject:'Your Savage Coaching app is ready',
        text:'Your '+workspace.plan+' workspace is ready.\n\nOpen Savage Coaching and sign in using the email you entered at checkout:\n'+link,
        key:'coaching-welcome-'+workspace.id
      });
      await svc.table('workspaces',{id:'eq.'+workspace.id,welcome_sent_at:'is.null'},{
        method:'PATCH',data:{welcome_sent_at:new Date().toISOString()},privileged:true
      });
    }
  }
  return new Response('OK',{status:200});
}
