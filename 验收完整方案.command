#!/bin/zsh
set -eu
cd -- "${0:A:h}"
exec ./启动\ Mira.command --verify
