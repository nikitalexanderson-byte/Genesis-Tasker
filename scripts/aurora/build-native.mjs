import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import runtime from '../../contracts/native-web-runtime-v1.json' with {type:'json'};
const root=fileURLToPath(new URL('../../',import.meta.url));
const outIndex=process.argv.indexOf('--out'),out=resolve(outIndex>=0?process.argv[outIndex+1]:join(root,'android/app/build/generated/auroraAssets'));
const expected=resolve(root,'android/app/build/generated');
const editionIndex=process.argv.indexOf('--edition');
const edition=editionIndex>=0?process.argv[editionIndex+1]:'aurora';
if(!['aurora','tasker','sunna','orthodox'].includes(edition))throw new Error('Unsupported Android edition');
const backupEntry=join(root,'app/backup-native.html');
const entryPoints=edition!=='aurora'?[backupEntry]:[
 join(root,'app/aurora/native-shell.html'),join(root,'app/aurora/source-native.html'),backupEntry,join(root,'app/olympian-native.html')
];
if(!out.startsWith(expected+'\\')&&!out.startsWith(expected+'/'))throw new Error('Aurora output must stay under the Android generated build directory.');
if(runtime.protocol!==1||runtime.minimumChromiumMajor<111||runtime.buildTarget!==`chrome${runtime.minimumChromiumMajor}`)throw new Error('Invalid native WebView runtime policy');
await build({configFile:false,root,base:'./',publicDir:false,plugins:[react()],logLevel:'warn',
 define:{'process.env.NEXT_PUBLIC_GENESIS_API_URL':JSON.stringify('')},
 build:{target:runtime.buildTarget,outDir:join(out,'aurora'),emptyOutDir:true,sourcemap:false,rolldownOptions:{input:entryPoints}}});
// Keep paths consumed by the native WebViews stable across editions.
writeFileSync(join(out,'aurora/backup.html'),readFileSync(join(out,'aurora/app/backup-native.html'),'utf8').replaceAll('../assets/','./assets/'));
if(edition!=='aurora') {
 console.log(`${edition} Android assets: shared backup interface.`);
} else {
 const html=readFileSync(join(out,'aurora/app/aurora/native-shell.html'),'utf8').replaceAll('../../assets/','./assets/');
 writeFileSync(join(out,'aurora/index.html'),html);
 writeFileSync(join(out,'aurora/source.html'),readFileSync(join(out,'aurora/app/aurora/source-native.html'),'utf8').replaceAll('../../assets/','./assets/'));
 writeFileSync(join(out,'aurora/olympians.html'),readFileSync(join(out,'aurora/app/olympian-native.html'),'utf8').replaceAll('../assets/','./assets/'));
 const files=readdirSync(join(out,'aurora/assets')).sort();
 const hash=createHash('sha256');for(const file of files)hash.update(file).update(readFileSync(join(out,'aurora/assets',file)));
 writeFileSync(join(out,'aurora/build-manifest.json'),JSON.stringify({engine:'aurora-two-circles-v2',content:'aurora-content-v1',sha256:hash.digest('hex'),files},null,2));
 console.log(`Aurora Android assets: ${files.length} files, deterministic shared engine/catalog, no remote page.`);
}
