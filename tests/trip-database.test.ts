import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadEnvConfig } from '@next/env';
import { Pool } from 'pg';
import { BookingRepository } from '../src/features/booking/services/booking-repository';
import { AdminBookingRepository } from '../src/features/booking/services/admin-booking-repository';
import { TripRepository } from '../src/features/booking/services/trip-repository';
import type { TripChange } from '../src/features/booking/services/trip-workflow';

test('trip persistence: atomic transitions, read independence, history, conflicts, cancellation and counts', {
  skip:process.env.RUN_DATABASE_TESTS!=='1',timeout:120000,
},async()=>{
  loadEnvConfig(process.cwd());const url=new URL(process.env.DATABASE_URL!);url.hostname=url.hostname.replace('-pooler.','.');
  const schema='trip_test_'+randomUUID().replaceAll('-','');
  const admin=new Pool({connectionString:url.toString(),max:1,connectionTimeoutMillis:10000});
  const pool=new Pool({connectionString:url.toString(),max:4,connectionTimeoutMillis:10000,options:`-c search_path=${schema}`,statement_timeout:20000});
  try{
    await admin.query(`CREATE SCHEMA "${schema}"`);
    for(const name of ['001_booking_requests.sql','003_trip_workflow.sql']) await pool.query(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));
    const create=new BookingRepository(pool), list=new AdminBookingRepository(pool), trips=new TripRepository(pool);
    const ids:string[]=[];
    for(let i=0;i<3;i++){
      const result=await create.save({requestType:i===2?'quote':'booking',fullName:'TRIP TEST',phone:`090000008${i}`,pickup:'TEST',destination:'TEST',departureDate:'2099-12-05',pickupTime:'14:30',serviceType:'airport',tripType:'one-way',passengers:1,note:'TEST ONLY'},randomUUID(),null);
      assert.equal(result.kind,'created');
      if(result.kind!=='created')throw Error('creation failed');
      ids.push((await pool.query('SELECT id FROM booking_requests WHERE reference=$1',[result.receipt.reference])).rows[0].id);
    }
    await list.markViewed(ids[0]);
    assert.equal((await list.detail(ids[0]))?.tripStatus,'new');
    assert.deepEqual((await list.detail(ids[0]))?.history,[]);
    assert.equal((await trips.change(ids[0],{status:'completed',expectedStatus:'new',reason:null},'owner')).kind,'conflict');
    const accept:TripChange={status:'accepted',expectedStatus:'new',reason:null};
    const concurrent=await Promise.all([trips.change(ids[0],accept,'owner'),trips.change(ids[0],accept,'owner')]);
    assert.ok(concurrent.every(result=>result.kind==='ok'));
    assert.equal((await list.detail(ids[0]))?.history.length,1);
    const at=(await list.detail(ids[0]))?.tripStatusUpdatedAt;
    await trips.change(ids[0],accept,'owner');
    assert.equal((await list.detail(ids[0]))?.tripStatusUpdatedAt,at);
    assert.equal((await trips.change(ids[0],{status:'cancelled',expectedStatus:'new',reason:'Stale request'},'owner')).kind,'conflict');
    assert.equal((await trips.change(ids[0],{status:'in_progress',expectedStatus:'accepted',reason:null},'owner')).kind,'ok');
    assert.equal((await trips.change(ids[0],{status:'completed',expectedStatus:'in_progress',reason:null},'owner')).kind,'ok');
    const completed=await list.detail(ids[0]);
    assert.ok(completed?.acceptedAt&&completed.startedAt&&completed.completedAt);
    assert.deepEqual(completed.history.map(event=>event.status),['accepted','in_progress','completed']);
    assert.equal((await trips.change(ids[0],{status:'cancelled',expectedStatus:'completed',reason:'Not allowed'},'owner')).kind,'conflict');
    const cancel:TripChange={status:'cancelled',expectedStatus:'new',reason:"Khách hủy '; DROP TABLE booking_requests; --"};
    await trips.change(ids[1],cancel,'owner');await trips.change(ids[1],cancel,'owner');
    const cancelled=await list.detail(ids[1]);assert.equal(cancelled?.history.length,1);assert.equal(cancelled?.cancellationReason,cancel.reason);
    assert.equal((await trips.change(ids[1],{...cancel,reason:'Changed reason'},'owner')).kind,'conflict');
    assert.equal((await trips.change(ids[1],{status:'accepted',expectedStatus:'cancelled',reason:null},'owner')).kind,'conflict');
    for(const tripStatus of [undefined,'new','accepted','in_progress','completed','cancelled'] as const){
      const page=await list.list({limit:1,tripStatus});
      assert.deepEqual(page.tripCounts,{total:3,new:1,accepted:0,in_progress:0,completed:1,cancelled:1});
      if(tripStatus)assert.ok(page.items.every(item=>item.tripStatus===tripStatus));
    }
    // A failed event insert must roll back the status change as well.
    await pool.query('ALTER TABLE booking_trip_events ADD CONSTRAINT force_trip_failure CHECK (booking_id IS NULL) NOT VALID');
    await assert.rejects(trips.change(ids[2],accept,'owner'));
    assert.equal((await list.detail(ids[2]))?.tripStatus,'new');
    assert.equal((await list.detail(ids[2]))?.history.length,0);
    assert.equal((await trips.change(randomUUID(),accept,'owner')).kind,'missing');
  }finally{
    await pool.end();await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await admin.end();
  }
});
