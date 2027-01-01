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
  print '未找到兼容的 Node.js，请安装 Node.js 24.12 或更新版本后重试。'
  exit 1
fi
if ! node tools/build/installation.ts; then
  print '正在按锁定的版本安装项目依赖…'
  npm ci
fi
if [[ "${1:-}" == '--verify' ]]; then
  print '开始现有模块验收。首次运行需要下载多项服务镜像，请保留此窗口。'
  exec npm run verify -- --save
fi
if [[ ! -f "${MIRA_ACCESS_HOME:-.data/authorization}/java/platform.json" ]]; then
  print '找不到 Java DB03 安装。请在新目录按 docs/授权部署与联验.md 执行 npm run authorization -- init java。'
  exit 1
fi
if [[ -z "${JAVA_HOME:-}" && -x .runtime/platform-java/bin/java ]]; then
  export JAVA_HOME="$PWD/.runtime/platform-java"
fi
if [[ -x .runtime/platform-maven/bin/mvn ]]; then
  export PATH="$PWD/.runtime/platform-maven/bin:$PATH"
fi
jar=apps/api-java/target/mira-api-java.jar
for source in apps/api-java/pom.xml apps/api-java/src/main/**/*(.N); do
  if [[ ! -s "$jar" || "$source" -nt "$jar" ]]; then
    npm run platform:build:java
    break
  fi
done
page=apps/web/dist/index.html
for source in apps/web/{src,public}/**/*(.N) packages/{contracts,domain}/src/**/*(.N) examples/**/*(.N) apps/web/{index.html,vite.config.ts,package.json} package-lock.json tsconfig*.json; do
  if [[ ! -s "$page" || "$source" -nt "$page" ]]; then
    print '正在构建界面…'
    npm run build -w @mira/web
    break
  fi
done
print '正在启动 Java DB03 工作台。使用期间请保留这个窗口，按 Control + C 停止。'
exec node tools/dev/authorization.mjs java
