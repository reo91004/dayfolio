"""Bundle a standalone offline demo with clearly marked sample content."""
from pathlib import Path
import sys,base64,re
web=Path(__file__).parent.parent/"app/web"
def data(name,mime):
    return "data:"+mime+";base64,"+base64.b64encode((web/name).read_bytes()).decode()
def read(x):
    return (web/x).read_text()
html=read('index.html')
css=read('app.css').replace('font.woff2',data('font.woff2','font/woff2'))+"""
.demoTag{color:#126a58;background:#e7f5ee;font-size:12px}
@media(max-width:680px){.demoTag{font-size:10px;padding:3px}}
"""
html=html.replace('logo.svg',data('logo.svg','image/svg+xml'))
html=html.replace('<link rel="stylesheet" href="app.css">','<style>'+css+'</style>')
html=re.sub(r'<script src=.*?</script>', '',html)
js="\n".join(read(f) for f in ['editor.js','icons.js','app.js','views.js','goals.js','connect.js','extra.js','spaces.js','draw.js','sync.js','assistant.js','notes.js','cuts.js','chats.js','outline-file.js','outline.js','columns.js','pdf.js','links.js'])
js=re.sub(r'async function api\(.*?async function reloadData', 'async function api(){} \nasync function reloadData',js,flags=re.S)
js=re.sub(r'function listen\(.*?window.addEventListener', 'window.addEventListener',js,flags=re.S)
js=re.sub(r'async function askTool\(.*?\nconst newAnswer', 'async function askTool(){}\nconst newAnswer',js,flags=re.S)
js=js.replace("await fetch('api/peek', {","await api('peek', {") # papers are not opened here
js=js.replace('logo.svg',data('logo.svg','image/svg+xml'))
js+='\n'+Path(__file__).with_name('preview.js').read_text()
assert 'fetch(' not in js and 'sendBeacon(' not in js
html=html.replace('</body>','<script>'+js.replace('</script>','<\\/script>')+'</script></body>')
html=html.replace('<title>','<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; font-src data:; img-src data: blob:; script-src \'unsafe-inline\'; connect-src \'none\'"><title>체험판 · ')
licenses='\n'.join(x.read_text() for x in (web.parent/'licenses').glob('*.txt'))
html+='\n<!--'+licenses.replace('--','—')+'-->'
Path(sys.argv[1]).write_text(html)
