#!/bin/zsh
# Finder and Terminal may have different PATHs. Use the locally installed Node 24 when available.
set -eu
cd -- "${0:A:h}"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/Applications/Docker.app/Contents/Resources/bin"
found=0
for binary in "$HOME"/.local/share/fnm/node-versions/v24.*/installation/bin/node(N) "${commands[node]:-}" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [[ -x "$binary" ]] && "$binary" -e 'const [m,n]=process.versions.node.split(".").map(Number);process.exit(m>24||m===24&&n>=12?0:1)' ; then
    export PATH="${binary:h}:$PATH"
    found=1
    break
  fi
done
if (( !found )); then
  print '未找到兼容的 Node.js，请安装 Node.js 24.18 或更新版本后重试。'
  exit 1
fi
if ! node --input-type=module -e 'import { readFileSync } from "node:fs"
  const pkg=JSON.parse(readFileSync("package.json","utf8"))
  const installed=dir=>{
    try { return JSON.parse(readFileSync(dir+"/package.json","utf8")).version }
    catch { return undefined }
  }
  for(const [name,version] of Object.entries({...pkg.dependencies,...pkg.devDependencies})){
    if(installed("node_modules/"+name)!==version)process.exit(1)
  }
  for(const [parent,dependencies] of Object.entries(pkg.overrides)){
    for(const [name,version] of Object.entries(dependencies)){
      const actual=installed("node_modules/"+parent+"/node_modules/"+name)??installed("node_modules/"+name)
      if(actual!==version)process.exit(1)
    }
  }'; then
  print '正在按锁定的版本安装项目依赖…'
  npm ci
fi
if [[ "${1:-}" == '--verify' ]]; then
  print '开始完整验收。首次运行需要下载多项服务镜像，请保留此窗口。'
  exec npm run verify -- --save
fi
build=0
for source in src/**/*(.N) shared/**/*(.N) examples/**/*(.N) public/**/*(.N) index.html package-lock.json vite.config.ts; do
  if [[ ! -s dist/index.html || "$source" -nt dist/index.html ]]; then
    build=1
    break
  fi
done
if (( build )); then
  print '正在构建界面…'
  npm run build
fi
if [[ ! -s .data/models/qwen-local.gguf && ! -e .env && -z "${MIRA_MODEL_FILE:-}" ]]; then
  print '首次使用将下载本地模型，约 1.28 GB。'
  npm run model
fi
npm run sandbox:check
print '服务就绪后，请访问下方地址。使用期间请保留这个窗口，按 Control + C 停止。'
if [[ -f .env ]]; then
  exec node --env-file=.env server/main.ts
fi
exec node server/main.ts
