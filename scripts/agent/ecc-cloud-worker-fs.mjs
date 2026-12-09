import { randomUUID } from 'node:crypto';
import { rename, writeFile, unlink } from 'node:fs/promises';

export async function atomicWriteFile(path, text) {
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,text,{flag:'wx',mode:0o600});
  try { await rename(temp,path); } catch(error) { await unlink(temp).catch(()=>{});throw error; }
}
