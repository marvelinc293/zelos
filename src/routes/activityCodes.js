import express from 'express';
import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router=express.Router();
const TYPES=new Set(['event','match','stream']);
const makeCode=()=>crypto.randomBytes(5).toString('hex').toUpperCase();

async function targetAccess(client,type,id,userId){
  if(type==='event'){
    const r=await client.query(`SELECT e.id,e.host_id,e.status,e.ends_at,
      EXISTS(SELECT 1 FROM event_registrations er WHERE er.event_id=e.id AND er.user_id=$2) AS participant
      FROM events e WHERE e.id=$1`,[id,userId]);
    const x=r.rows[0]; return x?{...x,allowed:x.host_id===userId||x.participant,active:!['completed','cancelled','closed','archived'].includes(String(x.status).toLowerCase())&&(!x.ends_at||new Date(x.ends_at)>new Date())}:null;
  }
  if(type==='match'){
    const r=await client.query(`SELECT m.id,m.event_id,m.player_a_id,m.player_b_id,m.status,e.host_id,e.ends_at,
      (m.player_a_id=$2 OR m.player_b_id=$2 OR e.host_id=$2) AS participant
      FROM matches m JOIN events e ON e.id=m.event_id WHERE m.id=$1`,[id,userId]);
    const x=r.rows[0]; return x?{...x,allowed:x.participant,active:!['completed','draw','cancelled','archived'].includes(String(x.status).toLowerCase())&&(!x.ends_at||new Date(x.ends_at)>new Date())}:null;
  }
  const r=await client.query('SELECT id,host_id,status,expires_at FROM private.live_match_streams WHERE id=$1',[id]);
  const x=r.rows[0];return x?{...x,allowed:x.host_id===userId,active:x.status==='active'&&new Date(x.expires_at)>new Date()}:null;
}

router.get('/public',async(_req,res)=>{
  try{
    const rows=await query(`SELECT code,activity_type,activity_id,expires_at FROM activity_access_codes
      WHERE visibility='public' AND expires_at>NOW() ORDER BY created_at DESC LIMIT 50`);
    const active=[];
    for(const item of rows.rows){
      const target=await targetAccess({query},item.activity_type,item.activity_id,null);
      if(!target||!target.active)continue;
      let title=item.activity_type==='event'?'Public event':item.activity_type==='match'?'Public match':'Live match stream';
      if(item.activity_type==='event'){
        const e=await query('SELECT title FROM events WHERE id=$1',[item.activity_id]);title=e.rows[0]?.title||title;
      }else if(item.activity_type==='match'){
        const e=await query('SELECT e.title FROM matches m JOIN events e ON e.id=m.event_id WHERE m.id=$1',[item.activity_id]);title=e.rows[0]?.title||title;
      }
      active.push({...item,title});
    }
    return res.json({codes:active});
  }catch(err){console.error('Public activity code list failed:',err.message);return res.status(500).json({error:'Could not load public activity codes.'});}
});

router.post('/',requireAuth,async(req,res)=>{
  try{
    const type=String(req.body?.activity_type||'').toLowerCase(),id=String(req.body?.activity_id||'').trim();
    const visibility=req.body?.visibility==='public'?'public':'private';
    const hours=Number(req.body?.valid_for_hours||24);
    if(!TYPES.has(type)||!id||!Number.isFinite(hours)||hours<1||hours>720)
      return res.status(400).json({error:'Choose a valid activity and a code duration from 1 to 720 hours.'});
    const result=await withTransaction(async client=>{
      const target=await targetAccess(client,type,id,req.user.id);
      if(!target)return {error:'NOT_FOUND'};
      if(!target.allowed)return {error:'FORBIDDEN'};
      if(!target.active)return {error:'ENDED'};
      let expiresAt=new Date(Date.now()+hours*3600000);
      if(type==='stream'&&new Date(target.expires_at)<expiresAt)expiresAt=new Date(target.expires_at);
      if(target.ends_at&&new Date(target.ends_at)<expiresAt)expiresAt=new Date(target.ends_at);
      let code;
      for(let i=0;i<5;i++){
        code=makeCode();
        try{
          const saved=await client.query(`INSERT INTO activity_access_codes(code,activity_type,activity_id,owner_id,visibility,expires_at)
            VALUES($1,$2,$3,$4,$5,$6) RETURNING code,activity_type,activity_id,visibility,expires_at`,
            [code,type,id,req.user.id,visibility,expiresAt]);
          return {code:saved.rows[0]};
        }catch(err){if(err.code!=='23505')throw err;}
      }
      throw new Error('CODE_GENERATION_FAILED');
    });
    if(result.error){const map={NOT_FOUND:[404,'Activity not found.'],FORBIDDEN:[403,'Only an activity host or participant can create its code.'],ENDED:[409,'This activity has ended; its code cannot be created.']};const [status,message]=map[result.error];return res.status(status).json({error:message});}
    return res.status(201).json(result);
  }catch(err){console.error('Activity code creation failed:',err.message);return res.status(500).json({error:'Could not create an activity code.'});}
});

router.post('/lookup',async(req,res)=>{
  try{
    const code=String(req.body?.code||'').trim().toUpperCase();
    if(!/^[A-Z0-9]{6,16}$/.test(code))return res.status(404).json({error:'No active event or activity was found under this code.'});
    const found=await query(`SELECT code,activity_type,activity_id,visibility,expires_at
      FROM activity_access_codes WHERE code=$1 AND expires_at>NOW()`,[code]);
    const item=found.rows[0];
    if(!item)return res.status(404).json({error:'No active event or activity was found under this code.'});
    const target=await targetAccess({query},item.activity_type,item.activity_id,req.user?.id||null);
    if(!target||!target.active)return res.status(404).json({error:'No active event or activity was found under this code.'});
    if(item.activity_type==='event')return res.json({activity_type:'event',event_id:item.activity_id});
    if(item.activity_type==='match')return res.json({activity_type:'match',match_id:item.activity_id,event_id:target.event_id});
    return res.json({activity_type:'stream',stream_id:item.activity_id});
  }catch(err){console.error('Activity code lookup failed:',err.message);return res.status(500).json({error:'Could not look up this code.'});}
});

export default router;
