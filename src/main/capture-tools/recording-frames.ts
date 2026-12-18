import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);

// Bound decoding and the visual model payload independently of the recording length.
// Seek directly into the saved video. The player keeps its position and playback state.
export async function recordingFrames(ffmpeg:string, file:string, durationMs:number, signal:AbortSignal) {
  const seconds = durationMs / 1000;
  const count = seconds < 1 ? 2 : seconds < 5 ? 4 : seconds < 15 ? 6 : 9;
  const frames:Buffer[] = [], frameTimes:number[] = [];
  const columns = count > 4 ? 3 : 2;
  const side = Math.floor(2048 / columns) - 4;
  for (let i=0; i<count; i++) {
    signal.throwIfAborted();
    const time = Math.round(Math.max(0,seconds-0.1) * i / (count-1) * 1000) / 1000;
    if (time === frameTimes.at(-1)) continue;
    try {
      const {stdout} = await run(ffmpeg, ['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file,pipe',
        '-ss',String(time),'-i',file,'-map','0:v:0','-an','-frames:v','1','-vf',
        'scale='+side+':'+side+':force_original_aspect_ratio=decrease','-threads','1','-c:v','png','-f','image2pipe','pipe:1'],
      {encoding:'buffer',signal,windowsHide:true,timeout:12000,maxBuffer:5*1024**2});
      if (stdout.length) { frames.push(stdout); frameTimes.push(time); }
    } catch {
      signal.throwIfAborted();
      throw Error('无法抽取录屏画面，请检查录屏文件是否可播放。');
    }
  }
  if (!frames.length) throw Error('录屏中没有可分析的画面。');
  signal.throwIfAborted();
  const {width,height} = await sharp(frames[0]).metadata();
  const image = await sharp({create:{width:(width+4)*Math.min(columns,frames.length)-4,
    height:(height+4)*Math.ceil(frames.length/columns)-4,channels:3,background:'#171922'}})
    .composite(frames.map((input,i) => ({input,left:(i%columns)*(width+4),top:Math.floor(i/columns)*(height+4)})))
    .jpeg({quality:92}).toBuffer();
  return {dataUrl:'data:image/jpeg;base64,'+image.toString('base64'),frameTimes};
}
