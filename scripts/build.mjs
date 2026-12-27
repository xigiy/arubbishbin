// 构建脚本：tsc 编译 TS 到 .build（ES2017 ES Modules），Rollup 打包为单个 IIFE，
// 再复制静态资源到 dist。
// 第三方运行时库（fflate、@ffmpeg/ffmpeg 客户端）被打进 app.js；
// ffmpeg.wasm 核心（约 31MB wasm + 核心脚本 + worker）只在视频原生播放失败时按需加载，
// 由本脚本从 node_modules 复制 / 单独打包到 dist/ffmpeg/，不占用首屏体积。
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(root, '.build');
const distDir = join(root, 'dist');

function fail(message) {
  console.error('\n[build] 失败：' + message);
  process.exit(1);
}

let rollup;
let nodeResolve;
try {
  ({ rollup } = require('rollup'));
  ({ nodeResolve } = require('@rollup/plugin-node-resolve'));
} catch (err) {
  fail('未找到构建依赖（rollup / @rollup/plugin-node-resolve），请先执行 npm install。原始错误：' + err.message);
}

const coreDir = join(root, 'node_modules', '@ffmpeg', 'core', 'dist', 'esm');
const workerEntry = join(root, 'node_modules', '@ffmpeg', 'ffmpeg', 'dist', 'esm', 'worker.js');
if (!existsSync(join(coreDir, 'ffmpeg-core.wasm')) || !existsSync(workerEntry)) {
  fail('未找到 @ffmpeg/core / @ffmpeg/ffmpeg 的构建文件，请先执行 npm install。');
}

rmSync(buildDir, { recursive: true, force: true });
rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

// 1. TypeScript 编译（只做语法降级与类型检查；类型错误会让构建失败）
const localTsc = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
const tscCmd = existsSync(localTsc) ? localTsc : 'tsc';
const tsc = spawnSync(tscCmd, ['-p', join(root, 'tsconfig.json')], { cwd: root, stdio: 'inherit' });
if (tsc.status !== 0) fail('TypeScript 编译未通过');

// 2. Rollup 打包为单个浏览器脚本（减少首屏请求数）
const bundle = await rollup({
  input: join(buildDir, 'main.js'),
  plugins: [nodeResolve({ browser: true, preferBuiltins: false, extensions: ['.mjs', '.js', '.json'] })],
});
mkdirSync(join(distDir, 'assets'), { recursive: true });
await bundle.write({
  file: join(distDir, 'assets', 'app.js'),
  format: 'iife',
  name: 'StagePlayer',
  sourcemap: false,
});
await bundle.close();

// 2.5 ffmpeg.wasm 兜底解析器：单独打包 worker（ES Module），复制单线程核心到 dist/ffmpeg/
mkdirSync(join(distDir, 'ffmpeg'), { recursive: true });
const workerBundle = await rollup({ input: workerEntry });
await workerBundle.write({
  file: join(distDir, 'ffmpeg', 'ffmpeg-worker.js'),
  format: 'es',
  sourcemap: false,
});
await workerBundle.close();
cpSync(join(coreDir, 'ffmpeg-core.js'), join(distDir, 'ffmpeg', 'ffmpeg-core.js'));
cpSync(join(coreDir, 'ffmpeg-core.wasm'), join(distDir, 'ffmpeg', 'ffmpeg-core.wasm'));

// 3. 复制静态文件（所有引用均为相对路径，适配 GitHub Pages 子路径）
cpSync(join(root, 'index.html'), join(distDir, 'index.html'));
cpSync(join(root, 'config-editor.html'), join(distDir, 'config-editor.html'));
cpSync(join(root, 'styles', 'app.css'), join(distDir, 'assets', 'app.css'));
mkdirSync(join(distDir, 'assets'), { recursive: true });

// public 下的文件原样复制（包含 .nojekyll）
const publicDir = join(root, 'public');
if (existsSync(publicDir)) {
  for (const name of readdirSync(publicDir)) {
    cpSync(join(publicDir, name), join(distDir, name), { recursive: true });
  }
}
if (!existsSync(join(distDir, '.nojekyll'))) {
  writeFileSync(join(distDir, '.nojekyll'), '');
}

// 4. 清理中间目录并输出体积报告
rmSync(buildDir, { recursive: true, force: true });
const js = readFileSync(join(distDir, 'assets', 'app.js'));
const css = readFileSync(join(distDir, 'assets', 'app.css'));
console.log('\n[build] 构建完成 → dist/');
console.log(`  app.js  ${(js.length / 1024).toFixed(1)} KB（gzip ${(gzipSync(js).length / 1024).toFixed(1)} KB）`);
console.log(`  app.css ${(css.length / 1024).toFixed(1)} KB（gzip ${(gzipSync(css).length / 1024).toFixed(1)} KB）`);
const coreWasm = readFileSync(join(distDir, 'ffmpeg', 'ffmpeg-core.wasm'));
console.log(`  ffmpeg/ffmpeg-core.wasm ${(coreWasm.length / 1024 / 1024).toFixed(1)} MB（仅视频兜底解析时按需加载）`);
console.log(`  .nojekyll ${existsSync(join(distDir, '.nojekyll')) ? '已生成' : '缺失'}`);
console.log(`  config-editor.html ${existsSync(join(distDir, 'config-editor.html')) ? '已复制' : '缺失'}`);
