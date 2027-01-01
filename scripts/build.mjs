import { cp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const root=process.cwd(),pub=path.join(root,'public'),src=path.join(root,'src');
await mkdir(pub,{recursive:true});
async function download(url,dest,expected){let last;for(let n=1;n<=4;n++){try{const r=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('HTTP '+r.status);const b=Buffer.from(await r.arrayBuffer());if(b.length<32)throw Error('response too small');if(expected&&createHash('sha256').update(b).digest('hex')!==expected)throw Error('checksum mismatch');await writeFile(dest,b);return}catch(e){last=e;if(n<4)await new Promise(resolve=>setTimeout(resolve,n*700))}}throw new Error('Download failed for '+url+': '+last.message)}
const origin=process.env.SLUURM_HOME_ASSET_ORIGIN||'https://same-vtrxapox8o9.netlify.app';
const webp=[2762080213,3709012885,3859509729,2077169821,3453814619,2386235949,1273009768,2823955367,3344761480,3492055758,1194599179,1505152092,1613254005,4024510007,2279570499,1042714032,1090023373,1307384249,2359038764,4150915222,932029554,3676339568,940301656,1200184035,3505312061,2067421891,2736159239,4129545828,2153383531,17320663,2366728991,876286355];
const png=[717043056,1315873747,364149695,1672885780];
const images=[...new Set(webp)].map(id=>String(id)+'.webp').concat(png.map(id=>String(id)+'.png'),['4232411600.svg','2411047420.webp','3137690727.webp','2542299419.webp']);
await Promise.all(images.map(file=>download(origin+'/'+file,path.join(pub,file))));
await Promise.all(['372683118.woff2','3922403107.woff2'].map(file=>download(origin+'/'+file,path.join(src,file))));
const vite=spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{stdio:'inherit'});
if(vite.status!==0)throw new Error('Vite build failed.');
const dist=path.join(root,'dist');
await copyFile(path.join(root,'legacy.html'),path.join(dist,'legacy.html'));
await copyFile(path.join(root,'vivarium-compatible.css'),path.join(dist,'vivarium-compatible.css'));
for(const dir of ['assets/data','assets/sitelayer','games','mall'])await cp(path.join(root,dir),path.join(dist,dir),{recursive:true,force:true});
await mkdir(path.join(dist,'assets/vivarium/fonts'),{recursive:true});
await copyFile(path.join(root,'assets/vivarium/current-production.css'),path.join(dist,'assets/vivarium/current-production.css'));
const fonts=[
['Geist-Variable.woff2','https://vivarium.st/fonts/Geist-Variable.woff2','3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e'],
['Creato-Regular.woff2','https://vivarium.st/fonts/Creato-Regular.woff2','fc34f514a15daa413e937e4198af7428be13055c691fa536e8c953509ae6245b'],
['NS-Sans-Light.woff2','https://vivarium.st/fonts/NS-Sans-Light.woff2','72b119a3529767f1c77253ed03c0a885075a0897792171b89bffd0c4316b01ac'],
['NS-Sans-Medium.woff2','https://vivarium.st/fonts/NS-Sans-Medium.woff2','aad50502c97e9a668373f54d8f19e79119260de9785d3819a44a20e578e3de5c'],
['NS-Sans-Bold.woff2','https://vivarium.st/fonts/NS-Sans-Bold.woff2','7d9741e062a3c668f5f41d868683944b968e59f5f7599c9240025ff5478223ff'],
['Roboto-400.woff2','https://vivarium.st/fonts/Roboto-400.woff2','89978e658e840b927dddb5cb3a835c7d8526ece79933bd9f3096b301fe1a8571'],
['Roboto-500.woff2','https://vivarium.st/fonts/Roboto-500.woff2','ae0e442895406e9922237108496c2cd60f4947649a826463e2da9860b5c25dd6'],
['Roboto-700.woff2','https://vivarium.st/fonts/Roboto-700.woff2','d9bada3a44bb2ffa66dec5cc781cafc9ef17ed876cd9b0c5f7ef18228b63cebb']
];
for(const [name,url,sha] of fonts)await download(url,path.join(dist,'assets/vivarium/fonts',name),sha);
const dither='https://vivarium.st/dither.png';
await download(dither,path.join(dist,'assets/vivarium/dither.png'),'f97db38f3c17a7e688f29febe383fd8f939a688b03389b48f3ecab121c8491b2');