import { isRevision } from './github.mjs';
import { queryScope, validReviewId } from './verifier-intelligence-source.mjs';

export const imageLimit = 512 * 1024;
const imageCount = 3;
const maxEncoded = Math.ceil(imageLimit / 3) * 4;
const rowScope = 'owner_id=? AND namespace=? AND repository=? AND application_id=? AND review_id=? AND revision=? AND report_digest=?';
const pngSignature = [137,80,78,71,13,10,26,10];
const keptChunks = new Set(['IHDR','PLTE','tRNS','IDAT','IEND']);
const text = (s,n) => typeof s==='string' && s.trim()===s && s.length>0 && s.length<=n && !/[\x00-\x1f\x7f<>]/.test(s);
const utc = value => typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;
const crcTable = Uint32Array.from({length:256},(_,n)=>{
  for (let i=0;i<8;i++) n=(n&1)?0xedb88320^(n>>>1):n>>>1;
  return n;
});

export const staticImageLimits = Object.freeze([
  'A static image cannot establish animation, keyboard navigation, focus or interaction.',
  'A static image cannot establish performance, semantic accessibility, authorization, backend functionality or complete responsive behavior.',
]);

function decodePng(encoded) {
  if (typeof encoded!=='string' || encoded.length > maxEncoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  let bytes;
  try { bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)); } catch { return null; }
  if (bytes.length<45 || bytes.length>imageLimit || !pngSignature.every((byte,i)=>bytes[i]===byte)) return null;
  const view=new DataView(bytes.buffer);
  const chunks=[bytes.subarray(0,8)];
  let foundData=false, width, height;
  for (let start=8; start+12<=bytes.length;) {
    const length=view.getUint32(start), end=start+12+length;
    if (end>bytes.length) return null;
    const kind=String.fromCharCode(...bytes.subarray(start+4,start+8));
    if (!/^[A-Za-z]{4}$/.test(kind) || (start===8)!==(kind==='IHDR') ||
        (!keptChunks.has(kind) && (/^[A-Z]/.test(kind) || ['acTL','fcTL','fdAT'].includes(kind)))) return null;
    if (kind==='IHDR') {
      if (length!==13) return null;
      width=view.getUint32(start+8); height=view.getUint32(start+12);
      if (width<1 || width>4096 || height<1 || height>4096 || width*height>12_000_000) return null;
    }
    if (keptChunks.has(kind)) {
      let crc=0xffffffff;
      for (let i=start+4;i<end-4;i++) crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);
      if (((crc^0xffffffff)>>>0)!==view.getUint32(end-4)) return null;
      chunks.push(bytes.subarray(start,end));
    }
    if (kind==='IDAT' && length>0) foundData=true;
    if (kind==='IEND') {
      if (!foundData || length!==0 || end!==bytes.length) return null;
      const normalized=new Uint8Array(chunks.reduce((n,chunk)=>n+chunk.length,0));
      let offset=0;
      for (const chunk of chunks) { normalized.set(chunk,offset); offset+=chunk.length; }
      return {width,height,bytes:normalized};
    }
    start=end;
  }
  return null;
}

function encodeBytes(bytes) {
  const pieces=[];
  for (let start=0;start<bytes.length;start+=8192) pieces.push(String.fromCharCode(...bytes.subarray(start,start+8192)));
  return btoa(pieces.join(''));
}

function artifactWasCited(review,path) {
  return review.criteria.some(item=>item.evidence?.some(proof=>proof.type==='artifact' && proof.path===path)) ||
    review.findings.some(item=>item.evidence?.some(proof=>proof.type==='artifact' && proof.path===path));
}

export async function prepareVisualAttachment(review, body, now=Date.now()) {
  const {artifactPath,revision,report,metadata:m,encoded,approvedForStorage} = body;
  const earliest=review.candidate_ready_at ?? review.requested_at;
  const designReference=m?.designReference===true;
  if (approvedForStorage!==true || !isRevision(revision) || revision!==review.revision ||
      !review.report_digest || report!==review.report_digest || !text(artifactPath,250) || !/\.png$/i.test(artifactPath) ||
      !artifactWasCited(review,artifactPath)) return null;
  const captured = utc(m?.capturedAt);
  if (!m || !Number.isFinite(captured) || captured>now || (!designReference && (!Number.isFinite(earliest) || captured<earliest)) ||
      !text(m.route,150) || !text(m.profile,70) || !text(m.theme,60) || !text(m.state,140) ||
      !Number.isInteger(m.width) || !Number.isInteger(m.height) ||
      !Number.isInteger(m.scale) || m.scale<1 || m.scale>3 ||
      typeof m.synthetic!=='boolean' || typeof m.acceptedBaseline!=='boolean' ||
      (m.designReference!==undefined && typeof m.designReference!=='boolean') || (designReference && m.acceptedBaseline) ||
      (m.acceptedBaseline && (review.outcome!=='passed' || review.diagnostic))) return null;
  const png = decodePng(encoded);
  if (!png || png.width!==m.width*m.scale || png.height!==m.height*m.scale) return null;
  const digest = await crypto.subtle.digest('SHA-256',png.bytes);
  const sha256=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  const {route,profile,theme,state,width,height,scale,synthetic,acceptedBaseline}=m;
  return {artifactPath,revision,report,sha256,encoded:encodeBytes(png.bytes),metadata:{
    route,profile,theme,state,width,height,scale,synthetic,acceptedBaseline,designReference,capturedAt:new Date(captured).toISOString(),
  }};
}

const imageProjection = row => ({
  id:row.id, revision:row.revision, report:row.report_digest, artifactPath:row.artifact_path,
  sha256:row.sha256, metadata:JSON.parse(row.metadata), recordedAt:row.recorded_at,
});
const imageScope = (scope, review) => [...queryScope(scope),scope.applicationId,review.id,review.revision,review.report_digest];

export async function listVisualAttachments(db,scope,review) {
  if (!review?.report_digest) return [];
  const {results} = await db.prepare(`SELECT id,revision,report_digest,artifact_path,sha256,metadata,recorded_at
    FROM verifier_visual_evidence WHERE ${rowScope} ORDER BY recorded_at,id LIMIT ?`)
    .bind(...imageScope(scope,review),imageCount).all();
  return results.map(imageProjection);
}

export async function getVisualAttachment(db,scope,review,id) {
  if (!review?.report_digest || !validReviewId(id)) return null;
  const row=await db.prepare(`SELECT * FROM verifier_visual_evidence WHERE ${rowScope} AND id=?`)
    .bind(...imageScope(scope,review),id).first();
  return row ? {...imageProjection(row),encoded:row.png_base64} : null;
}

export async function saveVisualAttachment(db,scope,review,body,now=Date.now()) {
  const value=await prepareVisualAttachment(review,body,now);
  if (!value) return {status:400,error:'The PNG and capture metadata must match a cited artifact and this exact candidate.'};
  const id=crypto.randomUUID();
  const row=await db.prepare(`INSERT INTO verifier_visual_evidence
    (owner_id,namespace,repository,application_id,review_id,id,revision,report_digest,artifact_path,sha256,metadata,png_base64,recorded_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM verifier_reviews WHERE
      owner_id=? AND namespace=? AND repository=? AND id=? AND revision=? AND report_digest=?)
      AND (SELECT count(*) FROM verifier_visual_evidence WHERE ${rowScope}) < ?
    ON CONFLICT(owner_id,namespace,repository,review_id,artifact_path) DO NOTHING RETURNING
    id,revision,report_digest,artifact_path,sha256,metadata,recorded_at`)
    .bind(...queryScope(scope),scope.applicationId,review.id,id,value.revision,value.report,value.artifactPath,value.sha256,
      JSON.stringify(value.metadata),value.encoded,now,...queryScope(scope),review.id,value.revision,value.report,
      ...imageScope(scope,review),imageCount).first();
  return row ? {status:201,image:imageProjection(row)} : {status:409,error:'This artifact already has an attachment, or the run has reached its limit of three.'};
}

export async function removeVisualAttachment(db,scope,review,id) {
  if (!review.report_digest || !validReviewId(id)) return false;
  return Boolean(await db.prepare(`DELETE FROM verifier_visual_evidence WHERE ${rowScope} AND id=? RETURNING id`)
    .bind(...imageScope(scope,review),id).first());
}

export function visualCompatibility(candidate, baseline, role='baseline') {
  if (!candidate?.metadata || !baseline?.metadata) return {comparable:false, differences:['missing capture metadata']};
  const unequal=['route','width','height','scale','profile','theme','state','synthetic']
    .filter(key=>candidate.metadata[key]!==baseline.metadata[key]);
  if (role==='baseline' && !baseline.metadata.acceptedBaseline) unequal.push('baseline approval');
  if (role==='reference' && !baseline.metadata.designReference) unequal.push('reference approval');
  return {comparable:unequal.length===0,differences:unequal};
}
