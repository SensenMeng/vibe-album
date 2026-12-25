window.__ModuleLoader__.load({
  id:'vibe-album-dsh',
  factory(require) {
    const {createElement,useState} = require('react')
    const {createPortal} = require('react-dom')
    const slot = 'conversation.input.left'

    function AlbumButton({sessionId}) {
      const [open,setOpen] = useState(false)
      const button = createElement('button',{
        type:'button',title:'对话相册','aria-label':'对话相册','aria-expanded':open,
        onClick:() => setOpen(value => !value)
      },'▧')
      if (!open) return button
      const panel = createElement('section',{
        role:'dialog','aria-label':'对话相册',
        style:{position:'fixed',bottom:106,right:16,width:'min(780px,calc(100vw - 32px))',
          height:'min(600px,calc(100dvh - 130px))',zIndex:1000,background:'Canvas',
          border:'1px solid #8f9a91',borderRadius:12,overflow:'hidden',display:'flex',flexDirection:'column'}
      },
        createElement('div',{style:{display:'flex',justifyContent:'end',padding:6}},
          createElement('button',{type:'button',onClick:() => setOpen(false)},'关闭')),
        createElement('iframe',{title:'Vibe Album',src:'/vibe-album/session/' + encodeURIComponent(sessionId) + '/',
          style:{border:0,width:'100%',height:'100%',flex:1}}))
      return createElement(require('react').Fragment,null,button,createPortal(panel,document.body))
    }

    return {inject:['slots'],apply(ctx) {
      ctx.slots.inject(slot,() => ctx.slots.register({
        name:slot,id:'vibe-album',inject:sessionId => ({sessionId})
      },AlbumButton))
    }}
  },
  meta:() => ({})
})
