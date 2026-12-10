import {createInterface} from 'node:readline';
export async function* readline(stream,maxBytes) {
  let bytes=0;
  const meter=chunk=>{ bytes+=chunk.length; if(bytes>maxBytes) stream.destroy(Error('Verifier trace exceeds byte budget')); };
  stream.on('data',meter);
  const lines=createInterface({input:stream,crlfDelay:Infinity});
  try {
    for await(const line of lines) if(line) {
      if(bytes>maxBytes) throw Error('Verifier trace exceeds byte budget');
      yield line;
    }
  } finally {
    lines.close();
    stream.off('data',meter);
  }
}
