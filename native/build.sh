#!/bin/sh
set -eu
cd "$(dirname "$0")"
app='Vibe Album.app'
mkdir -p "$app/Contents/MacOS"
cp Info.plist "$app/Contents/Info.plist"
mkdir -p "${TMPDIR:-/tmp}/vibe-album-swift-cache"
swiftc -module-cache-path "${TMPDIR:-/tmp}/vibe-album-swift-cache" main.swift -o "$app/Contents/MacOS/Vibe Album"
