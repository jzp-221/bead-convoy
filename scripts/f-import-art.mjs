// Extract game cells from the original PNGs without changing those image files.
// PNG decoding uses only Node's standard library; no game/runtime dependency.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {PALETTE,CLASSIC_LEVELS} from '../dist/levels.js';

const art=resolve(process.argv[2]||'../../outputs/猫掌柜-F/原画'),out=resolve(process.argv[3]||'../../outputs/猫掌柜-F/色格');
const width=40,height=48;
function png(bytes){
  if(bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Expected PNG');
  const chunks=[];let w,h,type,depth,interlace;
  for(let p=8;p<bytes.length;){const size=bytes.readUInt32BE(p),kind=bytes.toString('ascii',p+4,p+8),b=bytes.subarray(p+8,p+8+size);if(kind==='IHDR'){w=b.readUInt32BE(0);h=b.readUInt32BE(4);depth=b[8];type=b[9];interlace=b[12];}if(kind==='IDAT')chunks.push(b);p+=size+12;if(kind==='IEND')break;}
  if(depth!==8||![2,6].includes(type)||interlace)throw Error('Only noninterlaced RGB/RGBA8 source PNGs supported');
  const channels=type===2?3:4,stride=w*channels,raw=inflateSync(Buffer.concat(chunks)),pixels=Buffer.alloc(w*h*channels);
  if(raw.length!==(stride+1)*h)throw Error('Unexpected scanline length');
  const paeth=(a,b,c)=>{const p=a+b-c,da=Math.abs(p-a),db=Math.abs(p-b),dc=Math.abs(p-c);return da<=db&&da<=dc?a:db<=dc?b:c;};
  for(let y=0;y<h;y++){const f=raw[y*(stride+1)];if(f>4)throw Error('Bad PNG filter');for(let x=0;x<stride;x++){const a=x>=channels?pixels[y*stride+x-channels]:0,b=y?pixels[(y-1)*stride+x]:0,c=y&&x>=channels?pixels[(y-1)*stride+x-channels]:0,v=raw[y*(stride+1)+1+x];pixels[y*stride+x]=(v+(f===1?a:f===2?b:f===3?Math.floor((a+b)/2):f===4?paeth(a,b,c):0))&255;}}
  return{width:w,height:h,channels,pixels};
}
const colors=Object.entries(PALETTE).map(([key,p])=>({key,r:parseInt(p.hex.slice(1,3),16),g:parseInt(p.hex.slice(3,5),16),b:parseInt(p.hex.slice(5,7),16)}));
function closest(r,g,b){let best,dist=Infinity;for(const p of colors){const d=2*(r-p.r)**2+4*(g-p.g)**2+3*(b-p.b)**2;if(d<dist){dist=d;best=p.key;}}return best;}
function extract(image){
  const rows=[];
  for(let y=0;y<height;y++){let row='';for(let x=0;x<width;x++){
    // A central nine-by-nine vote preserves dominant material colours and
    // suppresses anti-aliasing/texture; it does not add random gameplay noise.
    const counts=new Map();for(let sy=0;sy<9;sy++)for(let sx=0;sx<9;sx++){
      const px=Math.min(image.width-1,Math.floor((x+.14+sx*.09)*image.width/width)),py=Math.min(image.height-1,Math.floor((y+.14+sy*.09)*image.height/height)),i=(py*image.width+px)*image.channels;
      const key=closest(image.pixels[i],image.pixels[i+1],image.pixels[i+2]);counts.set(key,(counts.get(key)||0)+1);
    }row+=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0][0];
  }rows.push(row);}return rows;
}
await mkdir(out,{recursive:true});
const specs=[['01-西瓜海滩.png','西瓜海滩','和两只猫一起过夏天'],['02-灯笼夜市.png','灯笼夜市','灯火、拉面和晚归的小巷'],['03-星港猫城.png','星港猫城','穿过轨道和层层星城']];
const levels=[],sources=[];
for(const [i,[file,name,subtitle]]of specs.entries()){
  const bytes=await readFile(join(art,file)),image=png(bytes),rows=extract(image),level={id:i+1,name,title:name,subtitle,width,height,rows};levels.push(level);
  const source={file:join(art,file),sha256:createHash('sha256').update(bytes).digest('hex'),sourceWidth:image.width,sourceHeight:image.height,width,height,method:'9x9 central vote to fixed11-colour palette; original PNG unchanged',colorCounts:{}};
  for(const c of rows.join(''))source.colorCounts[c]=(source.colorCounts[c]||0)+1;sources.push(source);
  await writeFile(join(out,(i+1)+'-'+name+'.json'),JSON.stringify({level,source},null,2));
  const rects=rows.map((row,y)=>[...row].map((c,x)=>'<rect x="'+x+'" y="'+y+'" width="1" height="1" fill="'+PALETTE[c].hex+'"/>').join('')).join('');
  await writeFile(join(out,(i+1)+'-'+name+'.svg'),'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 48" width="400" height="480" shape-rendering="crispEdges">'+rects+'</svg>');
}
const module='// F postcards extracted from original image_gen art; see outputs/猫掌柜-F/原画/prompts.md.\nexport const PALETTE = '+JSON.stringify(PALETTE,null,2)+';\nexport const LEVELS = '+JSON.stringify(levels,null,2)+';\n// Frozen originals for the independent classic save and album.\nexport const CLASSIC_LEVELS = '+JSON.stringify(CLASSIC_LEVELS,null,2)+';\n';
await writeFile(join(out,'levels.generated.mjs'),module);await writeFile(join(out,'sources.json'),JSON.stringify(sources,null,2));
console.log(JSON.stringify({out,levels:levels.map(l=>({name:l.name,width:l.width,height:l.height,people:l.rows.join('').length})),sources:sources.map(s=>s.colorCounts)}));
