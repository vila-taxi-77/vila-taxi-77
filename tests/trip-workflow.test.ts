import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { canChangeTrip, parseTripChange, tripStatuses } from '../src/features/booking/services/trip-workflow';
import { createTripHandler } from '../src/features/booking/services/trip-handler';
import { parseAdminBookingQuery } from '../src/features/booking/services/admin-booking-query';

test('only forward trip transitions and cancellation from active states are allowed', () => {
  const allowed = new Set(['new:accepted','new:cancelled','accepted:in_progress','accepted:cancelled','in_progress:completed','in_progress:cancelled']);
  for (const from of tripStatuses) for (const to of tripStatuses) assert.equal(canChangeTrip(from,to),allowed.has(`${from}:${to}`));
});

test('transition input requires current status, valid target and a real cancellation reason', () => {
  for (const input of [null,[],{}, {status:'accepted'}, {status:'new',expectedStatus:'new'},
    {status:'cancelled',expectedStatus:'new'}, {status:'cancelled',expectedStatus:'new',reason:' '},
    {status:'cancelled',expectedStatus:'new',reason:'a'.repeat(301)},
    {status:'cancelled',expectedStatus:'new',reason:'a\0b'},
    {status:'accepted',expectedStatus:'new',reason:'unexpected'}, {status:'accepted',expectedStatus:'new',unknown:true}]) {
    assert.equal(parseTripChange(input),null);
  }
  assert.deepEqual(parseTripChange({status:'cancelled',expectedStatus:'accepted',reason:' Khách hủy '}), {status:'cancelled',expectedStatus:'accepted',reason:'Khách hủy'});
  assert.deepEqual(parseAdminBookingQuery(new URL('https://taxivila.com?tripStatus=completed')), {limit:20,tripStatus:'completed'});
  assert.equal(parseAdminBookingQuery(new URL('https://taxivila.com?tripStatus=unknown')),null);
});

test('trip endpoint authenticates before touching data and returns private validation/conflict responses', async () => {
  const id=randomUUID();const context={params:Promise.resolve({id})};
  const request=(body:unknown={status:'accepted',expectedStatus:'new'},type='application/json')=>new Request('https://taxivila.com/api/admin/bookings/'+id+'/trip-status',{
    method:'PATCH',headers:{'content-type':type},body:JSON.stringify(body),
  });
  let calls=0;
  const change=async()=>{calls++;return {kind:'conflict' as const};};
  const denied=createTripHandler(async()=>Response.json({success:false},{status:401}),{change});
  assert.equal((await denied(request(),context)).status,401);assert.equal(calls,0);
  const api=createTripHandler(async()=>({uid:'owner'}),{change});
  assert.equal((await api(request({},'text/plain'),context)).status,415);
  assert.equal((await api(request({}),context)).status,400);
  assert.equal((await api(request(),{params:Promise.resolve({id:'bad'})})).status,400);
  assert.equal((await api(request({note:'a'.repeat(3000)}),context)).status,413);
  assert.equal(calls,0);
  const response=await api(request(),context);
  assert.equal(response.status,409);assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal((await response.json()).error.code,'TRIP_STATUS_CONFLICT');
});
