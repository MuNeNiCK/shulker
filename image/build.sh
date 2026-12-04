#!/bin/sh
# Shulker's disk image (image/Dockerfile) into image/out/shulker-x86_64.qcow2.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
docker build --platform linux/amd64 --output "type=local,dest=$here/out" "$here"
ls -la "$here/out"
