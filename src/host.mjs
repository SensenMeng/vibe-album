import { readFile } from 'node:fs/promises'
import { revealFile } from './macos.mjs'

let assets
export function galleryAssets() {
  assets ??= Promise.all(['gallery.html','gallery.css','gallery.js'].map(file =>
    readFile(new URL(file,import.meta.url),'utf8'))).then(([html,css,script]) => ({
    html,css,script,markup:html.split('<body>')[1].split('<script>')[0]
  }))
  return assets
}

export async function documentFor(config, bootstrap) {
  const {html,css,script} = await galleryAssets()
  const settings = JSON.stringify(config).replaceAll('<','\\u003c')
  const source = `${script}
const config = ${settings}
const settings = {root:document,options:config}
${bootstrap}
`.replace(/<\/script/gi,'<\\/script')
  return html.replace('/* ALBUM_STYLE */',() => css).replace('/* ALBUM_SCRIPT */',() => source)
}

export async function dispatch(album, action, args) {
  switch (action) {
    case 'sessions': return album.sessions(args.provider,args.id)
    case 'active': return album.active(args.provider)
    case 'list': return album.list(args.provider,args.id,args.refresh === true)
    case 'image': return album.media(args)
    case 'origin': return album.origin(args)
    case 'reveal': {
      const {path} = await album.media(args)
      if (!path) throw new Error('这张图片保存在对话记录中，没有独立文件。')
      return revealFile(path)
    }
    case 'origin_file': return revealFile(await album.originFile(args))
    case 'conversation': {
      const {id} = album.registry.selection(args.provider,args.id)
      const adapter = album.registry.get(args.provider)
      if (!adapter.openConversation) throw new Error('这个客户端暂未提供对话链接。')
      return adapter.openConversation(id)
    }
    default: throw new Error('未知操作。')
  }
}
