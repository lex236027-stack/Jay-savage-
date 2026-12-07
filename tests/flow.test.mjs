import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {test} from 'node:test';
import {makeApp} from '../api/app.js';

const origin='https://app.example.com';
const env={
  APP_ORIGIN:origin,SUPABASE_URL:'https://database.example.com',
  SUPABASE_PUBLISHABLE_KEY:'fixture_publishable',SUPABASE_SERVICE_ROLE_KEY:'fixture_service',
  RESEND_API_KEY:'fixture_resend',COACHING_FROM_EMAIL:'Savage Coaching <hello@example.com>',
  STRIPE_WEBHOOK_SECRET:'whsec_fixture',STRIPE_PAYMENT_LINK_PLANS:'{"plink_fixture":"Starter"}',
  STRIPE_LIVE_MODE:'false',STRIPE_SECRET_KEY:'sk_test_fixture'
};
const studio='11111111-1111-4111-8111-111111111111';
const owner='22222222-2222-4222-8222-222222222222';
const customer='33333333-3333-4333-8333-333333333333';
const workout='44444444-4444-4444-8444-444444444444';
const signup='55555555-5555-4555-8555-555555555555';

test('signed sandbox checkout, email confirmation, client invite and workout check-in',async()=>{
  let clientAdded=false, workoutComplete=false, checkin=null, welcome=null, billing='active';
  const sent=[];
  const transport=async (url,init={})=>{
    const {pathname,searchParams}=new URL(url);
    const data=init.body?JSON.parse(init.body):null;
    const token=init.headers.Authorization;
    if(pathname==='/v1/subscriptions/sub_fixture') return Response.json({id:'sub_fixture',customer:'cus_fixture',livemode:false,status:billing});
    if(pathname==='/emails') {
      if(!sent.some(message=>message.key===init.headers['Idempotency-Key'])) sent.push({...data,key:init.headers['Idempotency-Key']});
      return Response.json({id:'sent'});
    }
    if(pathname.endsWith('/sync_coaching_subscription')) {assert.equal(data.new_status,billing);return Response.json(studio);}
    if(pathname.endsWith('/may_send_coaching_login')) return Response.json(true);
    if(pathname==='/auth/v1/admin/generate_link') return Response.json({hashed_token:'secure_fixture_token'});
    if(pathname==='/auth/v1/verify') return Response.json({access_token:'owner_token',refresh_token:'owner_refresh',expires_in:3600,user:{id:owner}});
    if(pathname.endsWith('/claim_coaching_access')) return Response.json(null);
    if(pathname==='/auth/v1/user') return Response.json({id:token==='Bearer owner_token'?owner:signup});
    if(pathname==='/rest/v1/workspaces') {
      if(init.method==='PATCH') {welcome=data.welcome_sent_at;return new Response(null,{status:204});}
      return Response.json([{id:studio,owner_email:'trainer@example.com',plan:'Starter',status:billing,welcome_sent_at:welcome}]);
    }
    if(pathname==='/rest/v1/clients') {
      if(data){clientAdded=true;return Response.json([{id:customer,email:data.email}]);}
      return Response.json(clientAdded?[{id:customer,name:'Client',email:'client@example.com',user_id:signup}]:[]);
    }
    if(pathname==='/rest/v1/workouts') {
      if(data) return new Response(null,{status:201});
      return Response.json([{id:workout,title:'Upper strength',instructions:'Press 3 × 8',sets_target:3,sets_completed:workoutComplete?3:0}]);
    }
    if(pathname.endsWith('/log_workout_sets')) {assert.equal(data.target,workout);workoutComplete=true;return Response.json(true);}
    if(pathname==='/rest/v1/checkins') {
      if(data){checkin=data.message;return new Response(null,{status:201});}
      return Response.json(checkin?[{message:checkin,created_at:'2026-12-06'}]:[]);
    }
    if(pathname==='/rest/v1/bookings') return Response.json([]);
    throw Error('Unhandled '+pathname+'?'+searchParams);
  };
  const app=makeApp(env,transport);
  const req=(path,form,token)=>app(new Request(origin+path,{method:form?'POST':'GET',headers:{Origin:origin,...token&&{Cookie:'__Host-savage-session='+token}},body:form&&new URLSearchParams(form)}));
  assert.equal((await req('/owner')).headers.get('location'),origin+'/signin?next=%2Fowner');
  assert.match(await (await req('/signin')).text(),/Email me a sign-in link/);
  const event={type:'checkout.session.completed',livemode:false,data:{object:{payment_link:'plink_fixture',customer:'cus_fixture',subscription:'sub_fixture',payment_status:'paid',mode:'subscription',customer_details:{email:'trainer@example.com'}}}};
  function deliver(signatureValid=true){
    const raw=JSON.stringify(event),now=Math.floor(Date.now()/1000);
    const sig=createHmac('sha256',signatureValid?env.STRIPE_WEBHOOK_SECRET:'wrong').update(now+'.'+raw).digest('hex');
    return app(new Request(origin+'/webhooks/stripe',{method:'POST',headers:{'Stripe-Signature':`t=${now},v1=${sig}`},body:raw}));
  }
  assert.equal((await deliver(false)).status,400);
  assert.equal((await deliver()).status,200);
  assert.equal((await deliver()).status,200);
  assert.equal(sent.length,1);
  assert.match(sent[0].text,/https:\/\/app.example.com\/signin/);
  assert.equal((await req('/signin?next=/owner',{email:'trainer@example.com'})).status,200);
  assert.equal(sent.length,2);
  const confirmation=await req('/confirm',{token_hash:'secure_fixture_token',next:'/owner'});
  assert.match(confirmation.headers.get('set-cookie'),/__Host-savage-session=owner_token/);
  assert.equal((await req('/owner',{action:'invite',name:'Client',email:'client@example.com'},'owner_token')).status,303);
  assert.match(sent.at(-1).text,/next=%2Fclient/);
  assert.equal((await req('/owner?client='+customer,{action:'workout',title:'Upper strength',instructions:'Press',sets:'3'},'owner_token')).status,303);
  assert.equal((await req('/client?client='+customer,{action:'sets',workout,completed:'3'},'client_token')).status,303);
  assert.equal((await req('/client?client='+customer,{action:'checkin',message:'Session complete'},'client_token')).status,303);
  const dashboard=await (await req('/owner?client='+customer,null,'owner_token')).text();
  assert.match(dashboard,/3 of 3 sets complete/);
  assert.match(dashboard,/Session complete/);
});
